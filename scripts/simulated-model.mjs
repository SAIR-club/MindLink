import { tokenize } from '../apps/workbench/dist/index.js'

/** See `tests/simulated-model.ts`: a canned-answer fixture for the evaluation harness only. */
const SENTENCE = /[^。！？.!?\n]+[。！？.!?]?/g

export class SimulatedModel {
  name = 'simulated'
  simulated = true

  complete(messages) {
    const last = messages.at(-1)?.content ?? ''
    const question = /<question>([\s\S]*?)<\/question>/.exec(last)?.[1] ?? ''
    const wanted = new Set(tokenize(question))
    const picks = []
    for (const match of last.matchAll(/<excerpt n="(\d+)"[^>]*>([\s\S]*?)<\/excerpt>/g)) {
      let best = { sentence: '', hits: 0 }
      for (const sentence of (match[2] ?? '').match(SENTENCE) ?? []) {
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
