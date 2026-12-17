import { rename } from 'node:fs/promises'

/** The errors Windows gives while another program (an antivirus, the search indexer, an editor) holds the target. */
const HELD = new Set(['EPERM', 'EACCES', 'EBUSY'])

export interface ReplaceFileOptions {
  /** `process.platform`; only Windows is retried, where these errors pass. Elsewhere they last, so they fail at once. */
  readonly platform?: NodeJS.Platform
  /** How many tries in all. */
  readonly attempts?: number
  /** The wait before the first retry, doubled after each. */
  readonly delayMs?: number
  readonly rename?: (from: string, to: string) => Promise<void>
}

/**
 * Moves a fully written temporary file over `to`, so a reader sees the old file or the new one, never half of one.
 * On Windows a rename over a file that another program has open fails for a moment with EPERM, EACCES or EBUSY, so
 * it is tried again for about two seconds in all before the error is passed on.
 */
export async function replaceFile(
  from: string,
  to: string,
  options: ReplaceFileOptions = {},
): Promise<void> {
  const platform = options.platform ?? process.platform
  const attempts = platform === 'win32' ? (options.attempts ?? 8) : 1
  const move = options.rename ?? rename
  let wait = options.delayMs ?? 15
  for (let attempt = 1; ; attempt += 1) {
    try {
      await move(from, to)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (attempt >= attempts || code === undefined || !HELD.has(code)) throw error
      await new Promise((resolve) => setTimeout(resolve, wait))
      wait *= 2
    }
  }
}
