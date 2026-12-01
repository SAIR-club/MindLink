/**
 * A small in-memory bridge between a model call that is still running and the page that wants to show it.
 *
 * pi-agent-core emits text and tool updates as they happen. A route that answers over JSON cannot keep the
 * connection open, so it records the latest state here and the page reads it while the request is in flight. The
 * entry disappears when the request finishes or after a short idle period.
 */

export const PROGRESS_ID = /^[A-Za-z0-9_-]{8,64}$/
const PROGRESS_TTL_MS = 120_000

export interface ProgressEntry {
  text: string
  tool?: string
}

interface Held {
  readonly entry: ProgressEntry
  readonly expiry: ReturnType<typeof setTimeout>
}

export class Progress {
  readonly #held = new Map<string, Held>()

  /** Starts a new entry unless this actor already has one under the same id. */
  start(actor: string, id: string): ProgressEntry | undefined {
    const key = `${actor}:${id}`
    if (this.#held.has(key)) return undefined
    const entry: ProgressEntry = { text: '' }
    const expiry = setTimeout(() => this.#held.delete(key), PROGRESS_TTL_MS)
    expiry.unref()
    this.#held.set(key, { entry, expiry })
    return entry
  }

  get(actor: string, id: string): ProgressEntry | undefined {
    return this.#held.get(`${actor}:${id}`)?.entry
  }

  finish(actor: string, id: string): void {
    const key = `${actor}:${id}`
    const held = this.#held.get(key)
    if (held === undefined) return
    clearTimeout(held.expiry)
    this.#held.delete(key)
  }
}
