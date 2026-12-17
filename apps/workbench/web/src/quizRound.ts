import type { Citation, QuizResult } from './api.js'

/** What became of one question of a round. Pure, so the end of a round can be checked without a page. */
export interface RoundEntry {
  readonly label: string
  /** Undefined when the person skipped the question. */
  readonly result?: QuizResult
  /** The person said the question itself was wrong: it counts nowhere. */
  readonly disputed?: boolean
}

export interface RoundMiss {
  readonly label: string
  readonly how: 'wrong' | 'partial'
  readonly source?: Citation
}

export interface RoundSummary {
  readonly answered: number
  readonly skipped: number
  readonly disputed: number
  /** Wrong or partly right, in the order asked, each with the passage to read again when there is one. */
  readonly missed: readonly RoundMiss[]
}

const missOf = (result: QuizResult): RoundMiss['how'] | undefined =>
  result.estimate === 'partial'
    ? 'partial'
    : result.correct === false || result.estimate === 'wrong'
      ? 'wrong'
      : undefined

export function roundSummary(entries: readonly RoundEntry[]): RoundSummary {
  const missed: RoundMiss[] = []
  let answered = 0
  let disputed = 0
  for (const { label, result, disputed: set } of entries) {
    if (result === undefined) continue
    answered += 1
    if (set === true) {
      disputed += 1
      continue
    }
    const how = missOf(result)
    if (how === undefined) continue
    missed.push({ label, how, ...(result.source === undefined ? {} : { source: result.source }) })
  }
  return { answered, skipped: entries.length - answered, disputed, missed }
}

/** The one line that ends a round: counts only, no score. */
export function roundLine(summary: RoundSummary): string {
  if (summary.answered === 0) return '这一轮没有作答。'
  const skipped = summary.skipped === 0 ? '' : `，跳过 ${summary.skipped} 题`
  const disputed = summary.disputed === 0 ? '' : `，${summary.disputed} 题你标了有问题，不计入`
  const missed =
    summary.missed.length === 0
      ? '没有答错或只对一部分的题。'
      : `答错或只对一部分的有 ${summary.missed.length} 题：`
  return `这一轮答了 ${summary.answered} 题${skipped}${disputed}。${missed}`
}
