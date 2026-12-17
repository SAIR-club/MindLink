import { chunkText } from './chunk.js'
import { fileNameOf, type Material, type SearchHit } from './materials.js'

/**
 * A question that names a page of a lecture's slides: `第 2 讲第 14 页的公式`, `第14页那张图`, `slide 14`, `p. 14`.
 *
 * A student reviewing slides asks about the slide in front of them, and a formula or a figure on it shares almost no
 * words with the question, so the search alone does not find that page. The page they named comes first, and the
 * lecture they named puts its own passages before the other lectures'.
 */

const DIGITS: Readonly<Record<string, number>> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
}

/** `14`, `十四`, `二十`, `九十九`: digits, or a Chinese number under a hundred. */
function numberOf(written: string): number | undefined {
  if (/^\d+$/u.test(written)) return Number(written)
  const match = /^([一二三四五六七八九两]?)(十?)([一二三四五六七八九]?)$/u.exec(written)
  if (match === null || written === '') return undefined
  const [, tens = '', ten = '', ones = ''] = match
  if (ten === '') return tens !== '' && ones === '' ? DIGITS[tens] : undefined
  return (tens === '' ? 1 : (DIGITS[tens] ?? 0)) * 10 + (ones === '' ? 0 : (DIGITS[ones] ?? 0))
}

const NUMBER = '(\\d{1,4}|[一二三四五六七八九两十]{1,3})'
const PAGE = [
  new RegExp(`第\\s*${NUMBER}\\s*(?:页|张(?:幻灯片|PPT|ppt|slide)?|頁)`, 'u'),
  new RegExp(`(?<![A-Za-z])(?:page|slide|p\\.|pp\\.)\\s*(\\d{1,4})(?!\\d)`, 'iu'),
  // A bare `p12` only as a word of its own: never `P2P`, `p2p`, `mp3` or `GPT2`.
  /(?<![A-Za-z0-9_-])p(\d{1,4})(?![A-Za-z0-9_-])/iu,
]
const LECTURE = [
  new RegExp(`第\\s*${NUMBER}\\s*(?:讲|課|课|次课|章|周)`, 'u'),
  /(?<![A-Za-z])(?:lecture|lec|week)\s*0*(\d{1,3})(?!\d)/iu,
]

const first = (patterns: readonly RegExp[], text: string): number | undefined => {
  for (const pattern of patterns) {
    const found = pattern.exec(text)?.[1]
    const value = found === undefined ? undefined : numberOf(found)
    if (value !== undefined && value > 0) return value
  }
  return undefined
}

/** The page a question names, if any. */
export function pageAsked(question: string): number | undefined {
  return first(PAGE, question)
}

/** The lecture (or chapter, or week) a question names, if any. */
export function lectureAsked(question: string): number | undefined {
  return first(LECTURE, question)
}

/** Whether a material's title carries the number of a lecture: `lecture02.pdf`, `第2讲 注意力.pdf`, `L2-RNN.pdf`. */
export function titleNumbers(title: string): readonly number[] {
  const words = title.replace(/\.[A-Za-z0-9]{1,5}$/u, '')
  const found = [...words.matchAll(/\d+/gu)].map((match) => Number(match[0]))
  for (const match of words.matchAll(/第([一二三四五六七八九两十]{1,3})/gu)) {
    const value = numberOf(match[1] ?? '')
    if (value !== undefined) found.push(value)
  }
  return found
}

/**
 * The lecture numbers a material carries: its file's name says them (`lecture02.pdf`) whatever it is titled now; a file
 * name with no number leaves them to the title (`第 2 讲 注意力机制`).
 */
function lectureNumbers(material: Material): readonly number[] {
  const fromFile = titleNumbers(fileNameOf(material))
  return fromFile.length > 0 ? fromFile : titleNumbers(material.title)
}

/**
 * The search's passages with the page and lecture a question names put first. Undefined parts of the question change
 * nothing. A named page comes from the named lecture, else from the material the question's own passages come from,
 * else from the only material that has such a page; when none of these singles one out, nothing is added.
 */
export function withPagesAsked(
  question: string,
  hits: readonly SearchHit[],
  materials: readonly Material[],
): readonly SearchHit[] {
  const page = pageAsked(question)
  const lecture = lectureAsked(question)
  if (page === undefined && lecture === undefined) return hits
  const paged = materials.filter((material) => (material.pages?.length ?? 0) > 0)
  const named =
    lecture === undefined
      ? []
      : paged.filter((material) => lectureNumbers(material).includes(lecture))
  const inNamed = (hit: SearchHit): boolean =>
    named.some((material) => material.id === hit.material.id)
  // The lecture named first, in the search's order; a lecture no title carries changes nothing.
  const ordered =
    named.length === 1 ? [...hits.filter(inNamed), ...hits.filter((hit) => !inNamed(hit))] : hits
  if (page === undefined) return ordered
  const hasPage = (material: Material): boolean =>
    material.pages?.some((span) => span.page === page) === true
  const fromHits = ordered.find((hit) => hasPage(hit.material))?.material
  const candidates = paged.filter(hasPage)
  const material =
    named.length === 1
      ? hasPage(named[0]!)
        ? named[0]
        : undefined
      : (fromHits ?? (candidates.length === 1 ? candidates[0] : undefined))
  if (material === undefined) return ordered
  const top = Math.max(0, ...hits.map((hit) => hit.score))
  // The person pointed at this page, so it is on topic whatever words it shares with the question.
  const pinned: SearchHit[] = chunkText(material.text, material.pages)
    .filter((chunk) => chunk.page === page)
    .map((chunk) => ({ material, chunk, score: top + 1, coverage: 1 }))
  const same = (hit: SearchHit): boolean =>
    pinned.some(
      (held) => held.material.id === hit.material.id && held.chunk.start === hit.chunk.start,
    )
  return [...pinned, ...ordered.filter((hit) => !same(hit))]
}
