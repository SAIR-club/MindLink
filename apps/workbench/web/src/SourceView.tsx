import {
  Fragment,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react'
import ReactMarkdown, { type Components, type Options } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import { api, ApiError, type Citation, type Evidence, type MaterialText } from './api.js'
import { materialsRevision as materialsSeen } from './materialsChange.js'
import { sectionName } from './passagePlace.js'
import {
  headingAt,
  linkOf,
  markQuote,
  noteLinks,
  obsidianSyntax,
  offsetOf,
  pageParts,
  quoteIn,
  readingPieces,
  linkMaterials,
  resolveLinks,
  sourceOffsets,
  type ResolvedLink,
  type Span,
} from './materialReading.js'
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

/** Brings the heading a note link named into view: its own element once rendered, else the piece holding it. */
function showHeading(root: HTMLElement | null, text: string, heading: string): void {
  const at = headingAt(text, heading)
  if (root === null || at === undefined) return
  const shown =
    root.querySelector(`:is(h1,h2,h3,h4,h5,h6)[data-at="${at}"]`) ??
    [...root.querySelectorAll<HTMLElement>('.reading-piece')].find(
      (piece) => Number(piece.dataset['at']) <= at && at < Number(piece.dataset['end']),
    )
  shown?.scrollIntoView?.({ block: 'start' })
}

/** The space's materials for its notes' links, kept for the session: opening a linked note again reads nothing. */
const forLinks = linkMaterials(
  (space) =>
    api.materials(space).then((reply) => reply.materials.filter((one) => one.space === space)),
  materialsSeen,
)

export function SourceView({
  request,
  space,
  materialsRevision = 0,
  onOpen,
  onKept,
}: {
  request: SourceRequest
  /** The space the material is in. Without it the passage can be read, not written about. */
  space?: string
  /** Changes when the page changed the materials (`materialsChanged`), so an open note reads its links again. */
  materialsRevision?: number
  /** Opens another material of the space in this column, as a citation does; without it a wikilink reads as words. */
  onOpen?: (materialId: string) => void
  /** After the person kept words of their own about a passage. */
  onKept?: () => void
}) {
  const [material, setMaterial] = useState<MaterialText>()
  const [missing, setMissing] = useState(false)
  const [picked, setPicked] = useState<Span>()
  const [writing, setWriting] = useState(false)
  const [note, setNote] = useState<string>()
  const body = useRef<HTMLDivElement>(null)
  /** The heading a followed link named, shown once its material has opened. */
  const headingFor = useRef<{ materialId: string; heading: string } | undefined>(undefined)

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

  // What the person selects in the text, kept as offsets into it, until they start writing about it.
  useEffect(() => {
    if (writing || material === undefined || space === undefined) return undefined
    const read = (): void => {
      const selection = document.getSelection()
      const root = body.current
      const range =
        selection !== null && selection.rangeCount > 0 ? selection.getRangeAt(0) : undefined
      if (
        range === undefined ||
        range.collapsed ||
        root?.contains(range.commonAncestorContainer) !== true
      ) {
        setPicked(undefined)
        return
      }
      const start = offsetOf(material.text, range.startContainer, range.startOffset, 'start')
      const end = offsetOf(material.text, range.endContainer, range.endOffset, 'end')
      const found =
        start !== undefined &&
        end !== undefined &&
        end > start &&
        material.text.slice(start, end).trim() !== ''
      setPicked(found ? { start, end } : undefined)
      if (found) setNote(undefined)
    }
    document.addEventListener('selectionchange', read)
    return () => document.removeEventListener('selectionchange', read)
  }, [writing, material, space])

  useEffect(() => {
    setPicked(undefined)
    setWriting(false)
    setNote(undefined)
  }, [request])

  useEffect(() => {
    const target =
      body.current?.querySelector('mark') ?? body.current?.querySelector('.cited') ?? undefined
    // A quote inside a folded callout opens it.
    for (let at = target?.parentElement; at; at = at.parentElement) {
      if (at instanceof HTMLDetailsElement) at.open = true
    }
    target?.scrollIntoView?.({ block: 'center' })
    const wanted = headingFor.current
    if (material !== undefined && wanted?.materialId === material.id) {
      headingFor.current = undefined
      showHeading(body.current, material.text, wanted.heading)
    }
  }, [material])

  // The space's materials, which a note's wikilinks can open: read once, and again after the materials changed.
  const following = onOpen !== undefined && space !== undefined
  // A read that lands shows on the next render, from the held list.
  const [, setLanded] = useState(0)
  const materials = following && space !== undefined ? forLinks.peek(space) : undefined
  useEffect(() => {
    if (!following || space === undefined || material?.links === undefined) return undefined
    if (forLinks.peek(space) !== undefined) return undefined
    let current = true
    forLinks
      .read(space)
      .then(() => {
        if (current) setLanded((count) => count + 1)
      })
      .catch(() => undefined)
    return () => {
      current = false
    }
  }, [following, space, material, materialsRevision])
  const links = useMemo(
    () =>
      material?.links === undefined || materials === undefined
        ? undefined
        : resolveLinks(material.links, materials, material.id),
    [material, materials],
  )

  const { citation } = request
  const marked = writing && picked !== undefined ? picked : (request.evidence ?? citation)
  const where =
    citation === undefined
      ? undefined
      : [
          citation.page === undefined ? `第 ${citation.line} 行` : `第 ${citation.page} 页`,
          citation.section === undefined ? undefined : sectionName(citation.section),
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
  const stale = !writing && citation !== undefined && material.version !== citation.materialVersion
  return (
    <>
      {header}
      {space !== undefined &&
        (writing && picked !== undefined ? (
          <OwnWords
            space={space}
            material={material}
            passage={picked}
            onDone={(kept) => {
              setWriting(false)
              setPicked(undefined)
              if (kept) {
                setNote('已记下。它在“我的理解”里，练习时会从这段原文出题。')
                onKept?.()
              }
            }}
          />
        ) : picked !== undefined ? (
          <p className="pick-bar">
            <button
              type="button"
              className="link"
              // Pressing the button must not clear the selection it is about.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setWriting(true)}
            >
              就这段写下我的理解
            </button>
          </p>
        ) : (
          note !== undefined && (
            <p className="hint pick-bar" role="status">
              {note}
            </p>
          )
        ))}
      {stale && (
        <>
          <p className="hint">材料在回答之后更新过。回答引用的是旧版本里的这段话：</p>
          <blockquote className="kept-quote">{citation.quote}</blockquote>
        </>
      )}
      {/* A wikilink is a button the note renders; one listener here opens what it names. */}
      <div
        ref={body}
        onClick={(event) => {
          const link = linkOf(event.target instanceof Element ? event.target : null)
          if (link === undefined || onOpen === undefined) return
          if (link.materialId === material.id) {
            if (link.heading !== undefined) showHeading(body.current, material.text, link.heading)
            return
          }
          headingFor.current =
            link.heading === undefined
              ? undefined
              : { materialId: link.materialId, heading: link.heading }
          onOpen(link.materialId)
        }}
      >
        <MaterialBody material={material} marked={stale ? undefined : marked} links={links} />
      </div>
    </>
  )
}

function MaterialBody({
  material,
  marked,
  links,
}: {
  material: MaterialText
  marked: Span | undefined
  links: readonly ResolvedLink[] | undefined
}) {
  return material.kind === 'markdown' ? (
    <MarkdownMaterial text={material.text} marked={marked} links={links} />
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
          <span data-at={part.start} data-end={part.end}>
            {withMark(text, part, marked)}
          </span>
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
const NO_LINKS: readonly ResolvedLink[] = []

function MarkdownMaterial({
  text,
  marked,
  links,
}: {
  text: string
  marked: Span | undefined
  links: readonly ResolvedLink[] | undefined
}) {
  const pieces = useMemo(() => readingPieces(text), [text])
  const linksOf = useMemo(
    () =>
      pieces.map((piece) => {
        const inside = (links ?? []).filter(
          (link) => link.start < piece.end && piece.start < link.end,
        )
        return inside.length === 0 ? NO_LINKS : inside
      }),
    [pieces, links],
  )
  const near = (piece: Span): boolean =>
    text.length <= WHOLE ||
    (marked === undefined
      ? piece.start < 2 * NEAR
      : piece.end > marked.start - NEAR && piece.start < marked.end + NEAR)
  return (
    <div className="markdown reading">
      {pieces.map((piece, index) => {
        const quote = quoteIn(text, piece, marked)
        return (
          <Piece
            key={piece.start}
            at={piece.start}
            source={text.slice(piece.start, piece.end)}
            links={linksOf[index] ?? NO_LINKS}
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
  at,
  source,
  links,
  quoteStart,
  quoteEnd,
  eager,
}: {
  at: number
  source: string
  links: readonly ResolvedLink[]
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
    <div ref={box} className="reading-piece" data-at={at} data-end={at + source.length}>
      {shown || quote !== undefined ? (
        <PieceMarkdown at={at} source={source} links={links} quote={quote} />
      ) : (
        <div className="source-text">{source}</div>
      )}
    </div>
  )
})

type Plugins = NonNullable<Options['rehypePlugins']>
const REMARK: NonNullable<Options['remarkPlugins']> = [remarkGfm, remarkMath, obsidianSyntax]
const LINKS: Components = {
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ),
  // A picture beside the note (`附件/图.png`) never came in with it: its caption stands in for it.
  img: ({ src, alt }) =>
    typeof src === 'string' && /^(?:https?:|data:image\/)/iu.test(src) ? (
      <img src={src} alt={alt ?? ''} />
    ) : (
      <span className="picture-missing">
        ［图：{alt?.trim() || src?.toString().split('/').at(-1) || '未导入'}］
      </span>
    ),
}

function PieceMarkdown({
  at,
  source,
  links = NO_LINKS,
  quote,
}: {
  at: number
  source: string
  links?: readonly ResolvedLink[]
  quote: Span | undefined
}) {
  const math = useMath(source)
  const start = quote?.start
  const end = quote?.end
  const plugins = useMemo<Plugins>(
    () => [
      ...(links.length === 0 ? [] : [noteLinks(at, source, links)]),
      sourceOffsets(at),
      ...(start === undefined || end === undefined ? [] : [markQuote(source, { start, end })]),
      ...math.rehypePlugins,
    ],
    [at, source, links, start, end, math.rehypePlugins],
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

/** The longest stretch of the picked passage shown above the person's words; the whole of it is kept. */
const SHOWN_PASSAGE = 240

/**
 * The person's own words about the passage they picked. No model is involved: what they write is kept as theirs,
 * and the passage as what it rests on. Pressing the button is their confirmation, made through the one decision
 * route, as a revision they type is.
 */
function OwnWords(props: {
  space: string
  material: MaterialText
  passage: Span
  onDone: (kept: boolean) => void
}) {
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string>()
  const quote = props.material.text.slice(props.passage.start, props.passage.end).trim()
  const submit = (event: FormEvent): void => {
    event.preventDefault()
    setBusy(true)
    setNote(undefined)
    void (async () => {
      try {
        const { start, end } = props.passage
        const reply = await api.candidateFromPassage(
          props.space,
          { material: props.material.id, version: props.material.version, start, end },
          label.trim(),
        )
        if (reply.suggestions.length === 0) {
          setNote(reply.message ?? '这条没能记下，可以换个说法。')
          return
        }
        for (const suggestion of reply.suggestions) await api.accept(suggestion.id)
        props.onDone(true)
      } catch (error) {
        setNote(error instanceof ApiError ? error.message : '这条没能记下，可以再试一次。')
      } finally {
        setBusy(false)
      }
    })()
  }
  return (
    <form className="acting pick-bar" onSubmit={submit}>
      <blockquote className="kept-quote">
        {quote.length > SHOWN_PASSAGE ? `${quote.slice(0, SHOWN_PASSAGE)}…` : quote}
      </blockquote>
      <label>
        用你自己的话写下你怎么理解这段
        <textarea rows={3} value={label} onChange={(event) => setLabel(event.target.value)} />
      </label>
      {note !== undefined && (
        <p className="hint" role="status">
          {note}
        </p>
      )}
      <p className="decisions">
        <button type="submit" disabled={busy || label.trim() === ''}>
          记下这条理解
        </button>
        <button type="button" className="link" disabled={busy} onClick={() => props.onDone(false)}>
          取消
        </button>
      </p>
    </form>
  )
}
