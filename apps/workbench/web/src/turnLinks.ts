import { createContext } from 'react'
import type { HeldNode } from './api.js'

/**
 * What every page shares with a conversation's turns, kept apart from the turns themselves so a page that only
 * needs these does not load the Markdown renderer.
 */

export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : '出了点问题。请重试。'

/** What a turn needs to reach the understanding drawn from it, and to go the other way. */
export interface TurnLinks {
  readonly nodes: readonly HeldNode[]
  /** The turn a node's page sent the person back to. */
  readonly focused: string | undefined
  readonly openNode: (node: string) => void
  /** Opens an item the person holds in another of their spaces. */
  readonly openElsewhere: (space: string, node: string) => void
  /** What to call whoever wrote something. */
  readonly nameOf: (actor: string) => string
  readonly refreshNames: () => Promise<void>
  readonly openPublication: (publication: string) => void
  /** Whether this service allows publishing at all. */
  readonly sharing: boolean
  readonly offer: (thread: string, turn: string) => Promise<string | undefined>
  /**
   * Opens a new line of the conversation on show from one of its turns. Absent where no branch can start: a plan,
   * an archived space, or while a question is still being answered.
   */
  readonly fork?: ((turn: string) => Promise<void>) | undefined
  /** Puts a learner's own words back into the composer for an edited resend. */
  readonly edit?: ((turn: string, text: string) => void) | undefined
}

export const Links = createContext<TurnLinks>({
  nodes: [],
  focused: undefined,
  openNode: () => undefined,
  openElsewhere: () => undefined,
  nameOf: () => '另一位用户',
  refreshNames: () => Promise.resolve(),
  openPublication: () => undefined,
  sharing: false,
  offer: () => Promise.resolve(undefined),
})
