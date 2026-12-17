import type { Citation } from './answer.js'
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
const MAX_QUOTE = 400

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

const short = (text: string): string => {
  const points = [...text.trim().replace(/\s*\n\s*\n\s*/gu, '\n')]
  return points.length > MAX_QUOTE ? `${points.slice(0, MAX_QUOTE).join('')}…` : points.join('')
}

const sourceOf = (citation: Citation): string =>
  `《${citation.title}》${citation.page === undefined ? '' : ` 第 ${citation.page} 页`}`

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
    if (item.cloze !== undefined) front.push(ankiField(item.cloze.prompt))
    const back: string[] = []
    if (typeof item.cloze?.answer === 'string') back.push(ankiField(`答案：${item.cloze.answer}`))
    for (const quote of item.quotes.slice(0, MAX_QUOTES))
      back.push(`${ankiField(short(quote.quote))}<br>—— ${ankiField(sourceOf(quote))}`)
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
