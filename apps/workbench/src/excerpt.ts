import { coverage } from './tokens.js'

/**
 * The few sentences of a quoted passage worth reading back, for places that show a passage rather than open it: a
 * card's back, the passage after a wrong answer. The stored quote never changes; what comes out is a span of it, by
 * offsets, and its words with the source's markup taken off.
 *
 * A passage is read as units that are never cut: a sentence of prose, a display formula, a fenced code block. Code
 * shows only when the answer is in it, and a formula or a block that the quote itself cut short does not show.
 */

/** How a formula reads: Anki's MathJax delimiters, the source's own `$`, or its TeX with no delimiters. */
export type MathStyle = 'anki' | 'tex' | 'text'

type UnitKind = 'prose' | 'code' | 'formula'

interface Unit {
  readonly kind: UnitKind
  readonly start: number
  readonly end: number
  /** Units in one paragraph share it; a blank line, a heading or a block starts the next. */
  readonly paragraph: number
}

/** What a passage is searched for: the answer, the parts of a blank's sentence around it, and what it is about. */
export interface Cues {
  readonly about: string
  readonly answer?: string
  readonly fragments?: readonly string[]
}

export interface Excerpt {
  /** Offsets into the quote, from the first unit shown to the end of the last. */
  readonly start: number
  readonly end: number
  readonly text: string
}

const FENCE = /^\s*(?:```|~~~)/u
const BARE_FENCE = /^\s*(?:```|~~~)\s*$/u
const HEADING = /^\s{0,3}#{1,6}\s/u
/**
 * The mark that starts an item of a list: Markdown's `-`, `*`, `+` and `1.`, and the bullets of slides and PDFs
 * (`•`, `◦`, `▪`, `►`, …). Each item is a point of its own, not a line of the paragraph above it.
 */
export const LIST_MARK =
  /^\s{0,3}(?:>\s?)*(?:(?:[*+-]|\d{1,3}[.)])\s+|\d{1,3}、\s*|[•·●○■□▪◦▸►✓]\s*)/u
// d2l and reStructuredText lines that are layout, not words: labels, tab switches, a picture on its own line.
const LAYOUT =
  /^\s*(?::(?:label|eqlabel|begin_tab|end_tab|width|height):|#@|!\[[^\]]*\]\([^)]*\)\s*(?::\w+:`[^`]*`\s*)*$|<!--)/u

// Inline spans a sentence must not end inside: formulas, code, a link's target.
const INLINE = /\$\$[\s\S]*?\$\$|\$[^$\n]+\$|`[^`\n]*`|\]\([^)\n]*\)/gu
// A full stop inside a number, a file name or an address (`0.5`, `e.g.`) does not end a sentence; a closing quote
// or bracket after the mark stays with it.
const SENTENCE = /(?:[^。！？.!?]|[.!?](?=[^\s。！？.!?]))+(?:[。！？.!?]+[”’」』）)]*)?/gu
// Chinese characters and full-width punctuation: text on either side of one joins with no space.
const CJK_EDGE = /[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u

/** A figure's or a table's caption on a line of its own: `图 2 多头注意力：…`, `Figure 3: …`, `表 1-2 …`. */
const CAPTION = /^\s*(?:图|表|Fig\.?|Figure|Table)\s*\d+(?:[.\-－]\d+)*(?=[\s:：.、]|\P{ASCII})/iu

/**
 * A slide's title, read from a PDF page that opens with it: a short line with no punctuation that ends or joins a
 * clause, then the page's points, a caption or a formula. It names the slide and says nothing itself, and run on into
 * the caption below it, it would read as one sentence (`多头注意力图 2 多头注意力：…`).
 */
function titleOf(lines: readonly { readonly text: string }[]): string | undefined {
  const title = lines[0]?.text.trim() ?? ''
  const next = lines.slice(1).find((line) => line.text.trim() !== '')?.text ?? ''
  if (title === '' || title.length > 40 || /[，,。；;：:！!？?、.]/u.test(title)) return undefined
  if (LIST_MARK.test(title) || HEADING.test(title) || title.startsWith('$') || CAPTION.test(title))
    return undefined
  return LIST_MARK.test(next) || CAPTION.test(next) || next.trim().startsWith('$$')
    ? title
    : undefined
}

/**
 * The title a page of slides opens with, for naming the slide where its page is shown (`第 29 页 · 困惑度（Perplexity）`).
 * A page with none (a title page, a part divider, prose) has no name.
 */
export function slideTitle(page: string): string | undefined {
  return titleOf(
    page
      .trimStart()
      .split('\n', 40)
      .map((text) => ({ text })),
  )
}

/** Where a passage of a PDF is, as a reader names it: `第 29 页 · 困惑度（Perplexity）` on a slide, else `第 29 页`. */
export function pageName(page: number, slide?: string): string {
  const name = slide === undefined ? '' : plainMarkup(slide).trim()
  return name === '' ? `第 ${page} 页` : `第 ${page} 页 · ${name}`
}

/** The units of a passage, in order. A quote that starts inside a code block (its first fence closes) starts as code. */
function unitsOf(quote: string): Unit[] {
  const lines: { start: number; end: number; text: string }[] = []
  for (let at = 0; at <= quote.length; ) {
    const next = quote.indexOf('\n', at)
    const end = next === -1 ? quote.length : next
    lines.push({ start: at, end, text: quote.slice(at, end) })
    if (next === -1) break
    at = next + 1
  }
  const fences = lines.filter((line) => FENCE.test(line.text))
  const units: Unit[] = []
  let paragraph = 0
  let prose: { start: number; end: number } | undefined
  let block: { kind: 'code' | 'formula'; start: number } | undefined =
    fences.length % 2 === 1 && BARE_FENCE.test(fences[0]?.text ?? '')
      ? { kind: 'code', start: 0 }
      : undefined
  const endProse = (): void => {
    if (prose !== undefined) units.push(...sentencesIn(quote, prose.start, prose.end, paragraph))
    prose = undefined
    paragraph += 1
  }
  const titled = block === undefined && titleOf(lines) !== undefined
  for (const [index, line] of lines.entries()) {
    const text = line.text.trim()
    if (index === 0 && titled) {
      paragraph += 1
      continue
    }
    if (block !== undefined) {
      const closes =
        block.kind === 'code'
          ? FENCE.test(line.text)
          : text.endsWith('$$') && (line.start > block.start || text.length > 2)
      if (closes) {
        units.push({ kind: block.kind, start: block.start, end: line.end, paragraph })
        paragraph += 1
        block = undefined
      }
      continue
    }
    if (FENCE.test(line.text)) {
      endProse()
      block = { kind: 'code', start: line.start }
    } else if (text.startsWith('$$')) {
      endProse()
      if (text.length > 4 && text.endsWith('$$')) {
        units.push({ kind: 'formula', start: line.start, end: line.end, paragraph })
        paragraph += 1
      } else block = { kind: 'formula', start: line.start }
    } else if (text === '' || HEADING.test(line.text) || LAYOUT.test(line.text)) {
      endProse()
    } else if (prose === undefined || LIST_MARK.test(line.text) || CAPTION.test(line.text)) {
      endProse()
      prose = { start: line.start, end: line.end }
    } else prose.end = line.end
  }
  // A block the quote cut short: code stays a unit, in case the answer is in it; half a formula is dropped.
  if (block?.kind === 'code')
    units.push({ kind: 'code', start: block.start, end: quote.length, paragraph })
  endProse()
  return units
}

/**
 * The sentences of a passage's prose, in order, each read across the line breaks a hard-wrapped paragraph puts inside
 * it, inline markup kept. Code, headings, layout lines and formulas on lines of their own are not prose.
 */
export function proseSentences(quote: string): string[] {
  return (
    unitsOf(quote)
      .filter((unit) => unit.kind === 'prose')
      // Quote marks come off line by line first, or a joined line would keep the ones after its first.
      .map((unit) => joinLines(plainBlocks(quote.slice(unit.start, unit.end))))
  )
}

function sentencesIn(quote: string, start: number, end: number, paragraph: number): Unit[] {
  const text = quote.slice(start, end)
  const masked = text.replace(INLINE, (span) => 'x'.repeat(span.length))
  const units: Unit[] = []
  for (const match of masked.matchAll(SENTENCE)) {
    const raw = match[0]
    const lead = raw.length - raw.trimStart().length
    const body = raw.trim()
    if (body === '') continue
    const at = start + match.index + lead
    units.push({ kind: 'prose', start: at, end: at + body.length, paragraph })
  }
  return units
}

/** Lines of a paragraph joined as they read: nothing beside a Chinese character, a space between Latin words. */
const joinLines = (text: string): string =>
  text.replace(/[ \t]*\r?\n[ \t]*/gu, (_, offset: number, all: string) => {
    const before = all.slice(0, offset).trimEnd().at(-1) ?? ''
    const after = all.slice(offset).trimStart().at(0) ?? ''
    return CJK_EDGE.test(before) || CJK_EDGE.test(after) ? '' : ' '
  })

const formula = (tex: string, display: boolean, math: MathStyle): string => {
  const body = tex.trim()
  if (math === 'anki') return display ? `\\[${body}\\]` : `\\(${body}\\)`
  if (math === 'tex') return display ? `$$${body}$$` : `$${body}$`
  return body
}

// A reStructuredText role such as `:numref:` or `:cite:`: a reference the reader cannot follow from here.
const ROLE =
  /[ \t]*:(cite|citet|citep|numref|eqref|ref|label|eqlabel|width|height):`([^`]*)`[ \t]*/gu

/**
 * What a cross-reference names, said in Chinese without its number, so the sentence keeps its subject
 * (`如 :numref:`fig_x` 所示` reads `如图所示`, `在 :numref:`sec_y` 中` reads `在前文中`). A citation, a label or a
 * size names nothing the sentence leans on.
 */
function referenceWord(role: string, label: string): string {
  if (role === 'eqref') return '公式'
  if (role !== 'numref' && role !== 'ref') return ''
  if (/^fig/iu.test(label)) return '图'
  if (/^tab/iu.test(label)) return '表'
  if (/^eq/iu.test(label)) return '公式'
  if (/^(?:sec|subsec|chap)/iu.test(label)) return '前文'
  return ''
}

/**
 * Lines with a note's block markup taken off, line by line: quote marks (`> `), an Obsidian callout's type with its
 * title read as the lead of what follows (`> [!tip] 记法` as `记法：`), a task's box, a block id (`^b1`), highlights
 * (`==词==`) and comments (`%%…%%`). Code spans are left alone.
 */
export function plainBlocks(text: string): string {
  return text
    .replace(/%%[\s\S]*?%%/gu, '')
    .replace(/^[ \t]{0,3}(?:>[ \t]?)+/gmu, '')
    .replace(/^\[![A-Za-z][\w-]*\][+-]?[ \t]*(.*)$/gmu, (_, title: string) => {
      const lead = title.trim()
      return lead === '' || /[。：:！？.!?]$/u.test(lead) ? lead : `${lead}：`
    })
    .replace(/^([ \t]*(?:[*+-]|\d{1,3}[.)])[ \t]+)\[[ xX]\][ \t]+/gmu, '$1')
    .replace(/[ \t]+\^(?![0-9]+[ \t]*$)[A-Za-z0-9-]+[ \t]*$/gmu, '')
    .replace(/(?<![=\\`])==(?=[^\s=])([^=\n`]*?[^\s=`])==(?!=)/gu, '$1')
}

/**
 * Words with the source's markup taken off: d2l's `[**bold**]`, emphasis, inline code marks, links (their text kept),
 * pictures, roles such as `:numref:` and `:cite:`, HTML, and a note's block markup ({@link plainBlocks}). Formulas
 * stay whole, in the style asked for.
 */
export function plainMarkup(text: string, math: MathStyle = 'text'): string {
  const parts = joinLines(plainBlocks(text)).split(/(\$\$[\s\S]*?\$\$|\$[^$\n]+\$)/u)
  return parts
    .map((part, index) => {
      if (index % 2 === 1) {
        const display = part.startsWith('$$')
        return formula(part.slice(display ? 2 : 1, display ? -2 : -1), display, math)
      }
      return (
        part
          .replace(/<!--[\s\S]*?-->/gu, '')
          .replace(
            ROLE,
            (whole: string, role: string, label: string, offset: number, all: string) =>
              CJK_EDGE.test(all.charAt(offset - 1)) ||
              CJK_EDGE.test(all.charAt(offset + whole.length))
                ? referenceWord(role, label)
                : ' ',
          )
          .replace(/!\[[^\]]*\]\([^)]*\)/gu, '')
          .replace(/\[\*\*([\s\S]+?)\*\*\]/gu, '$1')
          .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
          .replace(/<\/?[A-Za-z][^>]*>/gu, '')
          // Bold, but never two blanks (`____`) a sentence asks for twice, with the words between them.
          .replace(/\*\*([^*]+)\*\*|(?<!_)__([^_]+)__(?!_)/gu, '$1$2')
          .replace(/(?<![\w*])\*([^*\s][^*]*?)\*(?![\w*])/gu, '$1')
          .replace(/`([^`]*)`/gu, '$1')
          .replace(LIST_MARK, '')
      )
    })
    .join('')
    .replace(/[ \t]{2,}/gu, ' ')
    .trim()
}

function shown(quote: string, unit: Unit, math: MathStyle): string {
  const raw = quote.slice(unit.start, unit.end)
  if (unit.kind === 'prose') return plainMarkup(raw, math)
  if (unit.kind === 'formula') return formula(raw.trim().slice(2, -2), true, math)
  return raw
    .split(/\r?\n/u)
    .filter((line) => !FENCE.test(line) && !/^\s*#@/u.test(line))
    .join('\n')
    .trim()
}

/** The unit a passage is about: the one holding a blank's sentence, else the prose nearest what it is about. */
function focusOf(quote: string, units: readonly Unit[], cues: Cues): number | undefined {
  const fragments = (cues.fragments ?? []).map((part) => part.trim()).filter((part) => part !== '')
  const answer = cues.answer?.trim() ?? ''
  // A blank's sentence is shown with its markup off, so its parts are looked for in the unit's words too.
  const holds = (unit: Unit, part: string): boolean => {
    const raw = quote.slice(unit.start, unit.end)
    const wanted = part.replace(/\s+/gu, '')
    return (
      raw.replace(/\s*\n\s*/gu, '').includes(wanted) ||
      (unit.kind === 'prose' && plainMarkup(raw, 'tex').replace(/\s+/gu, '').includes(wanted))
    )
  }
  const proseHasAnswer =
    answer !== '' && units.some((unit) => unit.kind !== 'code' && holds(unit, answer))
  let best: { index: number; score: number } | undefined
  units.forEach((unit, index) => {
    let score: number
    if (unit.kind === 'code') {
      // Code shows only for an answer that nothing but the code holds.
      if (answer === '' || proseHasAnswer || !holds(unit, answer)) return
      score = 5
    } else {
      const words = plainMarkup(quote.slice(unit.start, unit.end))
      score = coverage(cues.about, words) * (unit.kind === 'formula' ? 0.5 : 1)
      if (fragments.length > 0 && fragments.every((part) => holds(unit, part))) score += 10
      if (answer !== '' && holds(unit, answer)) score += 1
      if (words.length < 4 && unit.kind === 'prose') score -= 1
    }
    if (best === undefined || score > best.score) best = { index, score }
  })
  return best?.index
}

const SHORT_LEAD = 80
const ROOM = 280

/**
 * The span of `quote` worth reading back, with its words. `one` adds at most one neighbour in the same paragraph (a
 * formula the sentence introduces, else the sentence before, else the one after); `lead` adds only a short sentence
 * before it, so the passage starts near the sentence that matters; `none` gives the sentence alone. Undefined when nothing but code the answer is not
 * in, or nothing at all, is there.
 */
export function excerptOf(
  quote: string,
  cues: Cues,
  options: { readonly math: MathStyle; readonly neighbours: 'none' | 'one' | 'lead' },
): Excerpt | undefined {
  const units = unitsOf(quote)
  const index = focusOf(quote, units, cues)
  if (index === undefined) return undefined
  const focus = units[index]!
  const length = (unit: Unit): number => shown(quote, unit, 'text').length
  const near = (unit: Unit | undefined): unit is Unit =>
    unit !== undefined && unit.kind !== 'code' && focus.kind !== 'code'
  const before = units[index - 1]
  const after = units[index + 1]
  let picked: Unit[] = [focus]
  if (options.neighbours === 'none') {
    // The sentence alone.
  } else if (options.neighbours === 'lead') {
    if (
      near(before) &&
      before.kind === 'prose' &&
      before.paragraph === focus.paragraph &&
      length(before) <= SHORT_LEAD
    )
      picked = [before, focus]
  } else {
    const introduces = /[:：]$/u.test(quote.slice(focus.start, focus.end).trim())
    const fits = (unit: Unit): boolean => length(focus) + length(unit) <= ROOM
    if (introduces && near(after) && after.kind === 'formula' && fits(after))
      picked = [focus, after]
    else if (near(before) && before.paragraph === focus.paragraph && fits(before))
      picked = [before, focus]
    else if (near(after) && after.paragraph === focus.paragraph && fits(after))
      picked = [focus, after]
  }
  let text = ''
  let last: Unit | undefined
  for (const unit of picked) {
    const words = shown(quote, unit, options.math)
    if (last === undefined) text = words
    else if (last.kind === 'prose' && unit.kind === 'prose')
      text +=
        CJK_EDGE.test(text.at(-1) ?? '') || CJK_EDGE.test(words.at(0) ?? '') ? words : ` ${words}`
    else text += `\n${words}`
    last = unit
  }
  if (text.trim() === '') return undefined
  return { start: picked[0]!.start, end: picked.at(-1)!.end, text }
}

/** A blank's cues, read off its prompt: the words around each `____` and the answer. */
export function clozeCues(prompt: string, answer: string, about: string): Cues {
  return {
    about: `${about} ${prompt.replace(/^填空：/u, '').replaceAll('____', answer)}`,
    answer,
    fragments: prompt.replace(/^填空：/u, '').split('____'),
  }
}
