import { api } from './api.js'

/**
 * One branch action: create the new line, move the person onto it, then refresh the shelf. Navigation is immediate
 * because a stale session list must never keep someone on the line they just left.
 */
export async function forkAndOpen(
  space: string,
  thread: string,
  turn: string,
  open: (thread: string) => void,
  listed?: (sessions: Awaited<ReturnType<typeof api.sessions>>['sessions']) => void,
): Promise<string> {
  const { session } = await api.fork(space, thread, turn)
  open(session.id)
  if (listed !== undefined) {
    void api
      .sessions(space)
      .then((found) => listed(found.sessions))
      .catch(() => undefined)
  }
  return session.id
}
