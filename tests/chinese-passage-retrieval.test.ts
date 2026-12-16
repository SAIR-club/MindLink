import { CognitiveSession } from '@episteme/application'
import {
  chunkText,
  chapterAt,
  counterparts,
  glossaryIn,
  MaterialStore,
  onTopic,
  parseMaterial,
  questionTerms,
  sectionKind,
  asksFor,
  sharedTerms,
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
 * Six of those 32 were answered through character pairs: `大小` and the `积` of `点积` counted as two words of
 * `卷积核大小怎么选`, `强化`, `化学` and `习中` as three of `强化学习`. Two shared words now means two whole words of
 * the question, never pairs or single characters. On the same chapters the six went to one, `卷积核大小怎么选`,
 * answered by the two passages that do write `卷积核大小` and so is no longer counted as unanswerable; every positive
 * question kept its answer. Passages that write the question's words only in code (`v_bias_corr`) now rank below
 * prose that writes them, which brought `Adam bias correction` its answer (27 of 27 single-term questions).
 *
 * English questions were then measured on 30 (the ten above and twenty more about the same chapters) and 41 questions
 * the chapters cannot answer, ten of them in English. Answered with the right passage went from 22 to 26 of 30 and
 * recall@6 from 0.83 to 0.97, the ten from 7 to 8 and 0.80 to 0.90; `how does BERT masked language modeling work`,
 * once answered through `language` in a label beside `语言模型`, no longer is. The fixes: an English term of several
 * words is one term, and every one of its words is found when a passage writes the term in Chinese; plurals; terms
 * the textbook pairs with English (`语言建模`, `分离梯度`, `常规截断`); `$\beta_1$` read also as `beta1`; the
 * Chinese spelling weighing 1.5 times the question's own words rather than half, and generic words half. Chinese and
 * single-term questions kept their numbers.
 *
 * The four English misses left then went to 30 of 30, the ten to 10 of 10, on the chapters as eight files, one and
 * two; the 34 Chinese questions stayed or rose to 34 of 34, the 41 unanswerable stayed at none answered and no
 * exercise ranked first. `why use multiple attention heads` met `多头注意力` once the glossary knew that spelling;
 * `random sampling vs sequential partitioning` met `随机抽样`, the textbook's other spelling. `why does Adam need
 * bias correction` is answered by `初始偏差`: a shorter term inside an English one (`bias` in `bias correction`)
 * counts when the term's Chinese is built on it, and a material that matched only a generic word or a name in code
 * no longer takes a place from the one the question is about. `why do RNNs suffer from vanishing gradients` is
 * answered by a passage that writes only `梯度消失`, in the chapter about `循环神经网络`.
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
    // `attention` inside `self-attention` is the one term `自注意力`, not also `注意力`, which is only a part of it.
    expect(counterparts('self-attention 的复杂度')).toEqual([
      { found: 'self-attention', chinese: ['自注意力'] },
      { found: 'attention', chinese: ['注意力'], part: true },
    ])
    // A question that already writes the term in Chinese needs nothing added.
    expect(counterparts('Adam 为什么要做偏差校正（bias correction）')).toEqual([])
  })

  it('names the term a question writes as a verb, as a student asks it', () => {
    // Before: `Why does BPTT truncate gradients?` found no passage of the BPTT chapter, which writes `截断`.
    const chinese = (question: string) => counterparts(question).flatMap((found) => found.chinese)
    expect(chinese('Why does BPTT truncate gradients?')).toEqual(['通过时间反向传播', '截断'])
    expect(chinese('How are attention heads concatenated?')).toContain('连结')
    expect(chinese('Why do gradients explode in RNNs?')).toContain('梯度爆炸')
    expect(chinese('Why do gradients vanish?')).toContain('梯度消失')
    expect(
      onTopic('Why does BPTT truncate gradients?', [
        {
          chunk: {
            text: '如果做了练习题，就会发现梯度截断对于确保模型收敛至关重要。BPTT 也是如此。',
          },
        },
      ]),
    ).toHaveLength(1)
  })

  it('counts a term once, however many of its spellings a passage holds', () => {
    // Both Chinese spellings of both terms find the three words the terms are written with, each once: `layer`,
    // `normalization` and `batch`, never more for the second spelling or the word the two terms share.
    expect(
      sharedWords(
        'layer normalization vs batch normalization',
        '层规范化，层归一化；批量规范化，批量归一化',
      ),
    ).toEqual({ found: 3, of: 4 })
    // Its Chinese spelling alone is one shared word, and a passage needs two to be on topic.
    expect(
      onTopic('what does perplexity measure', [{ chunk: { text: '困惑度，困惑度' } }]),
    ).toEqual([])
  })
})

describe('Chinese notes are cut into passages', () => {
  it('reads a book joined into one file as its chapters', () => {
    const text = '# 甲\n\n甲。\n\n## 甲一\n\n甲一。\n\n```python\n# 不是标题\n```\n\n# 乙\n\n乙。'
    const at = text.indexOf('甲一。')
    expect(text.slice(chapterAt(text, at).start, chapterAt(text, at).end)).toBe(
      text.slice(0, text.indexOf('# 乙')),
    )
    expect(chapterAt('没有标题。', 2)).toEqual({ start: 0, end: 5 })
  })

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

describe('A space of several files', () => {
  it('leaves the file a question is about its places when the others match only a generic word', async () => {
    const session = await CognitiveSession.open({ scene: workbenchScene })
    const store = await MaterialStore.open(session.sceneLog('materials'))
    const filler = '训练时每一步都按小批量更新参数，再记录损失的变化。'.repeat(20)
    const adam = Array.from(
      { length: 6 },
      (_, index) => `## 第${index + 1}节\n\nAdam 的偏差校正让早期的步长不至于太小。${filler}`,
    )
    const add = async (title: string, text: string) => {
      const parsed = await parseMaterial(`${title}.md`, Buffer.from(text))
      await store.add({ owner: 'me', space: 's', title, parsed, at: 0 })
    }
    await add('adam', adam.join('\n\n'))
    for (const title of ['rnn', 'cnn', 'mlp', 'gan']) {
      await add(title, `## ${title}\n\nWe need more data here. ${filler}`)
    }
    const hits = store.search('me', 's', 'why does Adam need bias correction')
    expect(hits.filter((hit) => hit.material.title === 'adam').length).toBeGreaterThan(3)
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

describe('two shared words are two whole words of the question', () => {
  const passage = (text: string) => [{ chunk: { text } }]

  it('joins the characters the segmenter left into the term they spell, and drops what names nothing', () => {
    expect(questionTerms('卷积核大小怎么选')).toEqual(['卷积核', '大小'])
    expect(questionTerms('强化学习中的Q值是什么')).toEqual(['强化'])
    expect(questionTerms('这个方法怎么用')).toEqual([])
  })

  it('does not count character pairs or single characters as shared words', () => {
    // `卷积` alone is not `卷积核`, and `积` (from `点积`) with `大小` (from `批量大小`) are not two of its words.
    expect(onTopic('卷积核大小怎么选', passage('卷积神经网络用卷积层提取局部特征。'))).toEqual([])
    expect(onTopic('卷积核大小怎么选', passage('点积注意力按批量大小并行计算。'))).toEqual([])
    // `向量` and the `机` of `随机` once met as two words of `支持向量机`.
    expect(onTopic('支持向量机是什么', passage('随机初始化向量，再迭代更新。'))).toEqual([])
    // `强化`, `化学` and `习中` are all one word of the question; `学习` names nothing.
    expect(
      sharedTerms('强化学习中的Q值是什么', '这种架构已推广到强化学习领域，查询、键和值……'),
    ).toBe(1)
  })

  it('still lets two real words of the question carry it', () => {
    expect(onTopic('卷积核大小怎么选', passage('考虑一个卷积核大小为 k 的卷积层。'))).toHaveLength(
      1,
    )
    // Characters the segmenter left are one term, unless the glossary reads them as two (`缩放`, `点积`).
    expect(
      onTopic('缩放点积为什么要除以维度', passage('缩放是为了不让点积随维度变大而饱和。')),
    ).toHaveLength(1)
    // A glossary term written in another spelling counts once: `马尔可夫假设` as `马尔可夫性质`.
    expect(
      onTopic(
        'n-gram 和马尔可夫假设有什么关系',
        passage('满足一阶马尔可夫性质的序列，用 n元语法 建模。'),
      ),
    ).toHaveLength(1)
  })

  it('does not ask the passage of a strong word for a character left alone', () => {
    const code =
      'v_bias_corr = v / (1 - beta1 ** t)\np -= lr * v_bias_corr / (sqrt(s_bias_corr) + eps)'
    expect(onTopic('v_bias_corr 是怎么算的', passage(code), () => true)).toHaveLength(1)
  })
})

describe('a question in prose', () => {
  it('ranks prose that writes its term above code that writes its words', async () => {
    const session = await CognitiveSession.open({ scene: workbenchScene })
    const store = await MaterialStore.open(session.sceneLog('materials'))
    const filler = '训练时每一步都按小批量更新参数，再记录损失的变化。'.repeat(10)
    const code = Array.from(
      { length: 6 },
      (_, index) =>
        `v_bias_corr = v / (1 - beta1 ** t)  # bias ${index}\nbias = bias + v_bias_corr`,
    ).join('\n')
    const text = [
      `## 实现\n\n\`\`\`python\n${code}\n\`\`\`\n\n${filler}`,
      `## 小结\n\nAdam 用偏差校正来调整开始时偏小的估计，偏差校正让早期的步长不至于太小。${filler}`,
    ].join('\n\n')
    const parsed = await parseMaterial('adam.md', Buffer.from(text))
    await store.add({ owner: 'me', space: 's', title: 'adam', parsed, at: 0 })
    const hits = store.search('me', 's', 'Adam bias correction')
    expect(hits[0]?.chunk.section).toBe('小结')
  })
})

describe("a chapter's exercises", () => {
  const chapter = async () => {
    const session = await CognitiveSession.open({ scene: workbenchScene })
    const store = await MaterialStore.open(session.sceneLog('materials'))
    const filler = '训练时每一步都按小批量更新参数，再记录损失的变化。'.repeat(20)
    const text = [
      `## 偏差校正\n\nAdam 的两个状态都从 0 开始，所以前几步的估计偏小。偏差校正把它们除以 $1-\\beta^t$，让早期的步长不至于太小。${filler}`,
      `## 练习\n\n1. Adam 为什么要做偏差校正？去掉偏差校正会怎样？\n2. 试着重写 Adam 的更新，使它不需要偏差校正。\n3. 偏差校正对 Adam 的学习率有什么影响？\n4. 比较有无偏差校正时 Adam 的收敛。${filler}`,
    ].join('\n\n')
    const parsed = await parseMaterial('adam.md', Buffer.from(text))
    await store.add({ owner: 'me', space: 's', title: 'adam', parsed, at: 0 })
    return store
  }

  it('ranks a passage that explains a term above an exercise that repeats it', async () => {
    const store = await chapter()
    const hits = store.search('me', 's', 'Adam 偏差校正')
    expect(hits.map((hit) => hit.chunk.section)).toEqual(['偏差校正', '练习'])
  })

  it('still finds the exercise when the question asks for it', async () => {
    const store = await chapter()
    expect(store.search('me', 's', 'Adam 偏差校正那道第三题')[0]?.chunk.section).toBe('练习')
  })

  it('knows the sections a textbook repeats, and the questions that ask for them', () => {
    expect(
      [
        '练习',
        '8.3.5 Exercises',
        '**小结**',
        '习题（2）',
        'References {#sec-refs}',
        '思考题：',
      ].map(sectionKind),
    ).toEqual(['exercises', 'exercises', 'summary', 'exercises', 'references', 'exercises'])
    expect(['练习的意义', '计算体系思考', 'Adam 的问题'].map(sectionKind)).toEqual([
      undefined,
      undefined,
      undefined,
    ])
    expect(asksFor('第三题怎么做', 'exercises')).toBe(true)
    expect(asksFor('exercise 2 of the Adam chapter', 'exercises')).toBe(true)
    expect(asksFor('Adam 为什么要做偏差校正', 'exercises')).toBe(false)
    expect(asksFor('what problem does attention solve', 'exercises')).toBe(false)
  })
})

describe('English questions over Chinese passages', () => {
  it('reads a subscripted Greek letter as code and English write it', () => {
    expect(tokenize('$\\beta_1 = 0.9$')).toEqual(expect.arrayContaining(['beta', 'beta1']))
    expect(tokenize('β_{2} 取 0.999')).toEqual(expect.arrayContaining(['beta', 'beta2']))
    // Only a Greek letter: `x_1` is not a word.
    expect(tokenize('$x_1$')).not.toContain('x1')
  })

  it('knows the plural of a term and the textbook spellings of its terms', () => {
    // Not `注意力头`, one head: `多头注意力` is not built on it, so it is not even a part of the term.
    expect(counterparts('why use multiple attention heads')).toEqual([
      { found: 'multiple attention heads', chinese: ['多头注意力'] },
    ])
    expect(
      counterparts('why is Laplace smoothing a poor fit for language modeling')
        .filter((term) => term.part !== true)
        .map((term) => term.chinese),
    ).toEqual([['拉普拉斯平滑'], ['语言模型', '语言建模']])
    expect(
      counterparts('why detach gradients in an RNN').map((term) => term.chinese),
    ).toContainEqual(['分离梯度'])
  })

  it('finds every word of an English term a passage writes in Chinese', () => {
    expect(sharedWords('randomized truncation 有什么问题', '随机截断在理论上具有吸引力')).toEqual({
      found: 2,
      of: 3,
    })
  })

  it('counts an English term of several words as one term, not also its words', () => {
    // `language` in a label is part of `language modeling`, already met by `语言模型`: one term, so off topic.
    const label = {
      chunk: { text: '# 语言模型\n:label:`sec_language_model`\n\n语言模型估计序列的联合概率。' },
    }
    expect(sharedTerms('how does BERT masked language modeling work', label.chunk.text)).toBe(1)
    expect(onTopic('how does BERT masked language modeling work', [label])).toEqual([])
    // Two terms, each written in Chinese, still carry a question.
    const answer = {
      chunk: { text: '循环神经网络中矩阵的高次幂会以梯度消失或梯度爆炸的形式表现。' },
    }
    expect(onTopic('why do RNNs suffer from vanishing gradients', [answer])).toEqual([answer])
  })

  it('counts a shorter term whose Chinese the term is built on, once, when the passage lacks the term', () => {
    expect(counterparts('why does Adam need bias correction')).toEqual([
      { found: 'bias correction', chinese: ['偏差校正', '偏差修正', '偏置校正'] },
      { found: 'bias', chinese: ['偏差', '偏置'], part: true },
    ])
    const explained = '如果我们初始化$\\mathbf{v}_0 = 0$，Adam算法就会获得一个相当大的初始偏差。'
    expect(sharedWords('why does Adam need bias correction', explained)).toEqual({
      found: 2,
      of: 4,
    })
    expect(sharedTerms('why does Adam need bias correction', explained)).toBe(2)
    // Written whole, the term is still one, not also its part.
    expect(sharedTerms('why does Adam need bias correction', 'Adam 的偏差校正')).toBe(2)
    expect(sharedTerms('what is bias correction', '偏差校正，偏差校正')).toBe(1)
  })

  it('does not take a word inside a name in code for a term', () => {
    expect(glossaryIn('v_bias_corr 是怎么算的')).toEqual([])
    expect(counterparts('what does v_bias_corr hold')).toEqual([])
    // A name that only ends in `_` is still the term.
    expect(glossaryIn('call detach_() on the state').map((match) => match.text)).toEqual(['detach'])
  })

  it('knows the textbook spellings of sampling a long sequence', () => {
    const sequential =
      '### 顺序分区\n\n除了对原始序列可以随机抽样外，我们还可以保证两个相邻的小批量中的子序列在原始序列上也是相邻的。'
    const question = 'what is the difference between random sampling and sequential partitioning'
    expect(sharedTerms(question, sequential)).toBe(2)
    expect(onTopic(question, [{ chunk: { text: sequential } }])).toHaveLength(1)
  })

  it('lets the chapter a passage is in supply the other term of the question', () => {
    const question = 'why do RNNs suffer from vanishing gradients'
    const analysis = '矩阵的幂中，小于1的特征值将会消失，表现形式为梯度消失或梯度爆炸。'
    const chapter = (topic: string) =>
      `# 通过时间反向传播\n\n${`${topic}的梯度要沿时间步反向传播。`.repeat(5)}\n\n## 细节\n\n${analysis}`
    const hit = (text: string) => ({
      chunk: { text: analysis, start: text.indexOf(analysis) },
      material: { text },
    })
    const about = hit(chapter('循环神经网络'))
    expect(onTopic(question, [about])).toEqual([about])
    // A chapter on something else, though the file holds the term in another chapter.
    const joined = `# 循环神经网络\n\n${'循环神经网络，'.repeat(6)}\n\n${chapter('卷积神经网络')}`
    expect(onTopic(question, [hit(joined)])).toEqual([])
    // Without the chapter, one shared term is not enough.
    expect(onTopic(question, [{ chunk: { text: analysis } }])).toEqual([])
  })

  it('ranks the Chinese prose on a term above code that writes a generic word of the question', async () => {
    const session = await CognitiveSession.open({ scene: workbenchScene })
    const store = await MaterialStore.open(session.sceneLog('materials'))
    const add = async (title: string, text: string) => {
      const parsed = await parseMaterial(`${title}.md`, Buffer.from(text))
      await store.add({ owner: 'me', space: 's', title, parsed, at: 0 })
    }
    await add(
      'code',
      '## 实现\n\n```python\nvalues = model(X)\nprint(values.shape)\n```\n\n训练时记录损失的变化。',
    )
    await add(
      'notes',
      '## 随机截断\n\n随机截断用一个随机变量替换梯度，它在预期中是正确的，但会截断序列。',
    )
    await add('other', '## 小批量\n\n训练时每一步都按小批量更新参数，再记录损失的变化。')
    const hits = store.search('me', 's', 'what values does randomized truncation use')
    expect(hits[0]?.material.title).toBe('notes')
  })
})
