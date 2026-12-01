import { describe, expect, it } from 'vitest'
import { CLOSE, OPEN, plainText, withPassage } from '../apps/workbench/web/src/markdownText.js'

/** Where a cited passage is written into a note before it renders, and the words shown where only plain text fits. */

const bounds = (text: string): string => text.slice(text.indexOf(OPEN) + 1, text.indexOf(CLOSE))

describe('the passage a citation points at, written into the note', () => {
  it('surrounds exactly the cited characters', () => {
    const note = '# 位置编码\n\n位置编码把序列的顺序告诉模型。注意力机制本身不看顺序。'
    const start = note.indexOf('位置编码把')
    const end = note.indexOf('。') + 1
    const written = withPassage(note, start, end)
    expect(bounds(written)).toBe('位置编码把序列的顺序告诉模型。')
    expect(written.replaceAll(OPEN, '').replaceAll(CLOSE, '')).toBe(note)
  })

  it('never opens or closes inside a formula, so the formula still renders', () => {
    const note = '由于 $V^TV = I$，中间抵消。'
    const written = withPassage(note, note.indexOf('V = I'), note.indexOf('中间'))
    expect(bounds(written)).toBe('$V^TV = I$，')
  })

  it('takes a display formula or a code block whole', () => {
    const note = '前文\n\n$$\nXX^T = U\\Sigma U^T\n$$\n\n```c\nint x = 1;\n```\n后文'
    const inFormula = withPassage(note, note.indexOf('U\\Sigma'), note.indexOf('U^T\n'))
    expect(bounds(inFormula)).toBe('$$\nXX^T = U\\Sigma U^T\n$$')
    const inCode = withPassage(note, note.indexOf('x = 1'), note.indexOf('后文'))
    expect(bounds(inCode)).toBe('```c\nint x = 1;\n```\n')
  })

  it('keeps a range that runs past the end inside the note', () => {
    const written = withPassage('短句。', 1, 99)
    expect(bounds(written)).toBe('句。')
  })
})

describe('plain text for labels and tooltips', () => {
  it('drops emphasis and code marks', () => {
    expect(plainText('**关键点**：用 `lw` 读内存')).toBe('关键点：用 lw 读内存')
  })

  it('reads common formulas as characters', () => {
    expect(plainText('推导一：从 $AA^T$ 构造 $U$')).toBe('推导一：从 AAᵀ 构造 U')
    expect(plainText('$\\lambda \\le \\infty$，且 $A^{-1}$ 存在')).toBe('λ ≤ ∞，且 A⁻¹ 存在')
    expect(plainText('$\\nabla_X \\text{tr}(AXB)$')).toBe('∇_X tr(AXB)')
  })
})
