import { tokenize, type ModelClient, type ModelMessage, type ModelReply } from '@mindlink/workbench'

/** Models that think aloud put it in these tags. It is not the answer. */
const SENTENCE = /[^。！？.!?\n]+[。！？.!?]?/g

/**
 * Answers by quoting the numbered excerpts it was given: no language model, no network.
 *
 * Test fixture only. The workbench itself has no simulated model: without a configured model its calls fail and the
 * page says so.
 */
export class SimulatedModel implements ModelClient {
  readonly name = 'simulated'
  readonly simulated = true

  complete(messages: readonly ModelMessage[]): Promise<ModelReply> {
    const last = messages.at(-1)?.content ?? ''
    const question = /<question>([\s\S]*?)<\/question>/.exec(last)?.[1] ?? ''
    const wanted = new Set(tokenize(question))
    const picks: { readonly n: string; readonly sentence: string; readonly hits: number }[] = []
    for (const match of last.matchAll(/<excerpt n="(\d+)"[^>]*>([\s\S]*?)<\/excerpt>/g)) {
      let best = { sentence: '', hits: 0 }
      for (const sentence of (match[2] ?? '').match(SENTENCE) ?? []) {
        // A heading repeats the question's words and answers nothing.
        if (sentence.trimStart().startsWith('#')) continue
        const hits = new Set(tokenize(sentence).filter((token) => wanted.has(token))).size
        if (hits > best.hits) best = { sentence: sentence.trim(), hits }
      }
      if (best.hits > 0) picks.push({ n: match[1] ?? '', ...best })
    }
    if (picks.length === 0) return Promise.resolve({ text: '[证据不足]' })
    const lines = picks
      .sort((left, right) => right.hits - left.hits)
      .slice(0, 2)
      .map(({ n, sentence }) => `${sentence}[${n}]`)
    return Promise.resolve({ text: lines.join('\n') })
  }
}
