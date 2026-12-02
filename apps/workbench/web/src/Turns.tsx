import { createContext, useContext, useState } from 'react'
import type { Answer, AnswerSegment, Citation, Evidence, HeldNode, Turn } from './api.js'
import { ForkIcon } from './BranchIcon.js'

/** What the agent said, shared by a conversation and a plan. */

export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : '出了点问题。请重试。'

/** What a turn needs to reach the understanding drawn from it, and to go the other way. */
interface TurnLinks {
  readonly nodes: readonly HeldNode[]
  /** The turn a node's page sent the person back to. */
  readonly focused: string | undefined
  readonly openNode: (node: string) => void
  /** Opens an item the person holds in another of their spaces. */
  readonly openElsewhere: (space: string, node: string) => void
  /** What to call whoever wrote something. */
  readonly nameOf: (actor: string) => string
  readonly refreshNames: () => Promise<void>
  readonly openPublication: (publication: string) => void
  /** Whether this service allows publishing at all. */
  readonly sharing: boolean
  readonly offer: (thread: string, turn: string) => Promise<string | undefined>
  /**
   * Opens a new line of the conversation on show from one of its turns. Absent where no branch can start: a plan,
   * an archived space, or while a question is still being answered.
   */
  readonly fork?: ((turn: string) => Promise<void>) | undefined
  /** Puts a learner's own words back into the composer for an edited resend. */
  readonly edit?: ((turn: string, text: string) => void) | undefined
}

export const Links = createContext<TurnLinks>({
  nodes: [],
  focused: undefined,
  openNode: () => undefined,
  openElsewhere: () => undefined,
  nameOf: () => '另一位用户',
  refreshNames: () => Promise.resolve(),
  openPublication: () => undefined,
  sharing: false,
  offer: () => Promise.resolve(undefined),
})

/** Set beside words that may not have come from the person directly. Their own turns need no note. */
function sourceNote(turn: Turn): string | undefined {
  if (turn.by === undefined || turn.writtenWith === 'person') return undefined
  return turn.writtenWith === 'agent' || turn.by.startsWith('actor_agent_')
    ? 'Agent 转述'
    : '来源未记录'
}

/**
 * Starts a new line of the conversation from this turn. The original keeps everything said after it; the branch
 * carries the conversation up to here and goes on from it.
 */
function ForkHere({ turn }: { turn: Turn }) {
  const links = useContext(Links)
  const [working, setWorking] = useState(false)
  const [note, setNote] = useState<string>()
  const { fork } = links
  // A turn still being sent has no id to branch from yet.
  if (fork === undefined || turn.id === 'asking') return null
  return (
    <>
      <button
        type="button"
        className="link turn-icon fork-here"
        // Every turn has one; the words it starts from tell them apart when read aloud.
        aria-label={`从这里分叉：${turn.text.slice(0, 24)}`}
        title="从这里分叉"
        aria-busy={working}
        disabled={working}
        onClick={() => {
          setWorking(true)
          setNote(undefined)
          fork(turn.id)
            .catch((error: unknown) => setNote(messageOf(error)))
            .finally(() => setWorking(false))
        }}
      >
        <ForkIcon size={14} />
      </button>
      {note !== undefined && <span className="hint"> {note}</span>}
    </>
  )
}

/** Goes back to this turn, keeping what came after it on record. */
function RewindHere({ onRewind }: { onRewind: () => void }) {
  return (
    <button
      type="button"
      className="link turn-icon"
      aria-label="回到这一轮"
      title="回到这一轮"
      onClick={onRewind}
    >
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M5.5 4 2 7.5 5.5 11M2.5 7.5H10a3.5 3.5 0 0 1 0 7"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  )
}

/** What the person said, which they can make their own, or see what it became. */
export function LearnerTurn({
  turn,
  thread,
  onRewind,
}: {
  turn: Turn
  thread: string | undefined
  onRewind?: () => void
}) {
  const links = useContext(Links)
  const [note, setNote] = useState<string>()
  const [working, setWorking] = useState(false)
  const made = links.nodes.find((node) => node.origin?.turn === turn.id)
  // A turn still being sent has no id to go back to yet.
  const canOffer = thread !== undefined && turn.id !== 'asking'
  const source = sourceNote(turn)
  return (
    <div id={`turn-${turn.id}`} className="learner-turn" data-focused={links.focused === turn.id}>
      <p className="question" data-held={made !== undefined}>
        {turn.text}
      </p>
      {source !== undefined && <p className="hint turn-source">{source}</p>}
      <p className="turn-actions">
        {made !== undefined ? (
          <button
            type="button"
            className="link turn-icon"
            aria-label="已记成理解，去看看"
            title="已记成理解，去看看"
            onClick={() => links.openNode(made.nodeId)}
          >
            <OwnWordsGlyph held />
          </button>
        ) : (
          canOffer && (
            <button
              type="button"
              className="link turn-icon own-words"
              aria-label={working ? '正在记下…' : '这是我的理解'}
              title={working ? '正在记下…' : '这是我的理解'}
              disabled={working}
              onClick={() => {
                setWorking(true)
                setNote(undefined)
                links
                  .offer(thread, turn.id)
                  .then(setNote)
                  .catch((error: unknown) => setNote(messageOf(error)))
                  .finally(() => setWorking(false))
              }}
            >
              <OwnWordsGlyph />
            </button>
          )
        )}
        <ForkHere turn={turn} />
        {canOffer && links.edit !== undefined && (
          <button
            type="button"
            className="link turn-icon"
            aria-label={`编辑并重发：${turn.text.slice(0, 24)}`}
            title="编辑并重发"
            onClick={() => links.edit?.(turn.id, turn.text)}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="m10.2 3.1 2.7 2.7M3.3 12.7l.7-3 6.1-6.1a1.2 1.2 0 0 1 1.7 0l.6.6a1.2 1.2 0 0 1 0 1.7l-6.1 6.1-3 .7Z"
                stroke="currentColor"
                strokeWidth="1.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        )}
        {onRewind !== undefined && <RewindHere onRewind={onRewind} />}
      </p>
      {note !== undefined && made === undefined && <p className="hint">{note}</p>}
    </div>
  )
}

/** What the person holds on this in their other spaces. Pointed to only: the answer did not read it. */
function Elsewhere({ answer }: { answer: Answer }) {
  const links = useContext(Links)
  if (answer.elsewhere === undefined) return null
  return (
    <aside className="recalled elsewhere">
      <p className="hint">你在别的空间也确认过相关的理解（这次回答没有用到）：</p>
      <ul>
        {answer.elsewhere.map((item) => (
          <li key={`${item.space}-${item.nodeId}`}>
            <button
              type="button"
              className="link"
              onClick={() => links.openElsewhere(item.space, item.nodeId)}
            >
              {item.label}
            </button>
            <span className="hint">（在“{item.spaceName}”）</span>
          </li>
        ))}
      </ul>
    </aside>
  )
}

/** What the person had confirmed on this, set apart from the answer, because it is not evidence. */
function Recalled({ answer }: { answer: Answer }) {
  const links = useContext(Links)
  if (answer.recalled === undefined) return null
  return (
    <aside className="recalled" aria-label="你之前确认过的理解">
      <p className="recalled-head">
        你之前确认过 <span>不是材料，只是提醒</span>
      </p>
      <ul>
        {answer.recalled.map((item) => (
          <li key={item.nodeId}>
            <button type="button" className="link" onClick={() => links.openNode(item.nodeId)}>
              {item.label}
            </button>
            {item.conflict && <span className="hint">（你还有未解决的矛盾）</span>}
            {item.from !== undefined && (
              <span className="hint">
                （你引用的成果，作者：
                <button
                  type="button"
                  className="link"
                  onClick={() => links.openPublication(item.from?.publication ?? '')}
                >
                  {links.nameOf(item.from.author)}
                </button>
                ）
              </span>
            )}
          </li>
        ))}
      </ul>
    </aside>
  )
}

/** Plain text while the answer streams. Markdown is rendered the same limited way as a finished answer. */
export function MarkdownPreview({ text }: { text: string }) {
  const lines = text.split(/\r?\n/)
  const blocks: { list: boolean; lines: string[] }[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    const list = /^[-*•]\s+/.test(trimmed)
    const body = list ? trimmed.replace(/^[-*•]\s+/, '') : trimmed
    if (body === '') continue
    const last = blocks.at(-1)
    if (last === undefined || last.list !== list || !list) blocks.push({ list, lines: [body] })
    else last.lines.push(body)
  }
  return (
    <>
      {blocks.map((block, index) =>
        block.list ? (
          <ul className="answer-list" key={index}>
            {block.lines.map((line, lineIndex) => (
              <li key={lineIndex}>
                <InlineText text={line} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="answer" key={index}>
            <InlineText text={block.lines[0] ?? ''} />
          </p>
        ),
      )}
    </>
  )
}

export function AgentTurn(props: {
  turn: Turn
  onCite: (citation: Citation, evidence?: Evidence) => void
  onCandidates: (reply: string) => Promise<string | undefined>
  onRewind?: () => void
}) {
  const { turn } = props
  const links = useContext(Links)
  const [state, setState] = useState<'idle' | 'working' | 'done'>('idle')
  const [note, setNote] = useState<string>()
  if (turn.answer === undefined) {
    return (
      <>
        <p id={`turn-${turn.id}`} className="answer" data-focused={links.focused === turn.id}>
          {turn.text}
        </p>
        {(links.fork !== undefined || props.onRewind !== undefined) && (
          <p className="turn-actions">
            <ForkHere turn={turn} />
            {props.onRewind !== undefined && <RewindHere onRewind={props.onRewind} />}
          </p>
        )}
      </>
    )
  }
  const usable = turn.answer.segments.some(
    (segment) => segment.basis === 'material' && segment.weak !== true,
  )
  return (
    <article
      id={`turn-${turn.id}`}
      className="answer-block"
      data-focused={links.focused === turn.id}
    >
      <Recalled answer={turn.answer} />
      <Elsewhere answer={turn.answer} />
      <AnswerBody answer={turn.answer} onCite={props.onCite} />
      {note !== undefined && <p className="hint">{note}</p>}
      <p className="turn-actions">
        {usable && (
          <button
            type="button"
            className="link turn-icon"
            aria-label={
              state === 'working' ? '正在提炼…' : state === 'done' ? '已提炼' : '提炼成待确认的理解'
            }
            title={
              state === 'working' ? '正在提炼…' : state === 'done' ? '已提炼' : '提炼成待确认的理解'
            }
            disabled={state !== 'idle'}
            onClick={() => {
              setState('working')
              props
                .onCandidates(turn.id)
                .then((message) => {
                  setNote(message)
                  setState('done')
                })
                .catch((error: unknown) => {
                  setNote(messageOf(error))
                  setState('idle')
                })
            }}
          >
            <DistillGlyph done={state === 'done'} />
          </button>
        )}
        <ForkHere turn={turn} />
        {props.onRewind !== undefined && <RewindHere onRewind={props.onRewind} />}
      </p>
    </article>
  )
}

/**
 * Where the answer stands in the material: each passage it cites, by the section it sits in. Opening one shows the
 * passage beside the answer, the same as the number in the text.
 */
function Sources({
  answer,
  onCite,
}: {
  answer: Answer
  onCite: (citation: Citation, evidence?: Evidence) => void
}) {
  if (answer.citations.length === 0) return null
  return (
    <ul className="sources" aria-label="这条回答引用的原文">
      {answer.citations.map((citation) => (
        <li key={citation.n}>
          <button
            type="button"
            className="source-chip plain"
            aria-label={`打开原文 ${citation.n}：${citation.section ?? citation.title}`}
            title={citation.quote.slice(0, 160)}
            onClick={() => onCite(citation)}
          >
            <span className="source-n">{citation.n}</span>
            <span className="source-where">
              {citation.section ?? citation.title}
              {citation.section !== undefined && (
                <span className="source-title">{citation.title}</span>
              )}
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}

function InlineText({ text }: { text: string }) {
  return (
    <>
      {text
        .split('**')
        .map((part, index) => (index % 2 === 1 ? <strong key={index}>{part}</strong> : part))}
    </>
  )
}

function Segment({
  segment,
  index,
  byNumber,
  onCite,
}: {
  segment: AnswerSegment
  index: number
  byNumber: ReadonlyMap<number, Citation>
  onCite: (citation: Citation, evidence?: Evidence) => void
}) {
  const kind =
    segment.basis === 'question'
      ? 'asked'
      : segment.basis === 'inference'
        ? 'inferred'
        : segment.weak === true
          ? 'weak'
          : 'sourced'
  return (
    // Segments never move: an answer is stored once and only read after that.
    // biome-ignore lint: index is the identity here
    <span key={index} className={kind}>
      {kind === 'inferred' && <span className="visually-hidden">（模型推断）</span>}
      {kind === 'weak' && <span className="visually-hidden">（引用待核对）</span>}
      <InlineText text={segment.text} />
      {segment.citations.map((n) => {
        const citation = byNumber.get(n)
        return citation === undefined ? null : (
          <button
            type="button"
            key={n}
            className="cite"
            aria-label={`查看引用 ${n}：${citation.title}`}
            onClick={() =>
              onCite(
                citation,
                segment.evidence?.find((found) => found.n === n),
              )
            }
          >
            {n}
          </button>
        )
      })}
    </span>
  )
}

/** Paragraphs and list items come from the model's block markers; the rest of the answer is plain inline text. */
function AnswerBlocks({
  answer,
  onCite,
}: {
  answer: Answer
  onCite: (citation: Citation, evidence?: Evidence) => void
}) {
  const byNumber = new Map(answer.citations.map((citation) => [citation.n, citation]))
  const groups: { list: boolean; segments: AnswerSegment[] }[] = []
  for (const segment of answer.segments) {
    const list = segment.block === 'item'
    const last = groups.at(-1)
    if (last === undefined || segment.block !== undefined || last.list !== list) {
      groups.push({ list, segments: [segment] })
    } else {
      last.segments.push(segment)
    }
  }
  return (
    <>
      {groups.map((group, groupIndex) =>
        group.list ? (
          <ul className="answer-list" key={groupIndex}>
            {group.segments.map((segment, index) => (
              <li key={index}>
                <Segment segment={segment} index={index} byNumber={byNumber} onCite={onCite} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="answer" key={groupIndex}>
            {group.segments.map((segment, index) => (
              <Segment segment={segment} index={index} byNumber={byNumber} onCite={onCite} />
            ))}
          </p>
        ),
      )}
    </>
  )
}

function AnswerBody({
  answer,
  onCite,
}: {
  answer: Answer
  onCite: (citation: Citation, evidence?: Evidence) => void
}) {
  if (answer.status === 'insufficient_evidence') {
    return (
      <p className="no-evidence">材料里没有足够的依据讲这一点。可以换个问法，或者上传相关材料。</p>
    )
  }
  return (
    <>
      {answer.status === 'inference_only' && (
        <p className="hint">
          <span
            className="legend-icon"
            role="img"
            aria-label="这条回答没有一句能在材料里找到依据，下面全是模型的推断"
            title="这条回答没有一句能在材料里找到依据，下面全是模型的推断"
          >
            <WarningGlyph />
          </span>
        </p>
      )}
      <AnswerBlocks answer={answer} onCite={onCite} />
      {answer.invalidCitations.length > 0 && (
        <p className="hint">
          <span
            className="legend-icon"
            role="img"
            aria-label={`模型引用了不存在的片段（${answer.invalidCitations.join('、')}），相应的句子已按推断处理`}
            title={`模型引用了不存在的片段（${answer.invalidCitations.join('、')}），相应的句子已按推断处理`}
          >
            <WarningGlyph />
          </span>
        </p>
      )}
      <Sources answer={answer} onCite={onCite} />
      <p className="legend">
        {answer.segments.some((segment) => segment.basis === 'inference') && (
          <span
            className="legend-icon"
            role="img"
            aria-label="波浪线表示模型的推断，材料里没有"
            title="波浪线表示模型的推断，材料里没有"
          >
            <WavyGlyph />
          </span>
        )}
        {answer.segments.some((segment) => segment.weak === true) && (
          <span
            className="legend-icon"
            role="img"
            aria-label="虚线表示引用可能不对，请核对原文"
            title="虚线表示引用可能不对，请核对原文"
          >
            <DashedGlyph />
          </span>
        )}
      </p>
    </>
  )
}

function OwnWordsGlyph({ held = false }: { held?: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 2.2c2.4 0 4.1 1.7 4.1 4.1 0 2.1-1.3 3.4-2.1 4.4-.5.6-.7 1.1-.8 1.7H6.8c-.1-.6-.3-1.1-.8-1.7C5.2 9.7 3.9 8.4 3.9 6.3 3.9 3.9 5.6 2.2 8 2.2Z"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
      <path
        d={held ? 'm6.3 6.4 1.2 1.2 2.3-2.4' : 'M8 12.9v1.1M6.2 14h3.6'}
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function DistillGlyph({ done = false }: { done?: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3 3.4h10L9.6 8.1v3.2L6.4 13V8.1L3 3.4Z"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
      {done && (
        <path
          d="m6.2 8.2 1.2 1.2 2.4-2.5"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
      )}
    </svg>
  )
}

function WavyGlyph() {
  return (
    <svg width="22" height="10" viewBox="0 0 22 10" fill="none" aria-hidden="true">
      <path
        d="M1 7c2-3 4-3 6 0s4 3 6 0 4-3 6 0"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  )
}

function DashedGlyph() {
  return (
    <svg width="22" height="10" viewBox="0 0 22 10" fill="none" aria-hidden="true">
      <path d="M1 7h5M9 7h5M17 7h4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}

function WarningGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 2.6 14 13H2L8 2.6Z"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
      <path
        d="M8 6.4v3.1M8 11.4v.2"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  )
}
