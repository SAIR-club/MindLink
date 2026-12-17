import { useContext, useState } from 'react'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import type { Answer, Citation, Evidence, FoundPassage, Turn } from './api.js'
import { ForkIcon } from './BranchIcon.js'
import { useMath } from './math.js'
import { texDelimiters } from './texDelimiters.js'
import { Links, messageOf } from './turnLinks.js'
import { InlineMarkdown, plainText } from './Markdown.js'
import { placeOf, sectionName } from './passagePlace.js'

/** What the agent said, shared by a conversation and a plan. */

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
              <InlineMarkdown text={item.label} />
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
              <InlineMarkdown text={item.label} />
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

/** Renders the answer with a full Markdown parser: GFM tables, task lists, code, links, footnotes and math. */
export function Markdown({
  text,
  answer,
  onCite,
}: {
  text: string
  answer?: Answer | undefined
  onCite?: (citation: Citation, evidence?: Evidence) => void
}) {
  const byNumber = new Map((answer?.citations ?? []).map((citation) => [citation.n, citation]))
  const math = useMath(text)
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={math.rehypePlugins}
        urlTransform={(url) =>
          url.startsWith('cite:') || url.startsWith('infer:') ? url : defaultUrlTransform(url)
        }
        components={{
          ...math.pending,
          a: ({ href, children }) => {
            if (href?.startsWith('cite:') === true) {
              const [number, start, end] = href.slice(5).split(':')
              const n = Number(number)
              const citation = byNumber.get(n)
              const evidence =
                start !== undefined && end !== undefined && start !== '' && end !== ''
                  ? { n, start: Number(start), end: Number(end) }
                  : undefined
              return citation === undefined ? null : (
                <button
                  type="button"
                  className="cite"
                  aria-label={`查看引用 ${n}：${citation.title}`}
                  onClick={() => onCite?.(citation, evidence)}
                >
                  [{n}]
                </button>
              )
            }
            if (href?.startsWith('infer:') === true) {
              return <span className="inferred">{children}</span>
            }
            return (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            )
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
}

/** Markdown for a verified answer: citations become links the renderer turns into evidence buttons. */
function escapeLinkText(text: string): string {
  return text.replaceAll('[', '\\[').replaceAll(']', '\\]')
}

function answerMarkdown(answer: Answer): string {
  let markdown = ''
  answer.segments.forEach((segment, index) => {
    // Before link escaping, which writes [ as \[ and would read as a display formula.
    let text = texDelimiters(segment.text)
    if (segment.basis === 'material') {
      const marks = segment.citations.map((n) => {
        const evidence = segment.evidence?.find((found) => found.n === n)
        const at = evidence === undefined ? '' : `:${evidence.start}:${evidence.end}`
        return `[[${n}]](cite:${n}${at})`
      })
      text = `${text}${marks.join('')}`
    }
    if (segment.basis === 'inference') {
      text = `[${escapeLinkText(text)}](infer:)`
    }
    if (segment.block === 'item') text = `- ${text}`
    if (index === 0) markdown = text
    else if (segment.block === 'paragraph') markdown += `\n\n${text}`
    else if (segment.block === 'item') markdown += `\n${text}`
    else markdown += ` ${text}`
  })
  return markdown
}

export function MarkdownPreview({ text }: { text: string }) {
  return <Markdown text={texDelimiters(text)} />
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
        <div id={`turn-${turn.id}`} className="answer" data-focused={links.focused === turn.id}>
          <MarkdownPreview text={turn.text} />
        </div>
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

/** One material is one range: “1..28” even when a few numbers were filtered out. */
function rangeLabel(numbers: readonly number[]): string {
  if (numbers.length === 0) return ''
  if (numbers.length === 1) return String(numbers[0])
  return `${Math.min(...numbers)}..${Math.max(...numbers)}`
}

/** “第 520 页” for a PDF, “第 318 行” for a text file. Never a mixed “页/行”. */
export function locationOf(citation: Citation): string {
  return citation.page === undefined ? `第 ${citation.line} 行` : `第 ${citation.page} 页`
}

const SHOWN_QUOTE = 240

/** A passage to read again: the material, the place in it, the start of the passage, and a way to open it. */
export function ReadAgain(props: {
  source: Citation
  /** The sentence that matters, as offsets into the quote; the link still opens the whole passage. */
  focus?: { readonly start: number; readonly end: number; readonly text: string }
  onCite?: (citation: Citation) => void
  /** Words before the material's name. */
  lead?: string
  /** With a focus, a button that shows the whole passage in place. */
  expandable?: boolean
}) {
  const { source, focus, onCite, lead = '回去看：', expandable = false } = props
  const [whole, setWhole] = useState(false)
  const before = focus !== undefined && source.quote.slice(0, focus.start).trim() !== ''
  const after = focus !== undefined && source.quote.slice(focus.end).trim() !== ''
  // Starting at the sentence that matters, not at the passage's heading.
  const quote =
    focus === undefined || whole
      ? source.quote.trim()
      : `${before ? '…' : ''}${focus.text}${after ? '…' : ''}`
  // The place of the sentence shown, which can be past the passage's first heading.
  const place = placeOf(source, focus === undefined || whole ? undefined : focus.start)
  return (
    <div className="quiz-source">
      <p className="hint">
        {lead}《{source.title}》{locationOf({ ...source, ...place })}
        {place.section === undefined ? '' : ` · ${place.section}`}
      </p>
      <blockquote className="pending-excerpt" data-whole={whole}>
        {whole || quote.length <= SHOWN_QUOTE ? quote : `${quote.slice(0, SHOWN_QUOTE)}…`}
      </blockquote>
      {expandable && (before || after) && (
        <button
          type="button"
          className="link"
          aria-expanded={whole}
          onClick={() => setWhole((shown) => !shown)}
        >
          {whole ? '收起' : '展开'}
        </button>
      )}
      {onCite !== undefined && (
        <button type="button" className="link" onClick={() => onCite(source)}>
          打开原文
        </button>
      )}
    </div>
  )
}

/** Passages shown at first for a question no model answered; the rest wait behind one button. */
const FIRST_PASSAGES = 3

/**
 * Passages found for a question no model answered: the material's own words, labelled as not an answer, nearest the
 * question first. Each shows the sentences that bear on the question, the whole passage a press away.
 */
export function Passages(props: {
  passages: readonly FoundPassage[]
  onCite: (citation: Citation) => void
}) {
  const [all, setAll] = useState(false)
  const shown = all ? props.passages : props.passages.slice(0, FIRST_PASSAGES)
  const rest = props.passages.length - shown.length
  return (
    <div className="no-model-found">
      <p className="hint">这些是你的材料里的原文，不是回答，最接近问题的在前。</p>
      <ul className="no-model-passages" aria-label="材料里相关的原文（不是回答）">
        {shown.map((source) => (
          <li key={`${source.materialId}-${source.start}`}>
            <ReadAgain
              source={source}
              {...(source.focus === undefined ? {} : { focus: source.focus })}
              onCite={props.onCite}
              lead=""
              expandable
            />
          </li>
        ))}
      </ul>
      {rest > 0 && (
        <button type="button" className="link" onClick={() => setAll(true)}>
          再看 {rest} 段
        </button>
      )}
    </div>
  )
}

/** One collapsed line per material; opening it shows each cited passage. */
function Sources({
  answer,
  onCite,
}: {
  answer: Answer
  onCite: (citation: Citation, evidence?: Evidence) => void
}) {
  if (answer.citations.length === 0) return null
  const groups = new Map<string, { title: string; citations: Citation[] }>()
  for (const citation of answer.citations) {
    const group = groups.get(citation.materialId) ?? { title: citation.title, citations: [] }
    group.citations.push(citation)
    groups.set(citation.materialId, group)
  }
  return (
    <ul className="sources" aria-label="这条回答引用的原文">
      {[...groups].map(([materialId, group]) => (
        <li key={materialId}>
          <details className="source-group">
            <summary>
              <ChevronGlyph />
              <span className="source-n">{rangeLabel(group.citations.map((item) => item.n))}</span>
              <span className="source-where">{plainText(group.title)}</span>
              <span className="source-count">{group.citations.length} 处</span>
            </summary>
            <ul className="source-items">
              {group.citations.map((citation) => (
                <li key={citation.n}>
                  <button
                    type="button"
                    className="source-row"
                    aria-label={`打开原文 ${citation.n}：${locationOf(citation)}${citation.section === undefined ? '' : `，${sectionName(citation.section)}`}`}
                    title={plainText(citation.quote).slice(0, 160)}
                    onClick={() => onCite(citation)}
                  >
                    <span className="source-n">{citation.n}</span>
                    <span className="source-location">{locationOf(citation)}</span>
                    <span className="source-quote">{plainText(citation.quote).slice(0, 28)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </details>
        </li>
      ))}
    </ul>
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
      <Markdown text={answerMarkdown(answer)} answer={answer} onCite={onCite} />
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

function ChevronGlyph() {
  return (
    <svg
      className="source-caret"
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="m6 3.5 4.5 4.5L6 12.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
