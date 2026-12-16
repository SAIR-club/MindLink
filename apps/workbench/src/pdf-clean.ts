/**
 * The text of a PDF's pages as the person reads them: no page furniture, and paragraphs whole again.
 *
 * Text taken out of lecture slides and handouts repeats the course title, the chapter header, the footer and the page
 * number on every page, and breaks every paragraph at the end of each printed line. Both get in the way of chunks,
 * retrieval and quoted evidence. This is deterministic and rule-based, and it never moves text between pages, so a
 * citation's page number stays right.
 */

/** Fewer pages than this, and nothing counts as repeated: two pages sharing a line says little. */
const MIN_PAGES_FOR_REPEATS = 3
/** A line is furniture when it stands at the edge of at least this share of the pages. */
const REPEATED_SHARE = 0.6
/** How many lines at the top and at the bottom of a page may be furniture; a repeated line in the body stays. */
const EDGE_LINES = 3
/** A line shorter than this, in display width (a CJK character counts 2), is not a line wrapped mid-paragraph. */
const MIN_WRAPPED_WIDTH = 20
/** …nor is one much shorter than the page's longest line. */
const WRAPPED_SHARE_OF_LONGEST = 0.6

const CJK_NUMBER = '[0-9一二三四五六七八九十百千零〇]+'
/** A line that is only a page number: `第 3 页`, `第3页 共42页`, `3 / 42`, `Page 3 of 42`, `p. 3`, `- 3 -`. */
const PAGE_NUMBER = new RegExp(
  [
    `^第\\s*${CJK_NUMBER}\\s*页(?:\\s*[,，/／]?\\s*共\\s*${CJK_NUMBER}\\s*页)?$`,
    '^(?:page|p\\.|pp\\.|slide)\\s*\\d+(?:\\s*(?:of|/|／)\\s*\\d+)?$',
    '^\\d+\\s*(?:/|／|of)\\s*\\d+$',
    '^[-–—]\\s*\\d+\\s*[-–—]$',
  ].join('|'),
  'iu',
)
const BARE_NUMBER = /^\d{1,4}$/u

const HAN = /[\p{Script=Han}\u3040-\u30ff\uac00-\ud7af]/u
/** CJK characters and full-width punctuation, which are set without spaces between them. */
const CJK = /[\p{Script=Han}\u3040-\u30ff\uac00-\ud7af\u3000-\u303f\uff00-\uffef]/u
/** A line that ends here ends a sentence or introduces what follows; the next line is not its continuation. */
const ENDS_SENTENCE = /[。！？.!?：:；;…]$/u
const TRAILING_CLOSERS = /["'”’)）」』】》]+$/u
const LIST_ITEM =
  /^(?:[-–—•·●○■□▪◦▸►✓*+]\s*|\d{1,3}[.)、．]\s*|[（(]\s*(?:\d{1,3}|[一二三四五六七八九十]+|[a-zA-Z])\s*[)）]|[a-zA-Z][.)]\s|[一二三四五六七八九十]+[、．.]|[①-⑳])/u
const HEADING =
  /^(?:#{1,6}\s|第\s*[0-9一二三四五六七八九十百零〇]+\s*[章节讲课部分篇单元]|(?:chapter|section|lecture|part|unit)\s+[\dIVXivx]+\b|\d+(?:\.\d+)+\s)/iu
const FORMULA = /[=≈≠≤≥<>∑∏∫√∂∇∈∉⊂⊆∀∃→⇒⇔±×÷^\\]/u
const HAN_GLOBAL = /\p{Script=Han}/gu
const LATIN_WORD = /[A-Za-z]{3,}/gu

/**
 * A line set as a formula, which keeps its own line. A sentence with a symbol in it (`在计算 M×N 小块时，…`) is prose,
 * and is joined like any other.
 */
function isFormula(line: string): boolean {
  if (!FORMULA.test(line)) return false
  const han = line.match(HAN_GLOBAL)?.length ?? 0
  const words = line.match(LATIN_WORD)?.length ?? 0
  return han < 6 && words < 5
}

/** Repeated lines compare equal whatever their numbers: `第 3 页` and `第 4 页`, `3/42` and `4/42`. */
function furnitureKey(line: string): string {
  return line.toLowerCase().replace(/\d+/gu, '#').replace(/\s+/gu, ' ')
}

function displayWidth(line: string): number {
  let width = 0
  for (const char of line) width += CJK.test(char) ? 2 : 1
  return width
}

/** The indices of a page's non-blank lines that lie within its first or last `EDGE_LINES`. */
function edgeIndices(lines: readonly string[]): number[] {
  const filled = lines.flatMap((line, index) => (line === '' ? [] : [index]))
  if (filled.length <= EDGE_LINES * 2) return filled
  return [...filled.slice(0, EDGE_LINES), ...filled.slice(-EDGE_LINES)]
}

function isPageNumber(line: string, lines: readonly string[]): boolean {
  if (PAGE_NUMBER.test(line)) return true
  // A bare number is a page number only as the very first or last line; elsewhere it may be an answer or a value.
  if (!BARE_NUMBER.test(line)) return false
  const filled = lines.filter((other) => other !== '')
  return line === filled[0] || line === filled.at(-1)
}

function dropFurniture(pages: readonly (readonly string[])[]): string[][] {
  const filledPages = pages.filter((lines) => lines.some((line) => line !== '')).length
  const repeated = new Set<string>()
  if (filledPages >= MIN_PAGES_FOR_REPEATS) {
    const counts = new Map<string, number>()
    for (const lines of pages) {
      const keys = new Set(edgeIndices(lines).map((index) => furnitureKey(lines[index]!)))
      for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    const needed = Math.max(MIN_PAGES_FOR_REPEATS, Math.ceil(filledPages * REPEATED_SHARE))
    for (const [key, count] of counts) if (count >= needed) repeated.add(key)
  }
  return pages.map((lines) => {
    const edges = new Set(edgeIndices(lines))
    return lines.filter(
      (line, index) =>
        !edges.has(index) || !(repeated.has(furnitureKey(line)) || isPageNumber(line, lines)),
    )
  })
}

/** Whether `line` was wrapped at the end of a printed line and `next` carries on the same sentence. */
function continues(line: string, next: string, longest: number): boolean {
  if (line === '' || next === '') return false
  if (LIST_ITEM.test(next) || HEADING.test(line) || HEADING.test(next)) return false
  if (isFormula(line) || isFormula(next)) return false
  const width = displayWidth(line)
  if (width < MIN_WRAPPED_WIDTH || width < longest * WRAPPED_SHARE_OF_LONGEST) return false
  if (ENDS_SENTENCE.test(line.replace(TRAILING_CLOSERS, ''))) return false
  const last = line.at(-1)!
  const first = next[0]!
  if (CJK.test(last)) return HAN.test(first) || /[\p{L}\p{N}，、。；：）」』”]/u.test(first)
  if (/[,，、]/u.test(last)) return true
  if (/[\p{L}\p{N})]/u.test(last)) return /[\p{Ll}\p{N}]/u.test(first) || HAN.test(first)
  return false
}

function rejoin(lines: readonly string[]): string {
  const longest = Math.max(0, ...lines.map(displayWidth))
  let text = ''
  for (const [index, line] of lines.entries()) {
    if (index === 0) {
      text = line
      continue
    }
    const previous = lines[index - 1]!
    if (!continues(previous, line, longest)) {
      text += `\n${line}`
    } else {
      // No space where either side is CJK; one space between Latin words.
      text += CJK.test(previous.at(-1)!) || CJK.test(line[0]!) ? line : ` ${line}`
    }
  }
  return text.replace(/\n{3,}/gu, '\n\n').trim()
}

/**
 * Each page's text with the lines that repeat at the edge of most pages, and lines that are only a page number,
 * removed, and lines broken inside a paragraph joined. Takes and returns canonical text, one entry per page, in
 * order; a page left with nothing is `''`.
 */
export function cleanPdfPages(pageTexts: readonly string[]): string[] {
  const pages = pageTexts.map((text) => text.split('\n').map((line) => line.trim()))
  return dropFurniture(pages).map(rejoin)
}
