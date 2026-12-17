import { citationsOf, relevant, type Citation } from './answer.js'
import { excerptOf, type Excerpt } from './excerpt.js'
import type { SearchHit } from './materials.js'
import { counterparts } from './terms.js'

/** A passage found for a question no model answered, with the sentences of it nearest the question. */
export interface FoundPassage extends Citation {
  /** One or two sentences of `quote` (a formula they introduce included), as offsets into it and their words. */
  readonly focus?: Excerpt
}

/** Passages kept for a question no model answered; the page shows the first few and the rest on request. */
const NO_MODEL_PASSAGES = 5

/**
 * What the person reads when no model answers: the passages that clear the bar, in the search's order, each with the
 * sentences of it nearest the question, so the place the book explains it shows without reading the whole passage.
 * The words are the material's own (its markup off); nothing is written. A passage whose sentences another one
 * already shows (two overlapping passages of one material) is left out.
 *
 * The order stays the search's: on 34 Chinese and 30 English questions over eight chapters of a Chinese textbook,
 * reordering by how much of the question the shown sentences hold, or by a "because" in them for a why-question, put
 * the right passage first no more often and sometimes less.
 */
export function noModelPassages(
  question: string,
  hits: readonly SearchHit[],
): readonly FoundPassage[] {
  // An English question over a Chinese book: its terms' Chinese spellings find the sentence that writes them.
  const about = [question, ...counterparts(question).flatMap((found) => found.chinese)].join(' ')
  const kept: { hit: SearchHit; focus: Excerpt | undefined }[] = []
  for (const hit of relevant(hits)) {
    const focus = excerptOf(hit.chunk.text, { about }, { math: 'text', neighbours: 'one' })
    const from = hit.chunk.start + (focus?.start ?? 0)
    const to = hit.chunk.start + (focus?.end ?? 0)
    const shownAlready = kept.some(
      (other) =>
        focus !== undefined &&
        other.focus !== undefined &&
        (other.focus.text === focus.text ||
          (other.hit.material.id === hit.material.id &&
            other.hit.chunk.start + other.focus.start < to &&
            from < other.hit.chunk.start + other.focus.end)),
    )
    if (!shownAlready) kept.push({ hit, focus })
    if (kept.length >= NO_MODEL_PASSAGES) break
  }
  return citationsOf(kept.map(({ hit }) => hit)).map((citation, index) => {
    const focus = kept[index]?.focus
    return focus === undefined ? citation : { ...citation, focus }
  })
}
