import { excerptOf, proseSentences } from '@mindlink/workbench'
import { describe, expect, it } from 'vitest'

/**
 * Reviewing lecture slides for an exam: a page per slide, a title on each, short points, a formula or a figure on a
 * page of its own. The title names a slide and says nothing; a question names the page it is about; a point picked off
 * a slide is short enough that the person's own words hold all of it.
 */

const ATTENTION = [
  '第 2 讲 注意力机制',
  '本讲内容\n• 一、注意力评分函数\n• 二、多头注意力',
  '加性注意力\n• 当查询和键是不同长度的矢量时，可以使用加性注意力作为评分函数。',
  '加性注意力\n• $$a(\\mathbf q, \\mathbf k) = \\mathbf w_v^\\top \\tanh(\\mathbf W_q\\mathbf q + \\mathbf W_k \\mathbf k)$$',
  '加性注意力\n• 其中可学习的参数是查询的投影、键的投影和一个向量。',
  '多头注意力\n• 这种设计被称为多头注意力（multihead attention）。\n• 对于h个注意力汇聚输出，每一个注意力汇聚都被称作一个头（head）。\n• 每个头的输出拼接后再经过一个全连接层。',
  '多头注意力\n图 2 多头注意力：多个头连结然后线性变换',
]
describe('a slide title', () => {
  const slide = ATTENTION[5]!

  it('is not a sentence of the slide', () => {
    expect(proseSentences(slide)).toEqual([
      '• 这种设计被称为多头注意力（multihead attention）。',
      '• 对于h个注意力汇聚输出，每一个注意力汇聚都被称作一个头（head）。',
      '• 每个头的输出拼接后再经过一个全连接层。',
    ])
  })

  it('is not what a passage shows for a question in its words', () => {
    const shown = excerptOf(
      '困惑度（Perplexity）\n• 困惑度是下一个词元的平均交叉熵的指数。',
      { about: '困惑度是怎么定义的' },
      { math: 'text', neighbours: 'none' },
    )
    expect(shown?.text).toBe('困惑度是下一个词元的平均交叉熵的指数。')
  })

  it('does not run on into the caption under it', () => {
    expect(proseSentences(ATTENTION[6]!)).toEqual(['图 2 多头注意力：多个头连结然后线性变换'])
  })

  it('stays when it is all the passage has, or is a line of prose', () => {
    expect(proseSentences('第一部分 注意力评分函数')).toEqual(['第一部分 注意力评分函数'])
    // A wrapped line of a paragraph runs on into the next line, as before.
    expect(proseSentences('注意力机制通过查询和键\n计算权重，再加权求和。')).toEqual([
      '注意力机制通过查询和键计算权重，再加权求和。',
    ])
  })
})
