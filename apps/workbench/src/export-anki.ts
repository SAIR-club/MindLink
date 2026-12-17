import type { Citation } from './answer.js'
import { clozeCues, excerptOf, pageName, plainMarkup } from './excerpt.js'
import { fileStem } from './export-notes.js'
import type { Question } from './practice.js'
import type { QuizStatus } from './quiz.js'

/**
 * What a person confirmed, as cards to drill in Anki: one note per understanding they hold in their own words, with
 * the quotes it rests on and how it stands in practice as a tag. Nothing unconfirmed and nothing cited from someone
 * else goes in, so the cards say only what the person accepted.
 *
 * The file is Anki's "Notes in Plain Text" import: header lines, then one tab-separated note per line. No note type
 * is named, because the stock "Basic" type has a localized name in each Anki install; the import dialog picks one,
 * and the first two columns fill its first two fields.
 */

export interface AnkiItem {
  readonly label: string
  readonly quotes: readonly Citation[]
  readonly status: QuizStatus
  /** A blank cut from the quotes, when one can be: the same question the quiz would ask. */
  readonly cloze?: Question
}

export type AnkiExport = {
  readonly fileName: string
  readonly text: string
  readonly count: number
}

const MAX_QUOTES = 3

/**
 * Text for a field read as HTML. Tabs and line breaks would end the field or the note. A field starting with a quote
 * mark would be read as a quoted field, and a line starting with `#` as a comment, so both are written as entities.
 */
export function ankiField(text: string): string {
  return text
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/#/gu, '&#35;')
    .replace(/\t/gu, ' ')
    .replace(/\r\n?|\n/gu, '<br>')
}

/** One tag: Anki splits tags on spaces and reads `::` as a hierarchy. */
export function ankiTag(name: string): string {
  const tag = name
    .normalize('NFC')
    .replace(/[\s\p{Cc}"]+/gu, '_')
    .replace(/:{2,}/gu, '_')
    .replace(/^_+|_+$/gu, '')
  return tag === '' ? 'space' : tag
}

const sourceOf = (citation: Citation): string =>
  `《${citation.title}》${citation.page === undefined ? '' : ` ${pageName(citation.page, citation.slide)}`}`

/**
 * What a card shows of a quote: the sentence holding the blank, or the one nearest the item, with at most one
 * neighbour, its markup taken off and its formulas whole for Anki's MathJax. Code shows only when the answer is in it.
 */
function backOf(item: AnkiItem): string[] {
  const cloze = item.cloze
  const answer = typeof cloze?.answer === 'string' ? cloze.answer : undefined
  const quotes =
    cloze === undefined
      ? item.quotes
      : [cloze.citation, ...item.quotes.filter((quote) => quote.quote !== cloze.citation.quote)]
  const seen = new Set<string>()
  const shown: string[] = []
  for (const [index, quote] of quotes.slice(0, MAX_QUOTES).entries()) {
    const cues =
      index === 0 && cloze !== undefined && answer !== undefined
        ? clozeCues(cloze.prompt, answer, item.label)
        : { about: item.label }
    const words = excerptOf(quote.quote, cues, { math: 'anki', neighbours: 'one' })?.text
    if (words === undefined || seen.has(words)) continue
    seen.add(words)
    shown.push(`${ankiField(words)}<br>—— ${ankiField(sourceOf(quote))}`)
  }
  // Every quote was code the answer is not in: the card still says where to read.
  if (shown.length === 0 && quotes[0] !== undefined)
    shown.push(`${ankiField('（引用的是代码，见原文）')}<br>—— ${ankiField(sourceOf(quotes[0]))}`)
  return shown
}

export function buildAnkiExport(input: {
  readonly spaceName: string
  readonly items: readonly AnkiItem[]
  readonly onlyShaky?: boolean
}): AnkiExport {
  const { spaceName, onlyShaky = false } = input
  const items = onlyShaky ? input.items.filter((item) => item.status === 'shaky') : input.items
  const spaceTag = ankiTag(spaceName)
  const deck =
    spaceName
      .replace(/[\t\r\n]+/gu, ' ')
      .replace(/::/gu, ':')
      .trim() || '空间'
  const lines = items.map((item) => {
    const front = [ankiField(item.label)]
    if (item.cloze !== undefined) front.push(ankiField(plainMarkup(item.cloze.prompt, 'anki')))
    const back: string[] = []
    if (typeof item.cloze?.answer === 'string') back.push(ankiField(`答案：${item.cloze.answer}`))
    back.push(...backOf(item))
    if (item.quotes.length === 0) back.push(ankiField('（这条理解没有引用材料原文）'))
    return [front.join('<br><br>'), back.join('<br><br>'), `${spaceTag} ${item.status}`].join('\t')
  })
  const header = ['#separator:tab', '#html:true', `#deck:${deck}`, '#tags column:3']
  return {
    fileName: `${fileStem(spaceName, '空间', 80)}-Anki.txt`,
    text: `${[...header, ...lines].join('\n')}\n`,
    count: items.length,
  }
}
