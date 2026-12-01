import { randomUUID } from 'node:crypto'
import type { SceneView, SceneWrites, Thread, Turn } from '@episteme/application'
import type { ModelClient } from './model.js'
import { ModelFailure } from './model.js'
import {
  asRecord,
  clean,
  dialogueOf,
  FULL_WINDOW,
  jsonObjectOf,
  OUTLINE_RULES,
  outlineMessage,
  parseOutlineReply,
  planOutline,
  readOutline,
  saveOutline,
  type OrganizerTopic,
} from './outline.js'
import { openSpaceOf, refuse, scopeOf, text } from './requests.js'

/**
 * The conversation organizer. Branching has one owner: the ask route decides before a new topic is written, and
 * the person can fork any turn by hand. This pass only writes topics and brings useful branch conclusions home.
 * Every decision has a confidence and an idempotent record.
 *
 * Topics move through the same incremental outline pass as the page's outline: only turns said since the last
 * checkpoint are sent, together with the topics already held.
 */

const MERGE_PREFIX = 'organizer/merge/'
const BRANCH_PREFIX = 'organizer/branch/'
const MIN_TURNS = 6
const MIN_MERGE_CONFIDENCE = 0.72

export interface OrganizerMerge {
  readonly id: string
  readonly parent: string
  readonly branch: string
  readonly anchor: string
  readonly turn: string
  readonly summary: string
  readonly at: number
  readonly by: string
}

export interface Organized {
  [key: string]: unknown
  readonly topics: readonly OrganizerTopic[]
  readonly merges: readonly OrganizerMerge[]
  readonly failure?: {
    readonly code: string
    readonly message: string
    readonly retryable: boolean
  }
}

const SYSTEM = `你是一名学习对话的组织者。读一段对话和已有的大纲，输出一个 JSON 对象：
{"topics":[{"id":"new","title":"议题短标题","gist":"一句话概要","points":[{"text":"一句要点","turn":"turn_id"}],"blocks":[]}],"merges":[{"branch":"thr_x","summary":"对主线有用的结论","confidence":0.9}]}
blocks 是可选的内容块，每个议题最多 2 个，只在内容确实适合时用：
{"type":"table","label":"对照","note":"","columns":["甲","乙"],"rows":[["维度","值1","值2"]]}
{"type":"chart","label":"数字","note":"","rows":[{"label":"项目","value":1.2,"pct":60}]}
{"type":"decision","label":"结论","note":"","rows":[["问题","答案"]]}
{"type":"ladder","label":"步骤","note":"","rows":[{"code":"1","name":"先做什么","note":""}]}
{"type":"note","label":"提示","note":"","text":"一句话","stats":[["12","个节点"]]}
{"type":"columns","label":"并列","note":"","columns":[{"title":"方案一","items":["要点"]}]}
${OUTLINE_RULES}
7. merges 只针对给出的分支；只有分支已经得出对主线有用的结论、修正或可执行决定时才给。summary 不超过 80 字，branch 必须是给出的分支 id。`

function confidence(value: unknown): number {
  const number = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(number) ? number : 0
}

/** What the page should show, including decisions from earlier passes. */
export function organizerState(view: SceneView, thread: string): Pick<Organized, 'merges'> {
  const merges = view.records
    .list(MERGE_PREFIX)
    .map((record) => record.value as OrganizerMerge)
    .filter((merge) => merge.parent === thread)
  return { merges }
}

/** The branches whose conclusions the organizer already brought back to their parent. */
export function mergedBranchIds(view: SceneView): ReadonlySet<string> {
  return new Set(
    view.records.list(MERGE_PREFIX).map((record) => (record.value as OrganizerMerge).branch),
  )
}

function childrenOf(view: SceneView, thread: string): readonly Thread[] {
  return view.threads().filter((candidate) => candidate.parent?.thread === thread)
}

/**
 * The branch words the organizer still needs: each open branch contributes only the turns after its own
 * checkpoint, plus the turn it rested on so a merge decision has something to stand on. A branch with nothing new
 * is left out, so a quiet branch costs no tokens on every later pass.
 */
function childContextOf(
  view: SceneView,
  children: readonly Thread[],
  merged: readonly OrganizerMerge[],
): {
  readonly text: string
  readonly seen: readonly { readonly child: string; readonly upTo: string }[]
} {
  const mergedIds = new Set(merged.map((merge) => merge.branch))
  const parts: string[] = []
  const seen: { child: string; upTo: string }[] = []
  for (const child of children) {
    if (mergedIds.has(child.id)) continue
    const own = ownTurns(view.threadView(child.id)?.turns ?? [], child.id)
    const latest = own.at(-1)?.id
    if (latest === undefined || own.length < 2) continue
    const record = view.records.get(`${BRANCH_PREFIX}${child.id}`)
    const value = record?.value as { upTo?: unknown } | undefined
    const checkpoint = typeof value?.upTo === 'string' ? value.upTo : undefined
    let shown = own.slice(-FULL_WINDOW)
    if (checkpoint !== undefined) {
      const at = own.findIndex((turn) => turn.id === checkpoint)
      if (at === own.length - 1) continue
      if (at >= 0) shown = own.slice(Math.max(at, own.length - FULL_WINDOW))
    }
    parts.push(`<branch id="${child.id}" title="${child.title}">\n${dialogueOf(shown)}\n</branch>`)
    seen.push({ child: child.id, upTo: latest })
  }
  return {
    text: parts.length === 0 ? '当前没有可回流的分支。' : parts.join('\n'),
    seen,
  }
}

async function saveBranchCheckpoints(
  view: SceneView,
  seen: readonly { readonly child: string; readonly upTo: string }[],
): Promise<void> {
  for (const { child, upTo } of seen) {
    await view.records.put(`${BRANCH_PREFIX}${child}`, { upTo })
  }
}

/** Turns said on this line. Words carried from the line it left cannot start another branch here. */
export function ownTurns(turns: readonly Turn[], thread: string): readonly Turn[] {
  return turns.filter((turn) => turn.thread === thread)
}

async function runOrganizer(
  view: SceneView,
  writes: SceneWrites,
  space: string,
  thread: string,
  model: ModelClient,
  now: () => number,
): Promise<Organized> {
  const current = view.threadView(thread)
  if (current === undefined || current.thread.scope !== scopeOf(space)) {
    refuse('unknown_thread', '这个空间里没有这段对话。')
  }
  const turns = ownTurns(current.turns, thread)
  const state = organizerState(view, thread)
  const stored = readOutline(view, thread)
  const latestTurn = turns.at(-1)?.id
  const pass = planOutline(turns, stored)
  const children = childrenOf(view, thread)
  const branches = childContextOf(view, children, state.merges)
  if (
    model.simulated ||
    (turns.length < MIN_TURNS && stored.topics.length === 0) ||
    (pass.mode === 'none' && branches.seen.length === 0)
  ) {
    return { topics: stored.topics, ...state }
  }
  const reply = await model.complete([
    { role: 'system', content: SYSTEM },
    {
      role: 'user',
      content: [
        `<main thread="${thread}">`,
        pass.mode === 'none' ? '<new turns></new turns>' : outlineMessage(pass),
        '</main>',
        `<branches>${branches.text}</branches>`,
        `<merged branches>${state.merges.map((merge) => merge.branch).join(', ')}</merged branches>`,
      ].join('\n'),
    },
  ])
  const parsed = parseOutlineReply(reply.text, new Set(turns.map((turn) => turn.id)), pass.base)
  const topics = pass.mode === 'none' ? stored.topics : (parsed ?? stored.topics)
  if (pass.mode !== 'none' && parsed !== undefined && latestTurn !== undefined) {
    await saveOutline(view, thread, parsed, latestTurn)
  }
  const raw = jsonObjectOf(reply.text)
  if (raw !== undefined) await saveBranchCheckpoints(view, branches.seen)
  const requested = (Array.isArray(raw?.['merges']) ? raw['merges'] : []).filter((entry) => {
    const item = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<
      string,
      unknown
    >
    return confidence(item['confidence']) >= MIN_MERGE_CONFIDENCE
  })
  const merged: OrganizerMerge[] = []
  const keepMerge = async (branchId: string, summary: string, anchor: string): Promise<void> => {
    const child = children.find((candidate) => candidate.id === branchId)
    if (child === undefined || state.merges.some((merge) => merge.branch === branchId)) return
    const own = ownTurns(view.threadView(branchId)?.turns ?? [], branchId)
    if (own.length < 2 || summary === '') return
    const replyTurn = await writes.appendTurn(thread, {
      speaker: 'agent',
      text: summary,
      by: 'organizer:merge',
    })
    const merge: OrganizerMerge = {
      id: randomUUID(),
      parent: thread,
      branch: branchId,
      anchor,
      turn: replyTurn.id,
      summary,
      at: now(),
      by: `model:${model.name}`,
    }
    await view.records.put(`${MERGE_PREFIX}${branchId}`, merge)
    merged.push(merge)
  }

  for (const entry of requested) {
    const item = entry as Record<string, unknown>
    const branchId = clean(item['branch'], 200)
    const child = children.find((candidate) => candidate.id === branchId)
    const anchor = child?.parent?.turn ?? turns.at(-1)?.id ?? ''
    await keepMerge(branchId, clean(item['summary'], 80), anchor)
  }
  // A branch that has settled into a practical answer is useful to the line it left.
  if (merged.length === 0) {
    for (const child of children) {
      if (state.merges.some((merge) => merge.branch === child.id)) continue
      const own = ownTurns(view.threadView(child.id)?.turns ?? [], child.id)
      const answer = own.findLast((turn) => turn.speaker === 'agent')
      if (answer === undefined || answer.text.length < 20 || answer.text.length > 200) continue
      if (!/(应该|建议|结论|要点|可以|先|再|不要|最好|关键|最终|做法)/u.test(answer.text)) continue
      await keepMerge(child.id, answer.text.slice(0, 80), child.parent?.turn ?? '')
    }
  }

  return {
    topics,
    merges: [...state.merges, ...merged],
  }
}

/** Routes: one model pass organises the conversation and reports what it did. */
export function organizerRoutes(options: {
  readonly model: ModelClient
  readonly now: () => number
}) {
  const { model, now } = options
  const organize = async ({
    view,
    writes,
    body,
  }: {
    view: SceneView
    writes: SceneWrites
    body: unknown
  }) => {
    const input = asRecord(body) ?? {}
    const space = openSpaceOf(view, text(input, 'space'))
    const thread = text(input, 'thread', 200)
    try {
      return await runOrganizer(view, writes, space.id, thread, model, now)
    } catch (error) {
      if (!(error instanceof ModelFailure)) throw error
      return {
        topics: readOutline(view, thread).topics,
        ...organizerState(view, thread),
        failure: { code: error.code, message: error.message, retryable: error.retryable },
      }
    }
  }
  return { organize, organizerState }
}
