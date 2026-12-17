import { rmSync } from 'node:fs'
import { rm } from 'node:fs/promises'

/**
 * Removing a test's temporary folder. On Windows a file that is still open (a graph or index a service has only just
 * closed, a write that is finishing) makes the removal fail with EBUSY or EPERM for a moment; it is tried again for
 * about two seconds. Linux removes it at once.
 */
const RETRY = { recursive: true, force: true, maxRetries: 10, retryDelay: 200 } as const

export async function removeDir(path: string): Promise<void> {
  await rm(path, RETRY)
}

export function removeDirSync(path: string): void {
  rmSync(path, RETRY)
}
