import { Fragment, memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import ReactMarkdown, { type Components, type Options } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import { api, type Citation, type Evidence, type MaterialText } from './api.js'
import { markQuote, pageParts, quoteIn, readingPieces, type Span } from './materialReading.js'
import { useMath } from './math.js'
import './reading.css'

/** What the source panel shows: a material, and the passage a citation points at, if any. */
export interface SourceRequest {
  readonly materialId: string
  readonly title: string
  readonly citation?: Citation
  /** The closest sentence inside the cited passage, when the answer found one. */
  readonly evidence?: Evidence
}

/** A note up to this long renders whole at once; a longer one renders near the quote first. */
const WHOLE = 40_000
/** How far either side of the quote a long note renders at once. */
const NEAR = 8_000

export function SourceView({ request }: { request: SourceRequest }) {
  const [material, setMaterial] = useState<MaterialText>()
  const [missing, setMissing] = useState(false)
  const body = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setMaterial(undefined)
    setMissing(false)
    let current = true
    api
      .material(request.materialId)
      .then((reply) => {
        if (current) setMaterial(reply.material)
      })
      .catch(() => {
        if (current) setMissing(true)
      })
    return () => {
      current = false
    }
  }, [request])

  useEffect(() => {
    const target =
      body.current?.querySelector('mark') ?? body.current?.querySelector('.cited') ?? undefined
    target?.scrollIntoView?.({ block: 'center' })
  }, [material])

  const { citation } = request
  const marked = request.evidence ?? citation
  const where =
    citation === undefined
      ? undefined
      : [
          citation.page === undefined ? `第 ${citation.line} 行` : `第 ${citation.page} 页`,
          citation.section,
        ]
          .filter((part) => part !== undefined)
          .join('，')
  const header = (
    <header className="source-head">
      <h3>{request.title}</h3>
      {where !== undefined && <p className="hint">{where}</p>}
    </header>
  )
  if (missing) {
    return (
      <>
        {header}
        <p className="hint">这份材料已被删除。下面是回答时引用的片段。</p>
        {citation !== undefined && <blockquote className="kept-quote">{citation.quote}</blockquote>}
      </>
    )
  }
  if (material === undefined) {
    return (
      <>
        {header}
        <p className="working" role="status">
          正在打开原文…
        </p>
      </>
    )
  }
  // A newer version has different offsets, so the passage is shown as it was cited rather than marked at the
  // wrong place.
  const stale = citation !== undefined && material.version !== citation.materialVersion
  return (
    <>
      {header}
      {stale && (
        <>
          <p className="hint">材料在回答之后更新过。回答引用的是旧版本里的这段话：</p>
          <blockquote className="kept-quote">{citation.quote}</blockquote>
        </>
      )}
      <div ref={body}>
        <MaterialBody material={material} marked={stale ? undefined : marked} />
      </div>
    </>
  )
}

function MaterialBody({ material, marked }: { material: MaterialText; marked: Span | undefined }) {
  return material.kind === 'markdown' ? (
    <MarkdownMaterial text={material.text} marked={marked} />
  ) : (
    <PlainMaterial text={material.text} pages={material.pages} marked={marked} />
  )
}

/** Text as written, with a "第 N 页" line where each page of a PDF starts. */
function PlainMaterial({
  text,
  pages,
  marked,
}: {
  text: string
  pages: MaterialText['pages']
  marked: Span | undefined
}) {
  return (
    <div className="source-text">
      {pageParts(text.length, pages).map((part) => (
        <Fragment key={part.start}>
          {part.page !== undefined && <div className="page-mark">第 {part.page} 页</div>}
          {withMark(text, part, marked)}
        </Fragment>
      ))}
    </div>
  )
}

function withMark(text: string, part: Span, marked: Span | undefined): ReactNode {
  const quote = quoteIn(text, part, marked)
  const words = text.slice(part.start, part.end)
  if (quote === undefined) return words
  return (
    <>
      {words.slice(0, quote.start)}
      <mark>{words.slice(quote.start, quote.end)}</mark>
      {words.slice(quote.end)}
    </>
  )
}

/** A Markdown note, rendered in pieces; a piece far from the quote shows as written until it scrolls near. */
function MarkdownMaterial({ text, marked }: { text: string; marked: Span | undefined }) {
  const pieces = useMemo(() => readingPieces(text), [text])
  const near = (piece: Span): boolean =>
    text.length <= WHOLE ||
    (marked === undefined
      ? piece.start < 2 * NEAR
      : piece.end > marked.start - NEAR && piece.start < marked.end + NEAR)
  return (
    <div className="markdown reading">
      {pieces.map((piece) => {
        const quote = quoteIn(text, piece, marked)
        return (
          <Piece
            key={piece.start}
            source={text.slice(piece.start, piece.end)}
            quoteStart={quote?.start}
            quoteEnd={quote?.end}
            eager={near(piece)}
          />
        )
      })}
    </div>
  )
}

const Piece = memo(function Piece({
  source,
  quoteStart,
  quoteEnd,
  eager,
}: {
  source: string
  quoteStart: number | undefined
  quoteEnd: number | undefined
  eager: boolean
}) {
  const [shown, setShown] = useState(eager)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const node = box.current
    if (shown || node === null || typeof IntersectionObserver === 'undefined') return undefined
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setShown(true)
      },
      { root: node.closest('.side-body'), rootMargin: '1500px 0px' },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [shown])
  const quote =
    quoteStart === undefined || quoteEnd === undefined
      ? undefined
      : { start: quoteStart, end: quoteEnd }
  return (
    <div ref={box} className="reading-piece">
      {shown || quote !== undefined ? (
        <PieceMarkdown source={source} quote={quote} />
      ) : (
        <div className="source-text">{source}</div>
      )}
    </div>
  )
})

type Plugins = NonNullable<Options['rehypePlugins']>
const REMARK: NonNullable<Options['remarkPlugins']> = [remarkGfm, remarkMath]
const LINKS: Components = {
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ),
}

function PieceMarkdown({ source, quote }: { source: string; quote: Span | undefined }) {
  const math = useMath(source)
  const start = quote?.start
  const end = quote?.end
  const plugins = useMemo<Plugins>(
    () =>
      start === undefined || end === undefined
        ? math.rehypePlugins
        : [markQuote(source, { start, end }), ...math.rehypePlugins],
    [source, start, end, math.rehypePlugins],
  )
  const components = useMemo<Components>(
    () => (math.pending === undefined ? LINKS : { ...math.pending, ...LINKS }),
    [math.pending],
  )
  return (
    <ReactMarkdown remarkPlugins={REMARK} rehypePlugins={plugins} components={components}>
      {source}
    </ReactMarkdown>
  )
}
