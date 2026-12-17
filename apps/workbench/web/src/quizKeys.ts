/** What a key press inside a practice question means. Pure, so it can be checked without a page. */

export interface KeyPress {
  readonly key: string
  readonly shiftKey: boolean
  readonly ctrlKey?: boolean
  readonly metaKey?: boolean
  readonly altKey?: boolean
  /** True while an input method (Chinese, Japanese…) is still composing a word. */
  readonly isComposing?: boolean
  /** 229 is what some browsers report for a key the input method took, without setting isComposing. */
  readonly keyCode?: number
}

/** A key an input method is still handling: never an answer, never a choice. */
export const composing = (press: KeyPress): boolean =>
  press.isComposing === true || press.keyCode === 229

/** Enter sends an answer; Shift+Enter keeps the newline, and Enter that ends a composed word sends nothing. */
export const sendsAnswer = (press: KeyPress): boolean =>
  press.key === 'Enter' &&
  !press.shiftKey &&
  press.ctrlKey !== true &&
  press.metaKey !== true &&
  press.altKey !== true &&
  !composing(press)

/** The option a plain key picks among `count`: 1 picks the first, as does A or a. Anything else picks none. */
export const optionForKey = (press: KeyPress, count: number): number | undefined => {
  if (composing(press) || press.ctrlKey === true || press.metaKey === true || press.altKey === true)
    return undefined
  if (press.key.length !== 1) return undefined
  const digit = '123456789'.indexOf(press.key)
  const letter = 'abcdefghi'.indexOf(press.key.toLowerCase())
  const at = digit >= 0 ? digit : letter
  return at >= 0 && at < count ? at : undefined
}
