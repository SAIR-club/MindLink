import {
  checkAnswer,
  clozeIn,
  glossaryIn,
  quizOrder,
  readAgain,
  spellingsOf,
  standingOf,
  type Citation,
  type Question,
  type QuizAttempt,
} from '@mindlink/workbench'
import { describe, expect, it } from 'vitest'

/**
 * A fill-in question is only worth answering when its blank is a word of the material worth recalling: a term, not
 * the grammar around it, and not a word the rest of the question already gives away.
 */

const citation = (quote: string, n = 1): Citation => ({
  n,
  materialId: 'mat_1',
  title: '笔记',
  materialVersion: 1,
  start: 0,
  end: quote.length,
  line: 1,
  quote,
})

const blankOf = (focus: string, ...quotes: string[]): string | undefined =>
  clozeIn(
    focus,
    quotes.map((quote, index) => citation(quote, index + 1)),
  )?.answer as string | undefined

describe('the word a blank lands on', () => {
  it('is a glossary term rather than the words around it', () => {
    // Before: `____利用交叉熵损失…` blanked `然后`, and `我们可以____计算…` blanked `通过`.
    expect(blankOf('训练循环', '然后利用交叉熵损失计算模型输出和标签之间的误差。')).toBe('交叉熵')
    expect(blankOf('评估语言模型', '我们可以通过计算序列的似然概率来度量模型的质量。')).not.toBe(
      '通过',
    )
    expect(blankOf('均匀猜测', '在这种情况下，困惑度等于词表中唯一词元的数量。')).toBe('困惑度')
  })

  it('is the longest term at a place, not a term inside it', () => {
    expect(blankOf('打分', '缩放点积注意力直接用查询和键的内积打分，要求两者维度相同。')).toBe(
      '缩放点积注意力',
    )
  })

  it('is an English technical word or acronym a Chinese sentence names', () => {
    expect(blankOf('并行', '和 RNN 比，它没有逐步依赖，所有位置可以并行计算。')).toBe('RNN')
  })

  it('never cuts into maths, code, links or reStructuredText roles', () => {
    const blank = blankOf(
      '值向量',
      '值$\\mathbf{v} \\in \\mathbb{R}^{d_v}$由编码器给出 :cite:`Vaswani.Shazeer.Parmar.ea.2017`。',
    )
    expect(blank).toBe('编码器')
    // A line that is only markup has nothing to ask.
    expect(blankOf('讨论', '[Discussions](https://discuss.d2l.ai/t/5762)')).toBeUndefined()
  })

  it("asks from prose, never from a picture's caption, and shows no list marker", () => {
    const quote =
      '多头注意力把各个头的输出连结起来。\n\n![多头注意力：多个头连结然后线性变换](../img/multi-head-attention.svg)\n\n' +
      '* 在估计动量和二次矩时，Adam算法使用偏差校正来调整缓慢的启动速度。'
    const prompt = clozeIn('偏差校正', [citation(quote)])?.prompt
    expect(prompt).toMatch(/^填空：在估计动量和/u)
    // Only the caption is left: nothing to ask, rather than a blank inside a link.
    expect(
      blankOf(
        '多头注意力',
        '![多头注意力：多个头连结然后线性变换](../img/multi-head-attention.svg)',
      ),
    ).toBeUndefined()
    expect(clozeIn('多头注意力', [citation(quote)])?.prompt).not.toMatch(/\]\(|^填空：\*/u)
  })

  it('asks the whole sentence of a hard-wrapped paragraph, read without its markup', () => {
    // Before: `填空：因此，____注意力机制组合使用查询、键和值的不同`, cut at the line end, while the Anki back showed the
    // whole sentence; and `*子空间表示*` or a `:numref:` role showed as typed.
    const quote =
      '# 多头注意力\n\n因此，允许注意力机制组合使用查询、键和值的不同\n*子空间表示*（representation subspaces）可能是有益的。\n' +
      '对于$h$个注意力汇聚输出，每一个注意力汇聚都被称作一个*头*（head）。\n :numref:`fig_multi-head-attention`\n' +
      '展示了使用全连接层来实现可学习的线性变换的多头注意力。\n\n```python\nnum_heads = 5\n```\n'
    const question = clozeIn('子空间表示', [citation(quote)])
    expect(question?.prompt).toMatch(/^填空：因此，.*（representation subspaces）可能是有益的。$/u)
    expect(question?.prompt).not.toMatch(/[*`\n]|:numref:/u)
    // A sentence led by a figure reference reads without its subject once the reference is gone: never asked.
    const roleLed = clozeIn('全连接层', [citation(quote)])?.prompt
    expect(roleLed).not.toMatch(/展示了使用/u)
    // The sentence the answer points back to is the one asked, found through its markup.
    expect(readAgain(question!)?.text).toContain(
      '子空间表示（representation subspaces）可能是有益的',
    )
  })

  it('leaves the words the focus writes to last, because the focus is shown beside the question', () => {
    expect(blankOf('层规范化', 'Transformer 用层规范化而不是批量规范化。')).not.toBe('层规范化')
  })

  it('skips a term whose other spelling stays in the sentence and would answer it', () => {
    // `嵌入（embedding）`: blanking either one leaves the other as the answer.
    expect(
      blankOf('输入表示', '源序列的嵌入（embedding）表示将加上位置编码，再输入到编码器。'),
    ).toBe('位置编码')
  })

  it('prefers a word the quotes come back to over one they say once', () => {
    expect(
      blankOf(
        '切分',
        '分词器先把句子切成片段，再给每个片段编号。',
        '切得太碎，片段太多，序列就长。',
      ),
    ).toBe('片段')
  })

  it('blanks every place the sentence writes the word, so the rest cannot give it away', () => {
    const question = clozeIn('方差', [
      citation('若各分量独立、均值为 0、方差为 1，那么 d 维向量的内积方差是 d。'),
    ])
    expect(question?.prompt).not.toContain(String(question?.answer))
  })

  it('never lands on a plain word when the own words already hold every term of the sentence', () => {
    // Before: `填空：因此，____注意力机制组合使用查询、键和值的不同…` blanked `允许`.
    const passage =
      '在实践中，当给定相同的查询、键和值的集合时，\n我们希望模型可以基于相同的注意力机制学习到不同的行为，\n' +
      '然后将不同的行为作为知识组合起来。\n因此，允许注意力机制组合使用查询、键和值的不同\n' +
      '*子空间表示*（representation subspaces）可能是有益的。\n'
    const question = clozeIn('注意力机制要用子空间表示', [citation(passage)])
    expect(question?.answer).toBe('查询')
    expect(question?.prompt).toBe(
      '填空：因此，允许注意力机制组合使用____、键和值的不同子空间表示（representation subspaces）可能是有益的。',
    )
  })

  it('takes another sentence of the passage when the nearest one has nothing worth a blank, else asks nothing', () => {
    const plainOnly = '因此，允许注意力机制组合使用子空间表示。'
    expect(
      blankOf('注意力机制用子空间表示', `${plainOnly}\n多头注意力把各个头的输出拼接起来。`),
    ).toBe('多头注意力')
    expect(blankOf('注意力机制用子空间表示', plainOnly)).toBeUndefined()
    // A passage about something else that came back with it does not stand in.
    expect(
      blankOf(
        '注意力用查询和键的点积决定权重',
        '注意力用查询和键的点积决定权重。',
        '训练循环要算交叉熵损失再反向传播。',
      ),
    ).toBeUndefined()
  })

  it('never asks a sentence that a figure or section reference leads, which reads without its subject', () => {
    // Before: `填空：展示了使用____来实现可学习的线性变换的多头注意力。`
    const quote =
      ' :numref:`fig_multi-head-attention`\n展示了使用全连接层来实现可学习的线性变换的多头注意力。\n' +
      '在 :numref:`sec_attention`中，我们学习了注意力汇聚。\n多头注意力把各个头的输出拼接起来。\n'
    expect(clozeIn('全连接层', [citation(quote)])?.prompt).toBe(
      '填空：____把各个头的输出拼接起来。',
    )
    expect(
      blankOf('全连接层', ' :numref:`fig_x`\n展示了使用全连接层来实现线性变换。'),
    ).toBeUndefined()
  })

  it('shows each place the word is cut as a whole blank', () => {
    // Before: `填空：__越大，__对应的值越重要。`, the two blanks read as one bold span between them.
    expect(clozeIn('值', [citation('注意力权重越大，注意力权重对应的值越重要。')])?.prompt).toBe(
      '填空：____越大，____对应的值越重要。',
    )
  })

  it('is the same every time for the same quotes', () => {
    const quotes = [
      citation('注意力让每个位置按相关程度汇总其他位置的信息。查询和键的点积决定权重。'),
    ]
    expect(clozeIn('注意力', quotes)).toEqual(clozeIn('注意力', quotes))
  })
})

describe('a typed answer to a blank', () => {
  const blank = (answer: string): Question => ({
    kind: 'cloze',
    prompt: '填空：____',
    answer,
    citation: citation('x'),
  })

  it('is right in full-width or half-width, any case, with quotes or spaces around it', () => {
    expect(checkAnswer(blank('RNN'), 'ｒｎｎ')).toBe(true)
    expect(checkAnswer(blank('点积'), ' “点积” ')).toBe(true)
    expect(checkAnswer(blank('点积'), '内积')).toBe(false)
    expect(checkAnswer(blank('点积'), '')).toBe(false)
  })

  it('is right in the glossary’s other spellings of the same term, in either language', () => {
    expect(checkAnswer(blank('注意力'), 'attention')).toBe(true)
    expect(checkAnswer(blank('attention'), '注意力')).toBe(true)
    expect(checkAnswer(blank('层规范化'), 'Layer Norm')).toBe(true)
    expect(checkAnswer(blank('层规范化'), '层归一化')).toBe(true)
    // Another term is still wrong, even a near one.
    expect(checkAnswer(blank('层规范化'), '批量规范化')).toBe(false)
    expect(checkAnswer(blank('自注意力'), '注意力')).toBe(false)
  })

  it('finds a term in a text once, the longest at each place', () => {
    expect(glossaryIn('多头注意力和 self-attention').map((match) => match.text)).toEqual([
      '多头注意力',
      'self-attention',
    ])
    expect(spellingsOf('困惑度')).toContain('perplexity')
    expect(spellingsOf('苹果')).toEqual([])
  })
})

describe('the steady items of a round', () => {
  const answered = (node: string, at: number, id: string, disputed = false): QuizAttempt => ({
    id,
    space: 'sp_1',
    node,
    label: node,
    round: 'qr_1',
    question: { kind: 'cloze', prompt: '填空：____', answer: '点积', citation: citation('点积') },
    askedAt: at,
    answeredAt: at,
    response: '点积',
    correct: !disputed,
  })

  it('come practised-longest-ago first, a disputed answer counting as practice', () => {
    const attempts = [
      answered('recent', 1, 'qz_1'),
      answered('recent', 9, 'qz_2', true),
      answered('middle', 5, 'qz_3'),
      answered('oldest', 2, 'qz_4'),
    ]
    const disputed = new Set(['qz_2'])
    const nodes = ['recent', 'middle', 'oldest']
    const standings = new Map(
      nodes.map((node) => [node, standingOf(node, attempts, disputed)] as const),
    )
    expect(standings.get('recent')).toMatchObject({ status: 'steady', lastAt: 1, practicedAt: 9 })
    expect(
      quizOrder(
        nodes.map((nodeId) => ({ nodeId })),
        standings,
      ).map((node) => node.nodeId),
    ).toEqual(['oldest', 'middle', 'recent'])
  })
})

describe('a blank on a slide', () => {
  it('lands in a point, not in the title, and shows no bullet', () => {
    const slide = [
      'AdaGrad 的学习率',
      '• AdaGrad 按每个坐标累积梯度平方来缩放学习率',
      '• 学习率会单调下降，后期可能太小',
    ].join('\n')
    const question = clozeIn('学习率', [citation(slide)])
    expect(question?.prompt).toMatch(/^填空：(?!•)/u)
    expect(question?.prompt).not.toContain('的学习率')
  })

  it('passes over a table cell cut at its line end', () => {
    const quote = [
      '量化方法 功能 适用场景 量化训练 (QA',
      'T)',
      '通过微调训练把模型的量化误差降到最小',
    ].join('\n')
    expect(clozeIn('量化训练', [citation(quote)])?.prompt).not.toContain('(____')
  })
})
