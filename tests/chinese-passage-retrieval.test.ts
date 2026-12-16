import { CognitiveSession } from '@episteme/application'
import {
  chunkText,
  counterparts,
  MaterialStore,
  onTopic,
  parseMaterial,
  sharedWords,
  tokenize,
  workbenchScene,
} from '@mindlink/workbench'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * Finding the right passage in Chinese course notes.
 *
 * Measured on chapters of an open Chinese deep-learning textbook (attention, Transformer, language models, RNN,
 * BPTT, Adam; 34 study questions, not committed), recall@6 on the answer path rose from 0.82 to 0.97 and MRR from
 * 0.56 to 0.84. The misses had three causes, each guarded below: the segmenter cut terms it did not know into single
 * characters, so `缩放点积` matched nothing as a term; formulas and code spelled a word differently from the
 * question (`$\beta_1$` against `β1`, `nn.LayerNorm` against `LayerNorm`); and passages ran across headings, while a
 * `# comment` inside code was taken for a heading.
 *
 * A later change let English terms find passages that write them only in Chinese (`perplexity` for `困惑度`), through
 * a glossary of course terms, and let a space of one or two big files give an answer more than three of its passages.
 * On the same chapters, ten questions that name a term in English went from recall@6 0.40 to 0.80; the 34 Chinese
 * questions stayed at 0.97. With the chapters joined into one file, the Chinese questions rose from 0.91 to 0.97.
 *
 * The answer route then dropped a passage that shared only one word with its question, so `什么是 perplexity？` or
 * `动量是什么` found nothing though the right passage ranked first. One strong word may now carry a question: a
 * glossary term, or a word few of the space's passages write, as long as the passage holds every content word of
 * the question and writes the strong one more than once. On the same chapters, 27 questions that name one term went
 * from 16 to 26 answered with the right passage, and 32 questions the chapters cannot answer (generic ones such as
 * `讲了什么`, and ones about other topics) stayed at 6 answered, all by the two-word rule.
 *
 * The notes in `chinese-study-notes` are short paraphrases written for this test, with the same mix of prose,
 * formulas and code.
 */

const NOTES = fileURLToPath(new URL('./chinese-study-notes', import.meta.url))

/** A study question, the note that answers it, and words only the answering passage holds. */
const CASES: readonly (readonly [string, string, readonly string[]])[] = [
  ['为什么点积注意力要除以根号d', 'attention', ['所以要把内积除以 $\\sqrt{d}$']],
  ['加性注意力和缩放点积注意力怎么选', 'attention', ['加性注意力把查询和键各自投影后相加']],
  ['masked softmax 的作用是什么', 'attention', ['填充出来的词元不该分到注意力']],
  ['Multi-Head Attention 为什么要多个头', 'attention', ['只用一组投影，模型只能学到一种']],
  ['每个头的维度怎么设才能并行', 'attention', ['实现时一般让每个头的维度等于 $p_o / h$']],
  ['self-attention 和 RNN 比有什么优缺点', 'attention', ['自注意力里查询、键、值都来自同一个序列']],
  ['Transformer 为什么要加位置编码？', 'attention', ['自注意力本身对词的顺序不敏感']],
  ['正弦余弦位置编码为什么能表示相对位置', 'attention', ['对固定偏移 $\\delta$']],
  [
    'LayerNorm 和 BatchNorm 的区别',
    'attention',
    ['层规范化（LayerNorm）在单个样本的特征维度上求均值和方差'],
  ],
  ['FFN 为什么叫 positionwise', 'attention', ['前馈网络对每个位置用同一个两层 MLP']],
  [
    '解码器的自注意力为什么要掩蔽',
    'attention',
    ['它的自注意力要掩蔽未来位置', '生成第 $t$ 个词时不能看见它后面的词'],
  ],
  ['n-gram 和马尔可夫假设', 'rnn-language-model', ['这相当于做了马尔可夫假设']],
  ['Zipf 定律是什么', 'rnn-language-model', ['这就是齐普夫定律']],
  ['没见过的词组概率为0怎么办', 'rnn-language-model', ['拉普拉斯平滑']],
  ['随机采样和顺序分区的区别', 'rnn-language-model', ['随机采样每次从任意位置截取']],
  ['隐状态和隐藏层一样吗', 'rnn-language-model', ['注意隐藏层和隐状态不是一回事']],
  [
    'perplexity 怎么理解',
    'rnn-language-model',
    ['困惑度表示模型在每一步平均要在多少个候选词之间犹豫'],
  ],
  ['RNN 为什么会梯度消失和梯度爆炸', 'rnn-language-model', ['于是出现梯度消失和梯度爆炸']],
  ['截断 BPTT 是怎么做的', 'rnn-language-model', ['常见的处理是截断']],
  ['Adam 的 β1 和 β2 默认是多少', 'optimization', ['超参数一般取 $\\beta_1 = 0.9$']],
  ['Adam 为什么需要 bias correction', 'optimization', ['由于两个状态都从 0 开始']],
  ['Adam 和 RMSProp 有什么不同', 'optimization', ['和 RMSProp 的区别在于']],
  ['Yogi 改进了 Adam 的哪里', 'optimization', ['Yogi 改写了二阶矩的更新']],
  ['v_bias_corr 是怎么算的', 'optimization', ['v_bias_corr = v / (1 - beta1']],
  // English terms whose answering passage writes them only in Chinese.
  ['why does Transformer need positional encoding', 'attention', ['自注意力本身对词的顺序不敏感']],
  ['how to schedule the learning rate with warmup', 'optimization', ['先预热再余弦衰减']],
  ['what is truncated backpropagation through time', 'rnn-language-model', ['常见的处理是截断']],
  ['hidden state 和 hidden layer 的区别', 'rnn-language-model', ['注意隐藏层和隐状态不是一回事']],
]

describe('Chinese study text is tokenized for search', () => {
  it('pairs the characters of a term the segmenter does not know', () => {
    // The segmenter yields `缩/放/点/积`, so the pairs are what a question and a passage share.
    expect(tokenize('缩放点积注意力')).toEqual(expect.arrayContaining(['缩放', '点积', '注意力']))
    // A pair across a particle is not a word.
    expect(tokenize('注意力的输出')).not.toContain('的输')
  })

  it('reads a Greek letter and its TeX name as the same word, and drops other TeX markup', () => {
    expect(tokenize('β1 一般取多少')).toContain('beta')
    expect(tokenize('$\\beta_1 = 0.9$')).toContain('beta')
    expect(tokenize('$\\mathbf{v}_t$')).not.toContain('mathbf')
  })

  it('finds a name in code by its parts', () => {
    expect(tokenize('ln = nn.LayerNorm(2)')).toContain('layernorm')
    expect(tokenize('masked_softmax(X)')).toEqual(expect.arrayContaining(['masked', 'softmax']))
  })
})

describe('English terms reach Chinese passages', () => {
  it('names the Chinese spellings of an English term the question uses', () => {
    expect(counterparts('perplexity 怎么理解')).toEqual([
      { found: 'perplexity', chinese: ['困惑度'] },
    ])
    // `attention` inside `self-attention` is the one term `自注意力`, not also `注意力`.
    expect(counterparts('self-attention 的复杂度').map((term) => term.chinese)).toEqual([
      ['自注意力'],
    ])
    // A question that already writes the term in Chinese needs nothing added.
    expect(counterparts('Adam 为什么要做偏差校正（bias correction）')).toEqual([])
  })

  it('counts a term once, however many of its spellings a passage holds', () => {
    // Both Chinese spellings of both terms are one shared word each, never four.
    expect(
      sharedWords(
        'layer normalization vs batch normalization',
        '层规范化，层归一化；批量规范化，批量归一化',
      ).found,
    ).toBe(2)
    // Its Chinese spelling alone is one shared word, and a passage needs two to be on topic.
    expect(
      onTopic('what does perplexity measure', [{ chunk: { text: '困惑度，困惑度' } }]),
    ).toEqual([])
  })
})

describe('Chinese notes are cut into passages', () => {
  it('does not take a comment in code for a heading', () => {
    const text = '# 掩蔽\n\n说明。\n\n```python\n# 有效长度以外的位置\nmask = x\n```\n\n后文。'
    expect(chunkText(text).map((chunk) => chunk.section)).toEqual(['掩蔽'])
  })

  it('starts a new passage at a heading when the text has to be cut', () => {
    const text = `# 甲\n\n${'甲的内容。'.repeat(60)}\n\n## 乙\n\n${'乙的内容。'.repeat(150)}`
    const passages = chunkText(text)
    const second = passages.find((chunk) => chunk.section === '乙')
    expect(second?.text.startsWith('## 乙')).toBe(true)
    expect(
      passages.filter((chunk) => chunk.section === '甲').every((c) => !c.text.includes('乙')),
    ).toBe(true)
  })
})

describe('A space of one big file', () => {
  it('gives an answer more than three of its passages', async () => {
    const session = await CognitiveSession.open({ scene: workbenchScene })
    const store = await MaterialStore.open(session.sceneLog('materials'))
    const sections = Array.from(
      { length: 8 },
      (_, index) => `## 第${index + 1}节\n\n${'注意力把查询和键的相似度变成权重。'.repeat(40)}`,
    )
    const parsed = await parseMaterial('course.md', Buffer.from(sections.join('\n\n')))
    await store.add({ owner: 'learner', space: 'one', title: 'course', parsed, at: 0 })
    expect(store.search('learner', 'one', '注意力的权重怎么来').length).toBe(6)
  })
})

describe('Chinese study questions find their passage', () => {
  it('ranks the answering passage among what an answer is given', async () => {
    const session = await CognitiveSession.open({ scene: workbenchScene })
    const store = await MaterialStore.open(session.sceneLog('materials'))
    for (const name of ['attention', 'rnn-language-model', 'optimization']) {
      const fileName = `${name}.md`
      const parsed = await parseMaterial(fileName, await readFile(`${NOTES}/${fileName}`))
      await store.add({ owner: 'learner', space: 'notes', title: name, parsed, at: 0 })
    }
    let found = 0
    let reciprocal = 0
    const missed: string[] = []
    for (const [question, title, words] of CASES) {
      // What the answer route passes on: the space's best passages that share two of the question's words, or one
      // strong one.
      const hits = onTopic(
        question,
        store.search('learner', 'notes', question),
        store.rarity('learner', 'notes'),
      )
      const rank =
        hits.findIndex(
          (hit) =>
            hit.material.title === title && words.some((word) => hit.chunk.text.includes(word)),
        ) + 1
      if (rank === 0) missed.push(question)
      else {
        found += 1
        reciprocal += 1 / rank
      }
    }
    // Before the glossary: recall 0.79 and MRR 0.77 here, the four English questions all missed; now 0.96 and 0.96.
    // The last miss, `perplexity 怎么理解`, shared one term with its passage where the route asked for two; a glossary
    // term is now strong enough alone.
    expect(missed).toEqual([])
    expect(found / CASES.length).toBe(1)
    expect(reciprocal / CASES.length).toBeGreaterThanOrEqual(0.95)
  })
})

describe('one strong word carries a question to its passage', () => {
  const filler = '序列里的元素按顺序处理，每一步读入一个元素，再把隐状态交给下一步。'.repeat(8)
  const sections = [
    `## 第一节\n\nYogi 是 Adam 的一个变体。Yogi 改变了二次矩的更新方式。${filler}`,
    `## 第二节\n\n困惑度衡量语言模型的好坏。困惑度越低越好。${filler}`,
    `## 第三节\n\n这种架构已经推广到语言、视觉、语音和强化学习领域。${filler}`,
    ...Array.from(
      { length: 7 },
      (_, index) => `## 第${index + 4}节\n\n梯度在时间步之间传递，梯度可能变大。${filler}`,
    ),
  ]

  async function space(): Promise<MaterialStore> {
    const session = await CognitiveSession.open({ scene: workbenchScene })
    const store = await MaterialStore.open(session.sceneLog('materials'))
    const parsed = await parseMaterial('notes.md', Buffer.from(sections.join('\n\n')))
    await store.add({ owner: 'me', space: 's', title: 'notes', parsed, at: 0 })
    return store
  }
  const answered = (store: MaterialStore, question: string): readonly string[] =>
    onTopic(question, store.search('me', 's', question), store.rarity('me', 's'))
      .filter((hit) => hit.coverage >= 0.2)
      .map((hit) => hit.chunk.section ?? '')

  it('lets a word few passages write carry the question alone', async () => {
    const store = await space()
    expect(answered(store, '什么是 Yogi？')).toEqual(['第一节'])
    // Without the space's frequencies the same word is one shared word, and one is not enough.
    expect(onTopic('什么是 Yogi？', store.search('me', 's', '什么是 Yogi？'))).toEqual([])
  })

  it('does not let a word most passages write carry it', async () => {
    const store = await space()
    expect(store.rarity('me', 's')('序列')).toBe(false)
    expect(answered(store, '序列是什么')).toEqual([])
  })

  it('lets a glossary term carry it in either language', () => {
    const passage = (text: string) => [{ chunk: { text } }]
    expect(
      onTopic('什么是 perplexity？', passage('困惑度衡量语言模型。困惑度越低越好。')),
    ).toHaveLength(1)
    expect(
      onTopic(
        '困惑度是什么',
        passage('Perplexity is the exponent of the loss; lower perplexity is better.'),
      ),
    ).toHaveLength(1)
  })

  it('needs every word the question asks about, and a passage that writes the word more than in passing', async () => {
    const store = await space()
    // `梯度` is in the passages; `裁剪` is not, so they do not answer `梯度裁剪`.
    expect(answered(store, '梯度裁剪是什么')).toEqual([])
    // Mentioned once among other fields, `强化学习` is not what the passage is about.
    expect(answered(store, 'what is reinforcement learning')).toEqual([])
  })

  it('does not let generic words carry a question', async () => {
    const store = await space()
    for (const question of [
      '这是什么？',
      '讲了什么',
      '这个模型讲了什么',
      'what is the model?',
      '介绍一下',
    ]) {
      expect(answered(store, question), question).toEqual([])
    }
  })
})
