import {
  useRef,
  type TouchEvent as ReactTouchEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react'
import type { LineChip } from './lines.js'

/** The way a horizontal gesture moved through the lines: left goes forward, right goes back. */
export type LineMove = 'next' | 'previous'

const MIN_SWIPE = 56
const MIN_WHEEL = 60
/** A pause this long starts a new trackpad gesture rather than adding to the last one. */
const WHEEL_GAP_MS = 240
/** After one switch, ignore the rest of the momentum so a single flick cannot skip several lines. */
const WHEEL_COOLDOWN_MS = 320

export interface LineSwipeHandlers {
  readonly onTouchStart: (event: ReactTouchEvent) => void
  readonly onTouchEnd: (event: ReactTouchEvent) => void
  readonly onWheel: (event: ReactWheelEvent) => void
}

/**
 * One gesture vocabulary for changing lines, shared by the conversation and the understanding layer.
 *
 * A horizontal swipe or trackpad gesture moves to the next or previous line in the branch strip. Vertical
 * scrolling stays with the page, and a small horizontal wobble stays with the browser's own scrolling.
 */
export function useLineSwipe(
  chips: readonly LineChip[],
  onOpen: (thread: string, move: LineMove) => void,
): LineSwipeHandlers {
  const touch = useRef<{ readonly x: number; readonly y: number } | undefined>(undefined)
  const wheel = useRef(0)
  const wheelAt = useRef(0)
  const until = useRef(0)
  const latest = useRef({ chips, onOpen })
  latest.current = { chips, onOpen }

  const move = (direction: 1 | -1): void => {
    const active = latest.current.chips.findIndex((chip) => chip.active)
    if (active < 0) return
    const chip = latest.current.chips[active + direction]
    if (chip !== undefined) {
      latest.current.onOpen(chip.id, direction > 0 ? 'next' : 'previous')
    }
  }

  const onTouchStart = (event: ReactTouchEvent): void => {
    const started = event.touches[0]
    if (started !== undefined) touch.current = { x: started.clientX, y: started.clientY }
  }

  const onTouchEnd = (event: ReactTouchEvent): void => {
    const started = touch.current
    touch.current = undefined
    const ended = event.changedTouches[0]
    if (started === undefined || ended === undefined) return
    const dx = ended.clientX - started.x
    const dy = ended.clientY - started.y
    if (Math.abs(dx) < MIN_SWIPE || Math.abs(dx) < Math.abs(dy) * 1.4) return
    move(dx < 0 ? 1 : -1)
  }

  const onWheel = (event: ReactWheelEvent): void => {
    if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) {
      wheel.current = 0
      wheelAt.current = 0
      return
    }
    const now = Date.now()
    if (now < until.current) return
    if (now - wheelAt.current > WHEEL_GAP_MS) wheel.current = 0
    wheelAt.current = now
    wheel.current += event.deltaX
    if (Math.abs(wheel.current) < MIN_WHEEL) return
    const direction = wheel.current > 0 ? 1 : -1
    wheel.current = 0
    until.current = now + WHEEL_COOLDOWN_MS
    move(direction)
  }

  return { onTouchStart, onTouchEnd, onWheel }
}
