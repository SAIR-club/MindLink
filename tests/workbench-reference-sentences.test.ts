import { clozeIn, plainMarkup, wholeSentence } from '@mindlink/workbench'
import { describe, expect, it } from 'vitest'

/**
 * A sentence whose figure, table or section reference is taken out still reads whole: the reference reads as what it
 * named, an empty clause it leaves goes, and a sentence left without its subject is never asked from.
 */

describe('a figure reference taken out of a sentence', () => {
  it('reads as the figure, the table or the section it named, in a Chinese sentence', () => {
    expect(plainMarkup('如 :numref:`fig_attention` 所示，注意力对值加权。')).toBe(
      '如图所示，注意力对值加权。',
    )
    expect(plainMarkup('在 :numref:`sec_text` 中，我们了解了词元。')).toBe(
      '在前文中，我们了解了词元。',
    )
    expect(plainMarkup('如 :eqref:`eq_additive` 所示。')).toBe('如公式所示。')
    expect(plainMarkup('As :numref:`fig_x` shows, it works.')).toBe('As shows, it works.')
    // A word asked for twice keeps both blanks whole.
    expect(plainMarkup('对于h个____输出，每一个____都被称作一个头。')).toBe(
      '对于h个____输出，每一个____都被称作一个头。',
    )
    expect(plainMarkup('这是__加粗__的词。')).toBe('这是加粗的词。')
  })

  it('is never asked from without its subject, and an empty leading clause goes', () => {
    expect(wholeSentence('展示了使用全连接层来实现可学习的线性变换的多头注意力。')).toBeUndefined()
    expect(wholeSentence('所示，卷积神经网络是分层的。')).toBe('卷积神经网络是分层的。')
    expect(wholeSentence('在中，我们了解了如何将文本映射为词元。')).toBe(
      '我们了解了如何将文本映射为词元。',
    )
    expect(wholeSentence('多头注意力展示了不同的子空间。')).toBe('多头注意力展示了不同的子空间。')

    const citation = (quote: string) => ({
      n: 1,
      materialId: 'm',
      title: '第 2 讲 注意力机制',
      materialVersion: 1,
      start: 0,
      end: quote.length,
      line: 1,
      quote,
    })
    const slide =
      '多头注意力\n• 展示了使用全连接层来实现可学习的线性变换的多头注意力。\n• 每个头用独立的线性投影得到查询、键和值。'
    const question = clozeIn('多头注意力', [citation(slide)])
    expect(question?.prompt).not.toMatch(/^填空：展示了/u)
    expect(question?.prompt).toContain('每个头')
    const dangling = '卷积\n• 所示，卷积神经网络是分层的，因此顺序操作很少。'
    expect(clozeIn('分层', [citation(dangling)])?.prompt).toBe(
      '填空：____是分层的，因此顺序操作很少。',
    )
  })
})
