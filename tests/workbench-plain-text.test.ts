import { describe, expect, it } from 'vitest'
import { plainText } from '../apps/workbench/web/src/plainText.js'

/** The words shown where only plain text fits, such as an option in a list or a tooltip. */

describe('plain text for labels and tooltips', () => {
  it('drops emphasis and code marks', () => {
    expect(plainText('**关键点**：用 `lw` 读内存')).toBe('关键点：用 lw 读内存')
  })

  it('reads common formulas as characters', () => {
    expect(plainText('推导一：从 $AA^T$ 构造 $U$')).toBe('推导一：从 AAᵀ 构造 U')
    expect(plainText('$\\lambda \\le \\infty$，且 $A^{-1}$ 存在')).toBe('λ ≤ ∞，且 A⁻¹ 存在')
    expect(plainText('$\\nabla_X \\text{tr}(AXB)$')).toBe('∇_X tr(AXB)')
  })

  it('reads formulas a model wrote with \\( \\) as well', () => {
    expect(plainText('特征值 \\(\\lambda\\) 满足 \\[\\lambda \\ge 0\\]')).toBe(
      '特征值 λ 满足 λ ≥ 0',
    )
  })

  it('leaves plain words alone', () => {
    expect(plainText('注意力机制本身不看顺序')).toBe('注意力机制本身不看顺序')
  })
})
