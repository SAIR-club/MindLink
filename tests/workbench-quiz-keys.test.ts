import { describe, expect, it } from 'vitest'
import { optionForKey, sendsAnswer } from '../apps/workbench/web/src/quizKeys.js'

/** What a key means inside a practice question: Enter sends, a number or letter picks, an input method is left alone. */

const press = (key: string, more: Partial<Parameters<typeof sendsAnswer>[0]> = {}) => ({
  key,
  shiftKey: false,
  ...more,
})

describe('keys in a practice question', () => {
  it('sends on Enter and keeps Shift+Enter for a newline', () => {
    expect(sendsAnswer(press('Enter'))).toBe(true)
    expect(sendsAnswer(press('Enter', { shiftKey: true }))).toBe(false)
    expect(sendsAnswer(press('Enter', { ctrlKey: true }))).toBe(false)
    expect(sendsAnswer(press('a'))).toBe(false)
  })

  it('never sends the Enter that ends a word an input method is composing', () => {
    expect(sendsAnswer(press('Enter', { isComposing: true }))).toBe(false)
    expect(sendsAnswer(press('Enter', { keyCode: 229 }))).toBe(false)
    expect(optionForKey(press('1', { isComposing: true }), 4)).toBeUndefined()
    expect(optionForKey(press('Process', { keyCode: 229 }), 4)).toBeUndefined()
  })

  it('picks an option by number or letter, within the options there are', () => {
    expect(optionForKey(press('1'), 4)).toBe(0)
    expect(optionForKey(press('4'), 4)).toBe(3)
    expect(optionForKey(press('a'), 4)).toBe(0)
    expect(optionForKey(press('D', { shiftKey: true }), 4)).toBe(3)
    expect(optionForKey(press('5'), 4)).toBeUndefined()
    expect(optionForKey(press('e'), 4)).toBeUndefined()
    expect(optionForKey(press('0'), 4)).toBeUndefined()
  })

  it('leaves shortcuts with a modifier and named keys alone', () => {
    expect(optionForKey(press('a', { ctrlKey: true }), 4)).toBeUndefined()
    expect(optionForKey(press('1', { metaKey: true }), 4)).toBeUndefined()
    expect(optionForKey(press('Enter'), 4)).toBeUndefined()
    expect(optionForKey(press('ArrowDown'), 4)).toBeUndefined()
  })
})
