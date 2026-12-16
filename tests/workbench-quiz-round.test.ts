import { describe, expect, it } from 'vitest'
import type { Citation } from '../apps/workbench/web/src/api.js'
import { roundLine, roundSummary } from '../apps/workbench/web/src/quizRound.js'

const source: Citation = {
  n: 1,
  materialId: 'm',
  title: '笔记.md',
  materialVersion: 1,
  start: 0,
  end: 10,
  line: 3,
  quote: '注意力用查询和键的点积。',
}

describe('the end of a quiz round', () => {
  it('counts answers and lists what went wrong or partly right, in order, with the passage', () => {
    const summary = roundSummary([
      { label: '点积', result: { correct: false, source } },
      { label: '多头', result: { correct: true } },
      { label: '缩放', result: { estimate: 'partial', source } },
      { label: '掩码' },
      { label: '残差', result: { estimate: 'wrong' } },
    ])
    expect(summary).toEqual({
      answered: 4,
      skipped: 1,
      disputed: 0,
      missed: [
        { label: '点积', how: 'wrong', source },
        { label: '缩放', how: 'partial', source },
        { label: '残差', how: 'wrong' },
      ],
    })
    expect(roundLine(summary)).toBe('这一轮答了 4 题，跳过 1 题。答错或只对一部分的有 3 题：')
  })

  it('leaves out a question the person marked as wrong', () => {
    const summary = roundSummary([
      { label: '点积', result: { correct: false, source }, disputed: true },
      { label: '多头', result: { estimate: 'correct' } },
    ])
    expect(summary.missed).toEqual([])
    expect(roundLine(summary)).toBe(
      '这一轮答了 2 题，1 题你标了有问题，不计入。没有答错或只对一部分的题。',
    )
  })

  it('says plainly when nothing was answered, with no score anywhere', () => {
    const summary = roundSummary([{ label: '点积' }, { label: '多头' }])
    expect(summary).toMatchObject({ answered: 0, skipped: 2, missed: [] })
    expect(roundLine(summary)).toBe('这一轮没有作答。')
    for (const line of [roundLine(summary), roundLine(roundSummary([]))]) {
      expect(line).not.toMatch(/分|%|连续|太棒|继续/u)
    }
  })
})
