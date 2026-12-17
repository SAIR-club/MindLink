/**
 * Material cut into passages that each say where they came from.
 *
 * The approach is the recursive separators of LangChain's text splitter, rewritten because a citation needs character
 * offsets, which that splitter does not give. Chunks are derived from the text and never stored, so a material and its
 * passages cannot disagree.
 */

import { slideTitle } from './excerpt.js'

/** Where a page of a PDF lies in the material's text. */
export interface PageSpan {
  readonly page: number
  readonly start: number
  readonly end: number
}

export interface Chunk {
  /** Its position in the material; stable while the text and `CHUNK_VERSION` are. */
  readonly index: number
  /** `text.slice(start, end)` of the material is exactly this passage. */
  readonly start: number
  readonly end: number
  readonly text: string
  /** The 1-based line it starts on. */
  readonly line: number
  /** The PDF page it starts on, for a material with pages. */
  readonly page?: number
  /** The Markdown heading it falls under, when there is one. */
  readonly section?: string
  /**
   * The title of the slide it is on, for a page that opens with one, shown beside the page number. Not a section: a
   * lecture's generic titles (`模型`, `训练`) repeat across lectures and would make poor topics.
   */
  readonly slide?: string
}

const CHUNK_SIZE = 800
const OVERLAP = 100
/** No cut at a heading that would leave a passage shorter than this. */
const MIN_SECTION = 200
/** Most natural place to cut first. A cut is taken only from the later half of a window. */
const SEPARATORS: readonly RegExp[] = [/\n\s*\n/g, /\n/g, /[。！？；.!?;]\s*/g, /[，,、\s]+/g]

function cutPoint(text: string, start: number, limit: number): number {
  const window = text.slice(start, limit)
  const earliest = Math.floor(window.length / 2)
  for (const separator of SEPARATORS) {
    let last = -1
    for (const match of window.matchAll(separator)) {
      const end = match.index + match[0].length
      if (end > earliest) last = end
    }
    if (last !== -1) return start + last
  }
  return limit
}

/** One UTF-16 unit back when `offset` would split a surrogate pair, so no chunk begins or ends in half a character. */
function onCharacter(text: string, offset: number): number {
  const unit = text.charCodeAt(offset)
  return unit >= 0xdc00 && unit <= 0xdfff ? offset - 1 : offset
}

const HEADING = /^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/gm
const FENCE = /^ {0,3}(`{3,}|~{3,})/

/** Where `text` holds fenced code, from its opening fence to its closing one (or the end of an unclosed block). */
function fencedOf(text: string): readonly { readonly start: number; readonly end: number }[] {
  const fenced: { start: number; end: number }[] = []
  let open: { marker: string; start: number } | undefined
  let at = 0
  for (const line of text.split('\n')) {
    const marker = FENCE.exec(line)?.[1]
    if (open === undefined && marker !== undefined) open = { marker, start: at }
    else if (
      open !== undefined &&
      marker !== undefined &&
      marker[0] === open.marker[0] &&
      marker.length >= open.marker.length &&
      line.trim() === marker
    ) {
      fenced.push({ start: open.start, end: at + line.length })
      open = undefined
    }
    at += line.length + 1
  }
  if (open !== undefined) fenced.push({ start: open.start, end: text.length })
  return fenced
}

/** The part of a passage of `text` outside fenced code. */
export function proseOf(text: string, chunk: Pick<Chunk, 'start' | 'end'>): string {
  let prose = ''
  let at = chunk.start
  for (const block of fencedOf(text)) {
    if (block.end <= at || block.start >= chunk.end) continue
    prose += text.slice(at, Math.max(at, block.start))
    at = Math.max(at, block.end)
  }
  return prose + text.slice(at, Math.max(at, chunk.end))
}

/** The Markdown headings of `text`, leaving out a `# comment` inside fenced code. */
function headingsOf(
  text: string,
): readonly { readonly at: number; readonly level: number; readonly title: string }[] {
  const fenced = fencedOf(text)
  return [...text.matchAll(HEADING)]
    .filter(
      (match) => !fenced.some((block) => match.index > block.start && match.index < block.end),
    )
    .map((match) => ({ at: match.index, level: match[1]?.length ?? 1, title: match[2] ?? '' }))
}

/**
 * For a place in `text`, the Markdown headings it falls under, outermost first: `## 练习` and then `### 第 3 题` for
 * a passage under the third exercise. Reads the headings once, for asking about many places.
 */
export function headingPaths(text: string): (at: number) => readonly string[] {
  const headings = headingsOf(text)
  return (at) => {
    const path: { level: number; title: string }[] = []
    for (const heading of headings) {
      if (heading.at > at) break
      while ((path.at(-1)?.level ?? 0) >= heading.level) path.pop()
      path.push(heading)
    }
    return path.map((heading) => heading.title)
  }
}

/**
 * The chapter a place in `text` falls in: from the last heading of the outermost level written before it to the next
 * heading of that level or above, so a book joined into one file still reads as its chapters. All of `text` when no
 * heading comes before the place.
 */
export function chapterAt(
  text: string,
  at: number,
): { readonly start: number; readonly end: number } {
  return chaptersOf(text)(at)
}

/** `chapterAt` for many places in one text, reading its headings once. */
export function chaptersOf(
  text: string,
): (at: number) => { readonly start: number; readonly end: number } {
  const headings = headingsOf(text)
  return (at) => {
    const before = headings.filter((heading) => heading.at <= at)
    if (before.length === 0) return { start: 0, end: text.length }
    const level = Math.min(...before.map((heading) => heading.level))
    const start = before.findLast((heading) => heading.level === level)?.at ?? 0
    const next = headings.find((heading) => heading.at > at && heading.level <= level)
    return { start, end: next?.at ?? text.length }
  }
}

/** The 1-based line of `text` that `at` falls on, given where each line starts. */
function lineAt(lineStarts: readonly number[], at: number): number {
  let low = 0
  let high = lineStarts.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if ((lineStarts[middle] ?? 0) <= at) low = middle
    else high = middle - 1
  }
  return low + 1
}

/**
 * The stretches of `text` a passage may not cross: each page of a PDF, and the text between pages should any be left
 * outside them. A passage that ran on into the next page would be cited by the page it starts on, and a slide's points
 * would be cited by the slide before.
 */
function rangesOf(
  text: string,
  pages: readonly PageSpan[] | undefined,
): readonly { readonly start: number; readonly end: number; readonly page?: number }[] {
  if (pages === undefined || pages.length === 0) return [{ start: 0, end: text.length }]
  const ranges: { start: number; end: number; page?: number }[] = []
  let at = 0
  for (const span of [...pages].sort((left, right) => left.start - right.start)) {
    if (span.start > at) ranges.push({ start: at, end: span.start })
    const start = Math.max(at, span.start)
    if (span.end > start) ranges.push({ start, end: span.end, page: span.page })
    at = Math.max(at, span.end)
  }
  if (at < text.length) ranges.push({ start: at, end: text.length })
  return ranges
}

/**
 * The passages of `text`, in order and covering every non-blank character. With `pages`, no passage crosses from one
 * page into the next, so each is cited by the page it is on; a page as short as a slide is one passage, its title
 * with its points.
 */
export function chunkText(text: string, pages?: readonly PageSpan[]): readonly Chunk[] {
  const headings = headingsOf(text)
  const lineStarts = [0]
  for (let index = text.indexOf('\n'); index !== -1; index = text.indexOf('\n', index + 1)) {
    lineStarts.push(index + 1)
  }
  const chunks: Chunk[] = []
  for (const range of rangesOf(text, pages)) {
    const slide =
      range.page === undefined ? undefined : slideTitle(text.slice(range.start, range.end))
    let start = range.start
    while (start < range.end) {
      const limit = start + CHUNK_SIZE
      // When the text has to be cut, a heading is the best place: the next passage starts with it and needs no
      // overlap.
      const heading =
        limit >= range.end
          ? undefined
          : headings.findLast(
              (candidate) => candidate.at > start + MIN_SECTION && candidate.at <= limit,
            )?.at
      const end =
        heading ??
        (limit >= range.end ? range.end : onCharacter(text, cutPoint(text, start, limit)))
      const raw = text.slice(start, end)
      const leading = raw.length - raw.trimStart().length
      const passage = raw.trim()
      if (passage !== '') {
        const at = start + leading
        const section = headings.findLast((candidate) => candidate.at <= at)?.title
        chunks.push({
          index: chunks.length,
          start: at,
          end: at + passage.length,
          text: passage,
          line: lineAt(lineStarts, at),
          ...(range.page === undefined ? {} : { page: range.page }),
          ...(section === undefined ? {} : { section }),
          ...(slide === undefined ? {} : { slide }),
        })
      }
      if (end >= range.end) break
      // Always forward, however short the cut was.
      start = end === heading ? end : Math.max(start + 1, onCharacter(text, end - OVERLAP))
    }
  }
  return chunks
}

/**
 * Where a place in `text` is, as a passage cut there would be cited: its line, the PDF page it falls on and the
 * Markdown heading it is under. For a passage the person picked themselves rather than one the cutting made.
 */
export function placeAt(
  text: string,
  pages: readonly PageSpan[] | undefined,
  at: number,
): Pick<Chunk, 'line' | 'page' | 'section' | 'slide'> {
  let line = 1
  for (
    let index = text.indexOf('\n');
    index !== -1 && index < at;
    index = text.indexOf('\n', index + 1)
  ) {
    line += 1
  }
  const span = pages?.find((candidate) => candidate.start <= at && at < candidate.end)
  const section = headingsOf(text).findLast((candidate) => candidate.at <= at)?.title
  const slide = span === undefined ? undefined : slideTitle(text.slice(span.start, span.end))
  return {
    line,
    ...(span === undefined ? {} : { page: span.page }),
    ...(section === undefined ? {} : { section }),
    ...(slide === undefined ? {} : { slide }),
  }
}
