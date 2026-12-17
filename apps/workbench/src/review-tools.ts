import type { SceneView } from '@episteme/application'
import type { SceneTool } from '@episteme/service'
import type { Citation } from './answer.js'
import { placeAt } from './chunk.js'
import { ATTEMPT_PREFIX } from './learning.js'
import type { Material, MaterialAccess, MaterialStore } from './materials.js'
import type { Attempt, Question } from './practice.js'
import {
  outcomeOf,
  quizOrder,
  attemptsIn,
  disputedIn,
  latestJudged,
  standingsIn,
  type QuizAttempt,
} from './quiz.js'
import { refuse, SPACE_PREFIX, spaceOf, text, type Space } from './requests.js'
import { foundPassages, passagesFor } from './routes.js'
import { heldNodes, stillHeld } from './understanding.js'

/**
 * Reads that let an agent help the person review in a space, over MCP: the passages a question finds, the items whose
 * latest quiz answer went wrong, and a bounded stretch of a material. Each reads what the REST route of the same
 * feature reads, through the same functions, for the caller's own space only. None writes anything, none answers a
 * question, and none confirms anything: what an agent proposes still waits for the person.
 */

const MAX_QUESTION = 4000
/** The most characters one `read_material` call returns. */
export const MAX_READ = 4000
const MAX_SHAKY = 20

const SPACE = {
  type: 'string',
  description: 'One of the person’s spaces, by id, from learn_context.',
} as const

/** The material store, or a refusal when no route has opened it yet. */
async function storeFor(materials: MaterialAccess): Promise<MaterialStore> {
  const opened = materials.opened()
  if (opened === undefined) {
    refuse(
      'materials_not_ready',
      'MindLink has not opened its materials yet. Ask the person to open the workbench page, then try again.',
    )
  }
  return opened
}

function spaceArg(view: SceneView, args: Readonly<Record<string, unknown>>): Space {
  return spaceOf(view, text(args, 'space', 200))
}

/**
 * The caller's space and the caller's own id, for reading their materials. The id is the owner the session wrote on
 * the space's record, never one read from the materials: anyone can keep a record of their own under any key, so a
 * copy of another person's space record must find only the caller's own materials there, which are none.
 */
function ownSpaceArg(
  view: SceneView,
  args: Readonly<Record<string, unknown>>,
): { readonly space: Space; readonly owner: string } {
  const space = spaceArg(view, args)
  const record = view.records.get(`${SPACE_PREFIX}${space.id}`)
  if (record === undefined) refuse('unknown_space', '这个空间不存在。')
  return { space, owner: record.owner }
}

function offset(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    refuse('invalid_request', `"${name}" must be a whole number of characters, 0 or more`)
  }
  return value
}

const where = (citation: Pick<Citation, 'page' | 'line'>): string =>
  citation.page === undefined ? `line ${citation.line}` : `page ${citation.page}`

/** A passage as an agent gets it: where it is and its words, never anything a model wrote. */
function passageOf(citation: Citation) {
  return {
    materialId: citation.materialId,
    title: citation.title,
    materialVersion: citation.materialVersion,
    start: citation.start,
    end: citation.end,
    line: citation.line,
    ...(citation.page === undefined ? {} : { page: citation.page }),
    ...(citation.section === undefined ? {} : { section: citation.section }),
    quote: citation.quote,
  }
}

/** The person's questions still waiting for an answer: quiz questions in this space, and practice questions. */
function openQuestions(
  view: SceneView,
  attempts: readonly QuizAttempt[],
): readonly { readonly node?: string; readonly question: Question }[] {
  const practice = view.records
    .list(ATTEMPT_PREFIX)
    .map((record) => record.value as Attempt)
    .filter((attempt) => attempt.answeredAt === undefined)
    .map((attempt) => ({ question: attempt.question }))
  const quiz = attempts
    .filter((attempt) => attempt.answeredAt === undefined)
    .map((attempt) => ({ node: attempt.node, question: attempt.question }))
  return [...quiz, ...practice]
}

const overlaps = (left: Citation, right: Citation): boolean =>
  left.materialId === right.materialId && left.start < right.end && right.start < left.end

/**
 * The source of a shaky item as an agent may see it while the person has a question open on it, or on words of the
 * same passage: an agent that relays the passage would give the answer away. A blank's words are masked where the
 * passage writes them; any other open question hides the passage, because its answer is somewhere in it.
 */
function sourceShown(
  citation: Citation,
  node: string,
  open: readonly { readonly node?: string; readonly question: Question }[],
):
  | { readonly source: ReturnType<typeof passageOf>; readonly source_masked?: 'quiz_open' }
  | { readonly source_hidden: 'quiz_open' } {
  const pending = open.filter(
    (each) => each.node === node || overlaps(each.question.citation, citation),
  )
  if (pending.length === 0) return { source: passageOf(citation) }
  const blanks = pending.map(({ question }) =>
    question.kind === 'cloze' && typeof question.answer === 'string' && question.answer !== ''
      ? question.answer
      : undefined,
  )
  if (blanks.some((blank) => blank === undefined)) return { source_hidden: 'quiz_open' }
  let quote = citation.quote
  for (const blank of blanks) quote = maskedAnswer(quote, blank ?? '')
  // Written some way the mask does not read (markup inside it, a break inside a Latin word): left out, not given away.
  if (blanks.some((blank) => flat(quote).includes(flat(blank ?? '')))) {
    return { source_hidden: 'quiz_open' }
  }
  return { source: { ...passageOf(citation), quote }, source_masked: 'quiz_open' }
}

/** Where a hard-wrapped paragraph breaks a line, quote marks and indent included: it reads as no break at all. */
const LINE_BREAK = '(?:[ \\t]*\\r?\\n[ \\t>]*)'
const CJK = /[\u3400-\u9fff]/u
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
const flat = (text: string): string => text.replace(/[\s>]+/gu, '').toLowerCase()

/**
 * A passage with a blank's words masked wherever it writes them, read as a hard-wrapped paragraph reads: a round
 * cuts its blank from the sentence joined across its line breaks, so a break can fall inside the words.
 */
function maskedAnswer(quote: string, answer: string): string {
  if (answer.trim() === '') return quote
  if (CJK.test(answer)) {
    const pattern = [...answer.replace(/\s+/gu, '')].map(escaped).join(`${LINE_BREAK}?`)
    return quote.replace(new RegExp(pattern, 'gu'), '____')
  }
  const words = answer.trim().split(/\s+/u).map(escaped).join(`(?:${LINE_BREAK}|[ \\t]+)`)
  return quote.replace(new RegExp(`(?<![A-Za-z0-9])${words}(?![A-Za-z0-9])`, 'giu'), '____')
}

/** The person's material in this space, or a refusal that says nothing of anyone else's. */
function materialIn(store: MaterialStore, owner: string, space: Space, id: string): Material {
  const material = store.get(owner, id)
  if (material?.space !== space.id)
    refuse('unknown_material', 'There is no such material in this space.')
  return material
}

export function reviewTools(materials: MaterialAccess): readonly SceneTool[] {
  return [
    {
      name: 'search_passages',
      title: 'Find passages in the person’s materials',
      description:
        'Finds the passages of the person’s own materials in one space that bear on a question, best first, the same way MindLink looks before it answers: each with its material, page or line, and exact words. These are sources to read with the person, never an answer: the materials are the only source, so do not present a passage, or your summary of it, as what the answer is. Nothing is written and no model is asked. An empty list means the materials do not cover it; say so rather than answering from elsewhere.',
      readOnly: true,
      inputSchema: {
        type: 'object',
        properties: {
          space: SPACE,
          question: { type: 'string', maxLength: MAX_QUESTION },
        },
        required: ['space', 'question'],
        additionalProperties: false,
      },
      handle: async (args, { view }) => {
        const { space, owner } = ownSpaceArg(view, args)
        const question = text(args, 'question', MAX_QUESTION).trim()
        const store = await storeFor(materials)
        const passages = foundPassages(passagesFor(store, owner, space.id, question))
        const shown = passages.map(passageOf)
        return {
          text:
            shown.length === 0
              ? 'No passage of the materials in this space bears on this question.'
              : [
                  `${shown.length} passage(s) from the person’s materials. Sources to read, not an answer.`,
                  ...passages.map(
                    (passage) =>
                      `[${passage.n}] ${passage.title}, ${where(passage)} (${passage.materialId} ${passage.start}-${passage.end}):\n${passage.quote}`,
                  ),
                ].join('\n\n'),
          structured: { space: space.id, passages: shown },
        }
      },
    },
    {
      name: 'review_standing',
      title: 'Read what went wrong in practice',
      description:
        'The person’s confirmed items in one space whose latest judged quiz answer was wrong or partly right, the longest unpractised first, each with that answer, the question it answered and the passage the question came from (while the person has a quiz question open on that item or passage, the words of a blank are masked in it (source_masked) or the passage is left out (source_hidden): do not go looking for it, so as not to give the answer away); and how many items are shaky, untested and steady. Use it to go back to the source with the person. It schedules nothing: do not nag about it, and do not decide for the person that they do or do not understand something. Quiz answers and their judgement stay the person’s, through the workbench page.',
      readOnly: true,
      inputSchema: {
        type: 'object',
        properties: { space: SPACE },
        required: ['space'],
        additionalProperties: false,
      },
      handle: (args, { view }) => {
        const space = spaceArg(view, args)
        const nodes = stillHeld(heldNodes(view, space.id))
        const standings = standingsIn(view, space.id, nodes)
        const attempts = attemptsIn(view, space.id)
        const disputed = disputedIn(view)
        const open = openQuestions(view, attempts)
        const counts = { shaky: 0, untested: 0, steady: 0 }
        for (const standing of standings.values()) counts[standing.status] += 1
        const shaky = quizOrder(nodes, standings)
          .filter((node) => standings.get(node.nodeId)?.status === 'shaky')
          .slice(0, MAX_SHAKY)
          .flatMap((node) => {
            const latest = latestJudged(node.nodeId, attempts, disputed)
            const outcome = latest === undefined ? undefined : outcomeOf(latest)
            if (latest === undefined || outcome === undefined) return []
            const { kind, prompt, options, citation } = latest.question
            return [
              {
                nodeId: node.nodeId,
                label: node.label,
                answered: standings.get(node.nodeId)?.answered ?? 0,
                latest: {
                  question: { kind, prompt, ...(options === undefined ? {} : { options }) },
                  response: latest.response ?? '',
                  outcome,
                  ...(latest.answeredAt === undefined ? {} : { answeredAt: latest.answeredAt }),
                },
                ...sourceShown(citation, node.nodeId, open),
              },
            ]
          })
        return {
          text:
            shaky.length === 0
              ? `Nothing is shaky here (${counts.untested} untested, ${counts.steady} steady).`
              : [
                  `${counts.shaky} shaky, ${counts.untested} untested, ${counts.steady} steady.`,
                  ...shaky.map(
                    (item) =>
                      `- ${item.label} (${item.nodeId}): answered "${item.latest.response}" to "${item.latest.question.prompt}" (${item.latest.outcome}); ${'source' in item ? `source ${item.source.title}, ${where(item.source)}${item.source_masked === undefined ? '' : ', with the open quiz blank masked'}` : 'source hidden while a quiz question on it is open'}`,
                  ),
                ].join('\n'),
          structured: { space: space.id, counts, shaky },
        }
      },
    },
    {
      name: 'read_material',
      title: 'Read part of a material',
      description: `Reads a stretch of one of the person’s materials in one space: from character \`start\` to \`end\`, or one \`page\` of a paged file, at most ${MAX_READ} characters a call; \`next\` says where to go on. Use it to read around a passage with the person. The material is the source; quote it as it is and say where it is.`,
      readOnly: true,
      inputSchema: {
        type: 'object',
        properties: {
          space: SPACE,
          material: { type: 'string', description: 'The material id, from search_passages.' },
          start: { type: 'integer', minimum: 0 },
          end: { type: 'integer', minimum: 0 },
          page: { type: 'integer', minimum: 1 },
        },
        required: ['space', 'material'],
        additionalProperties: false,
      },
      handle: async (args, { view }) => {
        const { space, owner } = ownSpaceArg(view, args)
        const store = await storeFor(materials)
        const material = materialIn(store, owner, space, text(args, 'material', 200))
        const length = material.text.length
        let from = offset(args['start'], 'start') ?? 0
        let to = offset(args['end'], 'end')
        if (args['page'] !== undefined) {
          if (args['start'] !== undefined || args['end'] !== undefined) {
            refuse('invalid_request', 'Give either "page" or "start" and "end", not both.')
          }
          const page = args['page']
          if (typeof page !== 'number' || !Number.isInteger(page) || page < 1) {
            refuse('invalid_request', '"page" must be a page number, 1 or more')
          }
          const span = material.pages?.find((candidate) => candidate.page === page)
          const last = Math.max(0, ...(material.pages ?? []).map((candidate) => candidate.page))
          // A page with no text, such as a figure or a blank page: kept with nothing in it, or not kept at all when
          // pages after it were. It is there, and empty, rather than a stretch that ends before it starts.
          if (
            (span === undefined && page < last) ||
            (span !== undefined && span.end <= span.start)
          ) {
            return {
              text: `${material.title}, page ${page} has no text.`,
              structured: {
                materialId: material.id,
                title: material.title,
                materialVersion: material.version,
                length,
                page,
                text: '',
                empty_page: true,
              },
            }
          }
          if (span === undefined) refuse('unknown_page', 'This material has no such page.')
          from = span.start
          to = span.end
        }
        if (from >= length && length > 0)
          refuse('invalid_request', `"start" is past the end (${length})`)
        if (to !== undefined && to <= from)
          refuse('invalid_request', '"end" must come after "start"')
        const end = Math.min(to ?? length, length, from + MAX_READ)
        const place = placeAt(material.text, material.pages, from)
        const wanted = Math.min(to ?? length, length)
        const next = end < wanted ? end : undefined
        return {
          text: [
            `${material.title}, ${where(place)}, characters ${from}-${end} of ${length}${next === undefined ? '' : `; more from ${next}`}:`,
            material.text.slice(from, end),
          ].join('\n'),
          structured: {
            materialId: material.id,
            title: material.title,
            materialVersion: material.version,
            length,
            start: from,
            end,
            ...place,
            text: material.text.slice(from, end),
            ...(next === undefined ? {} : { next }),
          },
        }
      },
    },
  ]
}
