import {
  stoppedFailure,
  tokenize,
  type CompletionOptions,
  type ModelClient,
  type ModelMessage,
  type ModelReply,
} from '@mindlink/workbench'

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
  /** How many calls were cancelled through their signal while still writing. */
  aborts = 0
  /** How many calls were made. */
  calls = 0
  /** What was said into a call while it was writing, by steering or following up. */
  readonly heard: string[] = []

  /**
   * `chunkMs` writes the reply a few characters at a time, like a slow real model, and honours the call's signal.
   * `rewrite` changes the reply before it is written, for a reply that cites a passage it was never offered.
   */
  constructor(
    private readonly pace: {
      readonly chunkMs?: number
      readonly rewrite?: (reply: string) => string
    } = {},
  ) {}

  async complete(
    messages: readonly ModelMessage[],
    options?: CompletionOptions,
  ): Promise<ModelReply> {
    this.calls += 1
    options?.onAgent?.({
      steer: (said) => void this.heard.push(said),
      followUp: (said) => void this.heard.push(said),
      abort: () => undefined,
    })
    const text = (this.pace.rewrite ?? ((reply: string) => reply))(this.reply(messages))
    const chunkMs = this.pace.chunkMs
    if (chunkMs === undefined) return { text }
    const signal = options?.signal
    let soFar = ''
    for (const chunk of text.match(/[\s\S]{1,3}/gu) ?? []) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', abort)
          resolve()
        }, chunkMs)
        const abort = (): void => {
          clearTimeout(timer)
          this.aborts += 1
          reject(stoppedFailure())
        }
        if (signal?.aborted === true) abort()
        else signal?.addEventListener('abort', abort, { once: true })
      })
      soFar += chunk
      options?.onText?.(soFar)
    }
    return { text }
  }

  private reply(messages: readonly ModelMessage[]): string {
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
    if (picks.length === 0) return '[证据不足]'
    const lines = picks
      .sort((left, right) => right.hits - left.hits)
      .slice(0, 2)
      .map(({ n, sentence }) => `${sentence}[${n}]`)
    return lines.join('\n')
  }
}
