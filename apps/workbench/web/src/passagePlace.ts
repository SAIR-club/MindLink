import type { Citation } from './api.js'
import { plainText } from './plainText.js'

/**
 * Where a passage, or the sentence shown from it, is in its material. No React here, so it can be tested on its own.
 */

const FENCE = /^\s*(?:```|~~~)/u
const BARE_FENCE = /^\s*(?:```|~~~)\s*$/u
const HEADING = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/u

/**
 * A heading's words as a reader names the section: `[**缩放点积注意力**]` as `缩放点积注意力`, with no `{#anchor}`.
 */
export function sectionName(section: string): string {
  return plainText(
    section
      .replace(/\s*\{#[^}]*\}\s*$/u, '')
      .replace(/!?\[([^\]]*)\](?:\([^)]*\))?/gu, '$1')
      .replace(/(?<![\w*])\*([^*\s][^*]*?)\*(?![\w*])/gu, '$1'),
  )
}

/**
 * “第 520 页” for a PDF, “第 318 行” for a text file, never a mixed “页/行”. A slide's title follows its page
 * (`第 29 页 · 困惑度（Perplexity）`), so a page of a deck says what is on it.
 */
export function locationOf(citation: Pick<Citation, 'line' | 'page' | 'slide'>): string {
  if (citation.page === undefined) return `第 ${citation.line} 行`
  const slide = citation.slide === undefined ? '' : plainText(citation.slide).trim()
  return slide === '' ? `第 ${citation.page} 页` : `第 ${citation.page} 页 · ${slide}`
}

/**
 * The line and section of the sentence at `at` in a passage's quote. A passage can start in one section and hold the
 * sentence in the next (the end of `Yogi`'s code, then `## 小结`), and its own place would send the reader to the
 * wrong part. A `#` inside a code block is a comment, not a heading. A page of a PDF stays the passage's page.
 */
export function placeOf(
  source: Pick<Citation, 'line' | 'page' | 'section' | 'quote'>,
  at?: number,
): { readonly line: number; readonly page?: number; readonly section?: string } {
  const named = source.section === undefined ? undefined : sectionName(source.section)
  const own = {
    line: source.line,
    ...(source.page === undefined ? {} : { page: source.page }),
    ...(named === undefined || named === '' ? {} : { section: named }),
  }
  if (at === undefined || at <= 0 || source.page !== undefined) return own
  const lines = source.quote.slice(0, at).split('\n')
  const fences = source.quote.split('\n').filter((line) => FENCE.test(line))
  // A quote that starts inside a code block shows it by an odd count of fences, the first of them closing it.
  let code = fences.length % 2 === 1 && BARE_FENCE.test(fences[0] ?? '')
  let section = own.section
  // The line the sentence starts on is not a heading over it: only the lines before it are.
  for (const line of lines.slice(0, -1)) {
    if (FENCE.test(line)) code = !code
    else if (!code) {
      const heading = HEADING.exec(line)?.[1]
      const name = heading === undefined ? '' : sectionName(heading)
      if (name !== '') section = name
    }
  }
  return {
    line: source.line + lines.length - 1,
    ...(section === undefined ? {} : { section }),
  }
}
