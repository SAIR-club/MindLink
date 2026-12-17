import { readSse } from './sse.js'
import type {
  AgentSession,
  AgentSessionSummary,
  AgentUse,
  Answer,
  Challenge,
  Citation,
  ConversationSummary,
  FoundPassage,
  HeldNode,
  LaunchPlan,
  MaterialSummary,
  ModelImage,
  NotesExport,
  ObjectiveReading,
  Plan,
  PublicQuestion,
  QuizStanding,
  SessionOutcome,
  Space,
  TextEncoding,
  Topic,
  TrailEntry,
  WordsBy,
} from '@mindlink/workbench'

/** The page's only way to the graph: the same REST API any other client has. */

export type {
  AgentUse,
  Answer,
  AnswerSegment,
  Challenge,
  Citation,
  Evidence,
  FoundPassage,
  HeldNode,
  LaunchPlan,
  MaterialSummary,
  ModelImage,
  ObjectiveReading,
  Plan,
  PublicQuestion,
  QuizStanding,
  SessionEvent,
  SessionOutcome,
  Space,
  Step,
  Topic,
  TrailEntry,
  WordsBy,
} from '@mindlink/workbench'

export interface Session {
  readonly id: string
  readonly title: string
  readonly createdAt: number
  /** The conversation this one branched from, and the turn it branched at. Absent on one that never branched. */
  readonly parent?: { readonly thread: string; readonly turn: string }
  /** Turns said on this line itself, not carried over from the one it left. */
  readonly ownTurns?: number
  /** Whether the organizer has merged this branch back into the line it left. */
  readonly merged?: boolean
}

export interface AgentSetup {
  readonly servers: readonly { id: string; url: string; enabled: boolean }[]
  readonly skills: readonly {
    id: string
    title: string
    instruction?: string
    enabled: boolean
  }[]
  readonly tools: readonly { server: string; name: string; description?: string }[]
}

export interface Turn {
  readonly id: string
  readonly speaker: 'learner' | 'agent'
  readonly text: string
  readonly answer?: Answer
  /** Absent only on a turn still being sent. */
  readonly by?: string
  readonly writtenWith?: 'person' | 'agent'
  /** Carried over from the conversation this branch left, not said on it. */
  readonly inherited?: boolean
}

export interface MaterialText {
  readonly id: string
  readonly title: string
  readonly text: string
  readonly version: number
  /** How the text was read: a Markdown note renders as Markdown, the rest as written. */
  readonly kind?: 'text' | 'markdown' | 'pdf'
  /** Where each page of a PDF starts and ends in the text. */
  readonly pages?: readonly {
    readonly page: number
    readonly start: number
    readonly end: number
  }[]
  /** A note's wikilinks: where each one's shown words stand, and the note and heading it names. */
  readonly links?: readonly {
    readonly start: number
    readonly end: number
    readonly note: string
    readonly heading?: string
  }[]
}

export interface Failure {
  readonly code: string
  readonly message: string
  readonly retryable: boolean
}

/** A round of questions on what the person confirmed. The answers stay on the service. */
export interface QuizRound {
  readonly round: string
  readonly questions: readonly {
    readonly attempt: string
    readonly node: string
    readonly label: string
    readonly question: PublicQuestion
  }[]
  readonly skipped: readonly { readonly node: string; readonly label: string }[]
  readonly notice?: string
}

export interface QuizResult {
  readonly correct?: boolean
  readonly estimate?: 'correct' | 'partial' | 'wrong'
  readonly verdict?: string
  readonly feedback?: Answer
  readonly standing?: QuizStanding
  /** Wrong or partly right: the passage the question came from, to read again. */
  readonly source?: Citation
  /** The sentence in `source` that matters, with a short lead-in: offsets into its quote and its words. */
  readonly focus?: { readonly start: number; readonly end: number; readonly text: string }
  readonly failure?: Failure
}

export interface Asked {
  readonly thread: string
  readonly turn: string
  readonly reply?: string
  readonly answer?: Answer
  readonly failure?: Failure
  /** With no model set: what the material says near the question, to read. Never an answer. */
  readonly passages?: readonly FoundPassage[]
}

export type SummaryBlock =
  | {
      readonly type: 'table'
      readonly label?: string
      readonly note?: string
      readonly columns: readonly string[]
      readonly rows: readonly (readonly string[])[]
    }
  | {
      readonly type: 'chart'
      readonly label?: string
      readonly note?: string
      readonly rows: readonly {
        readonly label: string
        readonly value: number
        readonly pct: number
      }[]
    }
  | {
      readonly type: 'decision'
      readonly label?: string
      readonly note?: string
      readonly rows: readonly (readonly [string, string])[]
    }
  | {
      readonly type: 'ladder'
      readonly label?: string
      readonly note?: string
      readonly rows: readonly {
        readonly code: string
        readonly name: string
        readonly note?: string
      }[]
    }
  | {
      readonly type: 'note'
      readonly label?: string
      readonly note?: string
      readonly text: string
      readonly stats?: readonly (readonly [string, string])[]
    }
  | {
      readonly type: 'columns'
      readonly label?: string
      readonly note?: string
      readonly columns: readonly { readonly title: string; readonly items: readonly string[] }[]
    }

export interface Outline {
  readonly topics: readonly {
    readonly id: string
    readonly title: string
    readonly gist: string
    readonly points: readonly { readonly text: string; readonly turn: string }[]
    readonly blocks?: readonly SummaryBlock[]
  }[]
  readonly branches?: readonly {
    readonly id: string
    readonly parent: string
    readonly turn: string
    readonly title: string
    readonly at: number
    readonly by: string
  }[]
  readonly merges?: readonly {
    readonly id: string
    readonly parent: string
    readonly branch: string
    readonly anchor: string
    readonly turn: string
    readonly summary: string
    readonly at: number
    readonly by: string
  }[]
  readonly failure?: Failure
}

export interface PendingCandidate {
  readonly id: string
  readonly proposal: {
    readonly kind: string
    readonly label?: string
    readonly relation?: string
    /** A link's ends: a node id, or `cand:<id>` of a candidate still waiting. */
    readonly from?: string
    readonly to?: string
    readonly nodeType?: string
    readonly properties?: Readonly<Record<string, unknown>>
  }
  readonly rationale: string
  readonly basis?: string
  readonly wordsBy?: WordsBy
  /** The parts of the material it was drawn from, as the answer it came from cited them. */
  readonly topics?: readonly Topic[]
  /** Where the proposal was proposed, and the words it was distilled from. */
  readonly proposedBy?: string
  readonly proposedAt?: number | string
  readonly origin?: {
    readonly excerpt?: string
    readonly turn?: string
    readonly speaker?: string
  }
  /** A pending relation in words. It can be accepted only once both its ends are confirmed. */
  /** Another wording, held or waiting, that says nearly the same. */
  readonly similar?: string
  readonly link?: { readonly fromLabel: string; readonly toLabel: string; readonly ready: boolean }
  /** A pending change to a held understanding: which one, which dimension, to which level, all in words. */
  readonly state?: { readonly label: string; readonly dimension: string; readonly level: string }
}

/** A candidate proposed outside any space: who proposed it, for whom, and from where. */
export interface UnfiledCandidate extends PendingCandidate {
  readonly owner: string
  readonly proposedBy: string
  readonly proposedAt: string
  readonly speaker?: string
  /** Whether it can be filed in a space; only a node or a claim can. */
  readonly fileable: boolean
  /** The person already holds an understanding in exactly these words. */
  readonly held?: boolean
}

export interface Dimension {
  readonly id: string
  readonly labelZh: string
  readonly levelLabelsZh: readonly { readonly level: string; readonly label: string }[]
}

export interface Understanding {
  readonly nodes: readonly HeldNode[]
  readonly pending: readonly PendingCandidate[]
  readonly challenges: readonly Challenge[]
  readonly dimensions: readonly Dimension[]
}

export interface Offered {
  readonly suggestions: readonly { readonly id: string }[]
  readonly message?: string
  readonly failure?: Failure
}

export interface WorkflowInfo {
  readonly id: string
  readonly title: string
  readonly description: string
  /** The blocks it runs, in order: once at the start, for each focus, and once at the end. */
  readonly opening: readonly string[]
  readonly perFocus: readonly string[]
  readonly closing: readonly string[]
}

export interface BlockInfo {
  readonly id: string
  readonly title: string
  readonly description?: string
  readonly interaction: string
  readonly maxRounds?: number
}

export interface LayerInfo {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly blocks: readonly string[]
}

export interface PlanProposal {
  readonly plan: Plan
  readonly notice?: string
}

export interface PlanDetail {
  readonly plan: Plan
  readonly turns: readonly Turn[]
  readonly question?: PublicQuestion
  /** How each answered question came out, and whether the person said it was a wrong question. */
  readonly attempts?: readonly AnsweredAttempt[]
}

export interface AnsweredAttempt {
  readonly id: string
  readonly step: string
  /** The turn that said how it came out, where the person reads the verdict. */
  readonly turn?: string
  readonly correct?: boolean
  readonly estimate?: 'correct' | 'partial' | 'wrong'
  readonly disputed: boolean
}

export interface PlanMove {
  readonly plan: Plan
  readonly question?: PublicQuestion
  readonly failure?: Failure
}

export interface Status {
  readonly plans: readonly {
    readonly id: string
    readonly topic: string
    readonly status: Plan['status']
    readonly done: number
    readonly total: number
  }[]
  readonly checked: { readonly correct: number; readonly total: number }
  readonly estimated: {
    readonly correct: number
    readonly partial: number
    readonly wrong: number
    readonly unjudged: number
  }
  /** Answers to questions the person said were wrong, left out of the counts above. */
  readonly disputed?: number
  readonly confirmed: number
  readonly review: readonly {
    readonly focus: string
    readonly dueAt: number
    readonly due: boolean
    readonly reason: string
  }[]
}

export interface Me {
  readonly actorId: string
  readonly mode: 'local' | 'shared'
  readonly sharing: boolean
  readonly names: Readonly<Record<string, string>>
}

export interface PublicationSummary {
  readonly id: string
  readonly author: string
  readonly createdAt: number
  readonly rootLabel: string
  readonly members: number
  readonly version: number
  readonly note?: string
}

export interface PublicNode {
  readonly nodeId: string
  readonly label: string
  readonly author: string
  readonly origin?: { readonly excerpt?: string }
  readonly confirmation: 'person' | 'delegation'
}

export interface PublicationDetail {
  readonly publication: {
    readonly id: string
    readonly actorId: string
    readonly createdAt: number
    readonly root: string
    readonly note?: string
  }
  readonly live: boolean
  readonly nodes: readonly PublicNode[]
  readonly edges: readonly {
    readonly id: string
    readonly type: string
    readonly from: string
    readonly to: string
  }[]
  readonly versions: readonly string[]
  readonly responses: readonly {
    readonly publication: string
    readonly author: string
    readonly node: string
    readonly label: string
    readonly relation: string
    readonly target: string
    readonly note?: string
  }[]
  readonly answered: readonly {
    readonly node: string
    readonly label: string
    readonly relation: string
    readonly target: string
    readonly space: string
  }[]
  readonly cited: readonly {
    readonly node: string
    readonly space: string
    readonly publication: string
  }[]
}

export interface PublicationPlan {
  readonly public: { readonly nodes: readonly PublicNode[] }
  readonly private: { readonly otherNodes: number }
}

export interface PublishChoices {
  readonly related: readonly { readonly nodeId: string; readonly label: string }[]
  readonly published?: string
  readonly earlier?: { readonly id: string; readonly rootLabel: string }
  /** Why the person answered as they did, so far only theirs: publishing it is their choice. */
  readonly reason?: string
}

export interface PublicationUpdate {
  readonly adopted: string
  readonly newer: string
  readonly author: string
  readonly added: readonly { readonly nodeId: string; readonly label: string }[]
  readonly removed: readonly { readonly nodeId: string; readonly label: string }[]
}

export interface LineageStep {
  readonly nodeId?: string
  readonly label?: string
  readonly author: string
  readonly publication?: string
  readonly relation?: string
  readonly reason?: string
  readonly withdrawn?: true
}

interface PublishRequest {
  readonly root: string
  readonly include?: readonly string[]
  readonly supersedes?: string
  readonly note?: string
}

export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

async function request<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let response: Response
  try {
    response = await fetch(`/api/v1${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      ...(signal === undefined ? {} : { signal }),
      ...(body === undefined
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    })
  } catch {
    throw new ApiError('offline', '连不上服务。请确认它还在运行，然后重试。')
  }
  // A session lives as long as the service: after a restart the page has to fetch a new one, or sign in again.
  if (response.status === 401) {
    throw new ApiError('signed_out', '需要重新进入：请刷新页面。')
  }
  const payload = (await response.json().catch(() => ({}))) as {
    readonly code?: string
    readonly error?: string
  }
  if (!response.ok) {
    throw new ApiError(
      payload.code ?? 'failed',
      payload.error ?? `请求失败（${response.status}）。`,
    )
  }
  return payload as T
}

/** A scene route that answers as `text/event-stream`; `done` carries the same JSON the plain route returns. */
async function streamScene<T>(
  path: string,
  body: unknown,
  onEvent: (event: string, data: Record<string, unknown>) => void,
): Promise<T> {
  let response: Response
  try {
    response = await fetch(`/api/v1/scene/workbench${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    throw new ApiError('offline', '连不上服务。请确认它还在运行，然后重试。')
  }
  if (response.status === 401) throw new ApiError('signed_out', '需要重新进入：请刷新页面。')
  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as {
      readonly code?: string
      readonly error?: string
    }
    throw new ApiError(
      payload.code ?? 'failed',
      payload.error ?? `请求失败（${response.status}）。`,
    )
  }
  let done: T | undefined
  let failure: { code: string; message: string } | undefined
  // A stream that breaks off, or ends without its last event, lost the answer on the way: say so plainly.
  const dropped = new ApiError('dropped', '连接中断了，这次回答没有收到。')
  await readSse(response, (event, data) => {
    const payload = (typeof data === 'object' && data !== null ? data : {}) as Record<
      string,
      unknown
    >
    if (event === 'failure') {
      failure = {
        code: typeof payload['code'] === 'string' ? payload['code'] : 'failed',
        message: typeof payload['message'] === 'string' ? payload['message'] : '回答没有完成。',
      }
    }
    if (event === 'done') done = payload as T
    onEvent(event, payload)
  }).catch(() => {
    if (done === undefined) throw dropped
  })
  if (failure !== undefined) throw new ApiError(failure.code, failure.message)
  if (done === undefined) throw dropped
  return done
}

/** The model behind answers, as the page may see it: never the key. */
export interface ModelInfo {
  readonly name: string
  readonly simulated: boolean
  readonly source?: 'environment' | 'settings' | 'none'
  readonly baseUrl?: string
  readonly model?: string
  readonly hasKey?: boolean
  readonly reasoningEffort?: string
}

export type ModelChange =
  | { readonly model: ModelInfo }
  | { readonly failure: { readonly code: string; readonly message: string } }

/** A try of the model settings, which keeps nothing. */
export type ModelCheck =
  | { readonly ok: true; readonly model: string; readonly milliseconds: number }
  | { readonly ok: false; readonly problem: string; readonly message: string }

/** One agent of this computer and its connection to the workbench. */
export interface AgentInfo {
  readonly id: string
  readonly name: string
  readonly maker?: string
  readonly kind: 'cli' | 'editor' | 'desktop' | 'extension' | 'manager' | 'custom'
  readonly installed: boolean
  /** Absent when its settings could not be read to tell. */
  readonly connected?: boolean
  readonly current?: boolean
  readonly how: 'command' | 'settings' | 'skill' | 'manual'
  readonly file?: string
  readonly source?: 'plugin'
  /** Connecting or disconnecting runs a plugin's command, shown first and run only once confirmed. */
  readonly confirms?: true
  readonly address: string
  readonly after?: string
  readonly use?: AgentUse
}

export interface CustomAgentRequest {
  readonly name: string
  readonly file?: string
  readonly key?: string
  readonly style?: string
}

/** A conversation of the workbench, across spaces, as the person named it. */
export type ConversationInfo = ConversationSummary

/** A conversation an agent of this computer keeps for itself. */
export type AgentSessionInfo = AgentSessionSummary

export type AgentSessionDetail = AgentSession

const scene = (path: string, body?: unknown): Promise<unknown> =>
  request(`/scene/workbench${path}`, body)

const encoded = (value: string): string => encodeURIComponent(value)

function base64Of(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve((reader.result as string).split(',')[1] ?? '')
    reader.onerror = () => reject(new ApiError('unreadable', `读不了文件“${file.name}”。`))
    reader.readAsDataURL(file)
  })
}

/** Reads a picture for the question box. */
export async function imageOf(file: File): Promise<ModelImage> {
  return {
    data: await base64Of(file),
    mimeType: file.type.startsWith('image/') ? file.type : 'image/png',
  }
}

export const api = {
  me: () => request<Me>('/me'),
  /** An agent's own transcript becomes scoped candidate understanding, waiting for the person's review. */
  distillTranscript: (space: string, title: string, text: string) =>
    request<Offered>('/distill', { title, text, scope: `workbench:${space}` }),
  async signIn(token: string): Promise<void> {
    try {
      await request('/session', { token })
    } catch (error) {
      if (error instanceof ApiError && error.code === 'signed_out') {
        throw new ApiError('bad_token', '这个令牌不对，或者已经被撤销。')
      }
      throw error
    }
  },
  publications: (query: string, author: string | undefined) => {
    const asked = new URLSearchParams()
    if (query !== '') asked.set('q', query)
    if (author !== undefined) asked.set('author', author)
    return request<{ publications: readonly PublicationSummary[] }>(
      `/publications${asked.size === 0 ? '' : `?${asked.toString()}`}`,
    )
  },
  publication: (id: string) =>
    scene(`/sharing/publication?id=${encoded(id)}`) as Promise<PublicationDetail>,
  publishable: (space: string, node: string) =>
    scene(
      `/sharing/publishable?space=${encoded(space)}&node=${encoded(node)}`,
    ) as Promise<PublishChoices>,
  // Publishing, withdrawing and adopting are the person's, through the API's own routes. A scene route cannot do them.
  previewPublication: (body: PublishRequest) =>
    request<PublicationPlan>('/publications/preview', body),
  publish: (body: PublishRequest) =>
    request<{ publication: { id: string } }>('/publications', body),
  withdrawPublication: (id: string) => request(`/publications/${encoded(id)}/withdraw`, {}),
  adopt: (publication: string, node: string, dimensions: Readonly<Record<string, string>>) =>
    request(`/publications/${encoded(publication)}/adopt`, { node, dimensions }),
  placeCited: (space: string, publication: string, node: string) =>
    scene('/sharing/cite', { space, publication, node }),
  respond: (
    space: string,
    publication: string,
    node: string,
    label: string,
    relation: 'forks' | 'contradicts' | 'supports',
    reason: string,
  ) =>
    scene('/sharing/respond', {
      space,
      publication,
      node,
      label,
      relation,
      ...(reason === '' ? {} : { reason }),
    }) as Promise<Offered>,
  lineage: (node: string) =>
    scene(`/sharing/lineage?node=${encoded(node)}`) as Promise<{
      steps: readonly LineageStep[]
    }>,
  publicationUpdates: () =>
    scene('/sharing/updates') as Promise<{ updates: readonly PublicationUpdate[] }>,
  keepCited: (newer: string) => scene('/sharing/updates/keep', { newer }),
  model: () => scene('/model') as Promise<ModelInfo>,
  saveModel: (settings: {
    baseUrl: string
    model: string
    apiKey?: string
    reasoningEffort?: string
  }) => scene('/model/settings', settings) as Promise<ModelChange>,
  clearModel: () => scene('/model/clear', {}) as Promise<ModelChange>,
  checkModel: (settings?: {
    baseUrl: string
    model: string
    apiKey?: string
    reasoningEffort?: string
  }) => scene('/model/check', settings ?? {}) as Promise<{ check: ModelCheck }>,
  agents: () =>
    scene('/agents') as Promise<{
      agents: readonly AgentInfo[]
      others: readonly AgentUse[]
      plugins?: { folder: string; problems: readonly { file: string; reason: string }[] }
    }>,
  importAgentPlugin: (manifest: string) =>
    scene('/agents/plugins', { manifest }) as Promise<{ agent: AgentInfo }>,
  removeAgentPlugin: (id: string) => scene('/agents/plugins/remove', { id }),
  agentPlan: (id: string, action: 'connect' | 'disconnect') =>
    scene('/agents/plan', { id, action }) as Promise<{ plan: LaunchPlan | null }>,
  connectAgent: (id: string, confirm?: string) =>
    scene('/agents/connect', { id, ...(confirm === undefined ? {} : { confirm }) }) as Promise<{
      agent: AgentInfo
      said?: string
    }>,
  disconnectAgent: (id: string, confirm?: string) =>
    scene('/agents/disconnect', { id, ...(confirm === undefined ? {} : { confirm }) }) as Promise<{
      agent: AgentInfo
    }>,
  addCustomAgent: (agent: CustomAgentRequest) =>
    scene('/agents/custom', agent) as Promise<{ agent: AgentInfo }>,
  removeCustomAgent: (id: string) => scene('/agents/custom/remove', { id }),
  forgetAgentUse: (key: string) => scene('/agents/forget', { key }),
  conversations: (archived: boolean) =>
    scene(`/conversations${archived ? '?archived=1' : ''}`) as Promise<{
      conversations: readonly ConversationInfo[]
    }>,
  updateConversation: (thread: string, change: { title?: string; archived?: boolean }) =>
    scene('/conversations/update', { thread, ...change }),
  agentSessions: (agent: string | undefined, q: string) => {
    const query = new URLSearchParams()
    if (agent !== undefined) query.set('agent', agent)
    if (q !== '') query.set('q', q)
    const shown = query.toString()
    return scene(`/agent-sessions${shown === '' ? '' : `?${shown}`}`) as Promise<{
      agents: readonly { id: string; name: string; found: boolean }[]
      sessions: readonly AgentSessionInfo[]
    }>
  },
  agentSession: (agent: string, id: string) =>
    scene(`/agent-sessions/read?agent=${encoded(agent)}&id=${encoded(id)}`) as Promise<{
      session: AgentSessionDetail
    }>,
  spaces: () => scene('/spaces') as Promise<{ spaces: readonly Space[] }>,
  createSpace: (name: string) => scene('/spaces', { name }) as Promise<{ space: Space }>,
  updateSpace: (space: string, change: { name?: string; archived?: boolean }) =>
    scene('/spaces/update', { space, ...change }) as Promise<{ space: Space }>,
  materials: (space: string) =>
    scene(`/materials?space=${encoded(space)}`) as Promise<{
      materials: readonly MaterialSummary[]
    }>,
  material: (id: string) =>
    scene(`/material?id=${encoded(id)}`) as Promise<{ material: MaterialText }>,
  /** `title` is the name the material keeps; a file from a picked folder keeps its path inside the folder. */
  async upload(space: string, file: File, title = file.name) {
    return api.uploadRead(space, title, await base64Of(file))
  },
  /** A file read for `uploadRead`, so a folder's next files can be read while one is on its way. */
  readForUpload: base64Of,
  uploadRead: (space: string, title: string, contentBase64: string) =>
    scene('/materials', { space, fileName: title, contentBase64 }) as Promise<{
      id: string
      duplicate: boolean
      /** Only when the file was not UTF-8 and was converted from this. */
      encoding?: TextEncoding
      /** Only when a UTF-8 file had damaged bytes: how many places were replaced. */
      replaced?: number
    }>,
  async replace(id: string, file: File) {
    return scene('/materials/replace', {
      id,
      fileName: file.name,
      contentBase64: await base64Of(file),
    }) as Promise<{ id: string; version: number; encoding?: TextEncoding; replaced?: number }>
  },
  /** The person's own name for a material; the file it came from stays beside it. */
  renameMaterial: (id: string, title: string) =>
    scene('/materials/rename', { id, title }) as Promise<{ id: string; title: string }>,
  deleteMaterial: (id: string) => scene('/materials/delete', { id }),
  sessions: (space: string) =>
    scene(`/sessions?space=${encoded(space)}`) as Promise<{ sessions: readonly Session[] }>,
  session: (thread: string) =>
    scene(`/session?thread=${encoded(thread)}`) as Promise<{
      turns: readonly Turn[]
      rewound?: string
    }>,
  outline: (space: string, thread: string) =>
    scene('/outline', { space, thread }) as Promise<Outline>,
  organize: (space: string, thread: string) =>
    scene('/organize', { space, thread }) as Promise<Outline>,
  /** A new line of a conversation from one of the turns it shows. The original stays as it is. */
  fork: (space: string, thread: string, turn: string, title?: string) =>
    scene('/sessions/fork', {
      space,
      thread,
      turn,
      ...(title === undefined ? {} : { title }),
    }) as Promise<{ session: Session }>,
  agent: () => scene('/agent') as Promise<AgentSetup>,
  saveMcp: (servers: readonly { id: string; url: string; enabled: boolean }[]) =>
    scene('/agent/mcp', { servers }) as Promise<{
      servers: readonly { id: string; url: string; enabled: boolean }[]
      tools: readonly { server: string; name: string; description?: string }[]
    }>,
  saveSkills: (ids: readonly string[]) =>
    scene('/agent/skills', { ids }) as Promise<{
      skills: readonly { id: string; title: string; instruction?: string; enabled: boolean }[]
    }>,
  rewind: (space: string, thread: string, turn: string) =>
    scene('/rewind', { space, thread, turn }) as Promise<{
      thread: string
      turn: string
      hidden: number
    }>,
  clearRewind: (space: string, thread: string) =>
    scene('/rewind/clear', { space, thread }) as Promise<{ thread: string }>,
  ask(
    space: string,
    question: string,
    thread: string | undefined,
    retry: boolean,
    onText?: (soFar: string) => void,
    onTool?: (label: string) => void,
    images?: readonly ModelImage[],
    onOpen?: (id: string) => void,
    editTurn?: string,
  ): Promise<Asked> {
    const body = {
      space,
      question,
      ...(thread === undefined ? {} : { thread }),
      ...(retry ? { retry } : {}),
      ...(images === undefined || images.length === 0 ? {} : { images }),
      ...(editTurn === undefined ? {} : { editTurn }),
    }
    if (
      onText === undefined &&
      onOpen === undefined &&
      (images === undefined || images.length === 0)
    ) {
      return scene('/ask', body) as Promise<Asked>
    }
    let kept: { readonly thread: string; readonly turn: string } | undefined
    return streamScene<Asked>('/ask/stream', body, (event, data) => {
      if (event === 'open' && typeof data['id'] === 'string') onOpen?.(data['id'])
      if (event === 'asked' && typeof data['thread'] === 'string') {
        kept = {
          thread: data['thread'],
          turn: typeof data['turn'] === 'string' ? data['turn'] : '',
        }
      }
      if (event === 'text' && typeof data['text'] === 'string') onText?.(data['text'])
      if (event === 'tool' && typeof data['tool'] === 'string') {
        const detail = typeof data['detail'] === 'string' ? data['detail'] : ''
        onTool?.(detail === '' ? data['tool'] : `${data['tool']} · ${detail}`)
      }
    }).catch((error: unknown) => {
      // The question was already kept when the stream dropped: the page lands on its conversation, which may be a
      // new one, and a retry there answers that same turn.
      if (!(error instanceof ApiError) || error.code !== 'dropped' || kept === undefined)
        throw error
      return { ...kept, failure: { code: error.code, message: error.message, retryable: true } }
    })
  },
  stop: (id: string) => scene('/ask/stop', { id }),
  steer: (id: string, text: string) => scene('/ask/steer', { id, text }),
  followUp: (id: string, text: string) => scene('/ask/follow-up', { id, text }),
  candidates: (space: string, thread: string, reply: string) =>
    scene('/candidates', { space, thread, reply }) as Promise<Offered>,
  candidatesFromTurn: (space: string, thread: string, turn: string) =>
    scene('/candidates/turn', { space, thread, turn }) as Promise<Offered>,
  /** The person's own words about a passage they picked in a material, by its offsets into that version's text. */
  candidateFromPassage: (
    space: string,
    passage: { material: string; version: number; start: number; end: number },
    label: string,
  ) => scene('/candidates/passage', { space, ...passage, label }) as Promise<Offered>,
  candidatesFromThread: (space: string, thread: string) =>
    scene('/candidates/thread', { space, thread }) as Promise<Offered>,
  /** Has the model read what new candidates bear on among what is held; the links wait like any candidate. */
  relations: (space: string, suggestions: readonly string[]) =>
    scene('/understanding/relations', { space, suggestions }) as Promise<{
      related: number
      suggestions?: readonly string[]
    }>,
  trail: (space: string, node: string) =>
    scene(`/understanding/trail?space=${encoded(space)}&node=${encoded(node)}`) as Promise<{
      trail: readonly TrailEntry[]
    }>,
  revise: (space: string, node: string, label: string, reason: string) =>
    scene('/understanding/revise', {
      space,
      node,
      label,
      ...(reason === '' ? {} : { reason }),
    }) as Promise<Offered>,
  relate: (space: string, from: string, to: string, relation: 'contradicts' | 'supports') =>
    scene('/understanding/relate', { space, from, to, relation }) as Promise<Offered>,
  challenge: (space: string, node: string, text?: string) =>
    scene('/understanding/challenge', {
      space,
      node,
      ...(text === undefined ? {} : { text }),
    }) as Promise<{ challenge?: Challenge; message?: string; failure?: Failure }>,
  settleChallenge: (
    challenge: string,
    status: 'dismissed' | 'conflict' | 'revised',
    extra: { reason?: string; revisedTo?: string },
  ) => scene('/understanding/challenge/settle', { challenge, status, ...extra }),
  // The person's own record of where they stand, through the API's own record route.
  record: (target: string, dimensions: Readonly<Record<string, string>>, reason: string) =>
    request('/record', { target, dimensions, reason }),
  workflows: () =>
    scene('/workflows') as Promise<{
      workflows: readonly WorkflowInfo[]
      blocks: readonly BlockInfo[]
      layers: readonly LayerInfo[]
    }>,
  saveFlow: (title: string, blocks: readonly string[]) =>
    scene('/workflows', { title, blocks }) as Promise<{
      flow: WorkflowInfo
      workflows: readonly WorkflowInfo[]
    }>,
  plans: (space: string) =>
    scene(`/plans?space=${encoded(space)}`) as Promise<{ plans: readonly Plan[] }>,
  plan: (id: string) => scene(`/plan?id=${encoded(id)}`) as Promise<PlanDetail>,
  disputeAttempt: (attempt: string, disputed: boolean) =>
    scene('/practice/dispute', { attempt, disputed }),
  quizStanding: (space: string) =>
    scene(`/quiz/standing?space=${encoded(space)}`) as Promise<{
      standings: readonly QuizStanding[]
    }>,
  startQuiz: (
    space: string,
    choice: { only?: 'shaky'; nodes?: readonly string[]; kinds: readonly string[] },
  ) => scene('/quiz/start', { space, ...choice }) as Promise<QuizRound>,
  answerQuiz: (attempt: string, response: string) =>
    scene('/quiz/answer', { attempt, response }) as Promise<QuizResult>,
  disputeQuiz: (attempt: string, disputed: boolean) =>
    scene('/quiz/dispute', { attempt, disputed }) as Promise<{ standing: QuizStanding }>,
  createPlan: (space: string, topic: string, minutes: number, workflow: string) =>
    scene('/plans', { space, topic, minutes, workflow }) as Promise<PlanProposal>,
  updatePlan: (
    plan: string,
    change: { status?: 'active' | 'paused'; steps?: readonly unknown[] },
  ) => scene('/plans/update', { plan, ...change }) as Promise<{ plan: Plan }>,
  act: (
    plan: string,
    action: string,
    text: string | undefined,
    retry: boolean,
    onText?: (soFar: string) => void,
  ): Promise<PlanMove> => {
    const body = {
      plan,
      action,
      ...(text === undefined ? {} : { text }),
      ...(retry ? { retry } : {}),
    }
    if (onText === undefined) return scene('/plans/act', body) as Promise<PlanMove>
    return streamScene<PlanMove>('/plans/act/stream', body, (event, data) => {
      if (event === 'text' && typeof data['text'] === 'string') onText(data['text'])
    })
  },
  status: (space: string) => scene(`/status?space=${encoded(space)}`) as Promise<Status>,
  outcomes: (space: string) =>
    scene(`/outcomes?space=${encoded(space)}`) as Promise<{
      objectives: readonly ObjectiveReading[]
      unlinked: number
      sessions: readonly SessionOutcome[]
    }>,
  /** The person ties one of their understandings to a learning objective. It changes nothing they hold. */
  linkObjective: (space: string, objective: string, node: string) =>
    scene('/objectives/link', { space, objective, node }) as Promise<{ linked: boolean }>,
  unlinkObjective: (space: string, objective: string, node: string) =>
    scene('/objectives/unlink', { space, objective, node }) as Promise<{ unlinked: boolean }>,
  understanding: (space: string) =>
    scene(`/understanding?space=${encoded(space)}`) as Promise<Understanding>,
  exportNotes: (space: string, authors: ReadonlyMap<string, string>) => {
    const query = new URLSearchParams({ space })
    for (const [id, name] of authors) query.set(`author.${id}`, name)
    return scene(`/understanding/export?${query}`) as Promise<NotesExport>
  },
  /** The person's own confirmed items as an Anki plain-text import, optionally only the shaky ones. */
  exportAnki: (space: string, onlyShaky: boolean) => {
    const query = new URLSearchParams({ space, ...(onlyShaky ? { only: 'shaky' } : {}) })
    return scene(`/understanding/anki?${query}`) as Promise<{ fileName: string; text: string }>
  },
  unfiled: () =>
    scene('/understanding/unfiled') as Promise<{ pending: readonly UnfiledCandidate[] }>,
  // The person's decision, through the API's own decision route. The workbench has no other way to make one.
  accept: (id: string) => request('/suggestions/decide', { id, action: 'accept' }),
  /** Accepts a candidate proposed outside any space and files it in the space the person chose. */
  acceptInto: (id: string, space: string) =>
    request('/suggestions/decide', { id, action: 'accept', scope: `workbench:${space}` }),
  dismiss: (id: string) => request('/suggestions/decide', { id, action: 'dismiss' }),
  acceptEdited: (candidate: PendingCandidate, label: string) =>
    request('/suggestions/decide', {
      id: candidate.id,
      action: 'modify',
      proposal: { ...candidate.proposal, label },
    }),
  /** A person's own reusable understanding, written through the API's person-only node route. */
  saveUnderstanding: async (space: string, label: string) => {
    const saved = await request<{ node: { readonly nodeId: string; readonly label: string } }>(
      '/nodes',
      { label, kind: 'claim', scope: `workbench:${space}` },
    )
    // Saving is the confirmation; its time goes in the export. The words are kept even if this fails.
    await scene('/understanding/saved', { space, node: saved.node.nodeId }).catch(() => undefined)
    return saved
  },
}
