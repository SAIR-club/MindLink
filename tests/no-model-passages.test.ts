import { noModelPassages, type SearchHit } from '@mindlink/workbench'
import { describe, expect, it } from 'vitest'

/**
 * What the person reads when no model answers: the passages in the search's order, best first, each with the
 * sentences of it nearest the question, in the material's own words.
 */

const hit = (
  text: string,
  options: { material?: string; start?: number; score?: number; coverage?: number } = {},
): SearchHit =>
  ({
    material: { id: options.material ?? 'm', title: '笔记', version: 1 },
    chunk: {
      index: 0,
      start: options.start ?? 0,
      end: (options.start ?? 0) + text.length,
      text,
      line: 1,
    },
    score: options.score ?? 1,
    coverage: options.coverage ?? 1,
  }) as SearchHit

const ADAM = [
  '# Adam',
  '',
  'Adam算法的关键组成部分之一是：它使用指数加权移动平均值来估算梯度的动量和二次矩。',
  '常见的设置是两个超参数都接近1。',
  '在估计动量和二次矩时，Adam算法使用偏差校正来调整缓慢的启动速度。',
  '最后，我们用这个更新规则训练模型。',
].join('\n')

describe('passages found without a model', () => {
  it('keeps the search order, best first, numbered from one', () => {
    const passages = noModelPassages('位置编码有什么用', [
      hit('位置编码把序列的顺序告诉模型。', { material: 'a', score: 3 }),
      hit('注意力让词元彼此关联，位置编码补上顺序。', { material: 'b', score: 2 }),
    ])
    expect(passages.map((passage) => passage.materialId)).toEqual(['a', 'b'])
    expect(passages.map((passage) => passage.n)).toEqual([1, 2])
  })

  it('focuses on the sentence that bears on the question, in the material’s own words', () => {
    const [passage] = noModelPassages('Adam 为什么要做偏差校正', [hit(ADAM)])
    expect(passage?.quote).toBe(ADAM)
    expect(passage?.focus?.text).toContain('Adam算法使用偏差校正来调整缓慢的启动速度。')
    expect(passage?.focus?.text).not.toContain('最后，我们用这个更新规则训练模型')
    // Offsets into the quote, so the page can show where it sits and the whole passage.
    expect(ADAM.slice(passage!.focus!.start, passage!.focus!.end)).toContain('偏差校正')
    expect(passage!.focus!.text.length).toBeLessThan(ADAM.length)
  })

  it('finds the sentence for an English question in a Chinese book by its terms’ Chinese spelling', () => {
    const [passage] = noModelPassages('why does Adam need bias correction', [hit(ADAM)])
    expect(passage?.focus?.text).toContain('偏差校正')
  })

  it('leaves out a passage whose sentences an earlier one already shows', () => {
    const sentence = '在估计动量和二次矩时，Adam算法使用偏差校正来调整缓慢的启动速度。'
    const passages = noModelPassages('Adam 为什么要做偏差校正', [
      hit(`前面的话。${sentence}`, { start: 0 }),
      hit(sentence, { start: 5 }),
      hit('另一章也讲到偏差校正：它修正初始的偏差。', { material: 'other' }),
    ])
    expect(passages.map((passage) => passage.materialId)).toEqual(['m', 'other'])
  })

  it('keeps at most five, and none that does not clear the bar', () => {
    const many = Array.from({ length: 8 }, (_, index) =>
      hit(`第${index}段讲位置编码。`, { material: `m${index}` }),
    )
    expect(noModelPassages('位置编码', many)).toHaveLength(5)
    expect(noModelPassages('位置编码', [hit('无关的话。', { coverage: 0 })])).toEqual([])
  })
})
