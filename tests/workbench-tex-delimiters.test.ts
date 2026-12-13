import { describe, expect, it } from 'vitest'
import { texDelimiters } from '../apps/workbench/web/src/texDelimiters.js'

describe('texDelimiters', () => {
  it('rewrites inline \\( \\) as dollar math', () => {
    expect(texDelimiters('矩阵 \\(A^T\\) 的秩')).toBe('矩阵 $A^T$ 的秩')
  })

  it('keeps a display formula on its own lines as a block', () => {
    expect(texDelimiters('如下：\n\\[\n  x^2 + y^2 = 1\n\\]\n完。')).toBe(
      '如下：\n$$\nx^2 + y^2 = 1\n$$\n完。',
    )
    expect(texDelimiters('  \\[ a = b \\]')).toBe('  $$\n  a = b\n  $$')
  })

  it('writes a display formula inside a sentence as inline double dollars', () => {
    expect(texDelimiters('即 \\[a=b\\] 成立')).toBe('即 $$a=b$$ 成立')
  })

  it('leaves code spans and fenced code alone', () => {
    expect(texDelimiters('用 `\\(x\\)` 写公式')).toBe('用 `\\(x\\)` 写公式')
    const fenced = '```tex\n\\(x\\) and \\[y\\]\n```\n之后 \\(z\\)'
    expect(texDelimiters(fenced)).toBe('```tex\n\\(x\\) and \\[y\\]\n```\n之后 $z$')
  })

  it('leaves text without TeX delimiters unchanged', () => {
    const plain = '已有 $a$ 和 $$b$$，还有 [链接](https://example.com)'
    expect(texDelimiters(plain)).toBe(plain)
  })
})
