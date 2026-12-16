import { contentWords, questionTerms, tokenize } from './tokens.js'

/**
 * The same study term in English and in Chinese, so a question in one finds a passage in the other.
 *
 * A course written in Chinese still gets asked about `LayerNorm` or `perplexity`, and the passage may never say the
 * English word. Each line is one term: its English spellings, then its Chinese ones, as introductory machine-learning
 * and language-model courses write them. Only terms precise enough to name one idea are here; a general word
 * (`model`, `数据`) would bring in passages about something else.
 */
const TERMS: readonly string[] = [
  // Attention and the Transformer.
  'attention|注意力',
  'self-attention|self attention|自注意力',
  'multi-head attention|multihead attention|multiple attention heads|multiple heads|多头注意力',
  'multi-head|multihead|多头',
  'attention head|注意力头',
  'attention weight|attention weights|注意力权重',
  'attention score|attention scores|注意力分数|注意力评分',
  'attention scoring function|注意力评分函数',
  'scoring function|评分函数',
  'intra-attention|intra attention|内部注意力',
  'multi-head self-attention|multihead self-attention|多头自注意力',
  'representation subspace|子空间表示',
  'linear projection|线性投影',
  'concatenate|concatenated|concatenating|concatenation|连结|拼接',
  'scaled dot-product attention|scaled dot product attention|缩放点积注意力',
  'dot product|dot-product|点积',
  'additive attention|加性注意力',
  'attention pooling|注意力汇聚|注意力池化',
  'positional encoding|position encoding|位置编码',
  'relative position|相对位置',
  'absolute position|绝对位置',
  'causal mask|look-ahead mask|因果掩码|因果掩蔽',
  'mask|masking|masked|掩蔽|掩码',
  'encoder|编码器',
  'decoder|解码器',
  'encoder-decoder|编码器-解码器|编码器－解码器',
  'encoder-decoder attention|编码器－解码器注意力|编码器-解码器注意力',
  'add & norm|add&norm|addnorm|加法和规范化',
  'feed-forward network|feed forward network|feedforward|ffn|前馈网络',
  'positionwise|position-wise|基于位置',
  'residual connection|residual|skip connection|残差连接|残差',
  'layer normalization|layer norm|layernorm|层规范化|层归一化',
  'batch normalization|batch norm|batchnorm|批量规范化|批量归一化|批归一化',
  'normalization|规范化|归一化',
  'dropout|暂退法|丢弃法',
  'transformer|变换器',
  'cross-attention|cross attention|交叉注意力',
  'context vector|上下文变量|上下文向量',
  // Language models and text.
  'language model|language modeling|语言模型|语言建模',
  'character-level language model|字符级语言模型',
  'perplexity|困惑度',
  'token|tokens|词元',
  'tokenizer|tokenization|tokenize|分词器|词元化|分词',
  'vocabulary|vocab|词表|词汇表',
  'embedding|embeddings|嵌入|词嵌入',
  'word embedding|词向量|词嵌入',
  'one-hot|one hot|独热',
  'n-gram|ngram|n元语法',
  'unigram|一元语法',
  'bigram|二元语法',
  'trigram|三元语法',
  'markov assumption|markov property|马尔可夫假设|马尔可夫性质',
  'markov model|马尔可夫模型',
  'first-order|first order|一阶',
  'laplace smoothing|additive smoothing|拉普拉斯平滑',
  'smoothing|平滑',
  "zipf's law|zipf law|zipf|齐普夫定律|齐普夫",
  'stop word|stop words|停用词',
  'corpus|语料库|语料',
  'subsequence|子序列',
  'random sampling|随机采样|随机抽样',
  'sequential partitioning|sequential sampling|顺序分区',
  'minibatch|mini-batch|小批量',
  'beam search|束搜索',
  'greedy search|贪心搜索',
  'sequence to sequence|seq2seq|序列到序列',
  'beginning-of-sequence|bos|序列开始词元',
  'autoregressive|auto-regressive|自回归',
  'teacher forcing|强制教学',
  'pretraining|pre-training|预训练',
  'fine-tuning|fine tuning|finetuning|微调',
  'large language model|llm|大语言模型|大模型',
  'prompt|提示词',
  'next token prediction|下一个词元预测',
  'byte pair encoding|bpe|字节对编码',
  // Recurrent networks.
  'recurrent neural network|rnn|rnns|循环神经网络',
  'hidden state|hidden states|隐状态|隐藏状态',
  'hidden layer|隐藏层',
  'hidden unit|hidden units|隐藏单元',
  'hidden variable|隐藏变量',
  'recurrent layer|循环层',
  'time step|timestep|时间步',
  'backpropagation through time|bptt|通过时间反向传播',
  'truncate|truncated|truncating|truncation|截断',
  'randomized truncation|random truncation|随机截断',
  'regular truncation|常规截断|规则截断',
  'detach|detaching|detached|分离梯度',
  'backpropagation|back propagation|反向传播',
  'forward propagation|前向传播',
  'computational graph|计算图',
  'gradient clipping|梯度裁剪',
  'vanishing gradient|vanishing gradients|gradient vanishing|gradients vanish|gradient vanishes|梯度消失',
  'exploding gradient|exploding gradients|gradient explosion|gradients explode|gradient explodes|梯度爆炸',
  'lstm|long short-term memory|长短期记忆',
  'gru|gated recurrent unit|门控循环单元',
  'gate|gating|门控',
  'bidirectional|双向',
  'sequence model|序列模型',
  'autoregressive model|自回归模型',
  'latent variable|潜变量|隐变量',
  'eigenvalue|eigenvalues|特征值',
  'matrix power|矩阵的幂',
  // Optimization.
  'gradient descent|梯度下降',
  'stochastic gradient descent|sgd|随机梯度下降',
  'minibatch stochastic gradient descent|小批量随机梯度下降',
  'learning rate|学习率',
  'learning rate schedule|learning rate scheduler|学习率调度',
  'warmup|warm-up|预热',
  'momentum|动量',
  'bias correction|bias-corrected|偏差校正|偏差修正|偏置校正',
  // The bias of an estimate is `偏差`, the bias of a layer `偏置`; English writes both `bias`.
  'bias|偏差|偏置',
  'first moment|一阶矩',
  'second moment|二阶矩|二次矩',
  'moving average|exponential moving average|exponentially weighted|指数加权|移动平均|滑动平均',
  'weight decay|权重衰减',
  'regularization|正则化',
  'overfitting|过拟合',
  'underfitting|欠拟合',
  'loss function|损失函数',
  'objective function|目标函数',
  'cross-entropy|cross entropy|交叉熵',
  'convergence|converge|收敛',
  'saddle point|鞍点',
  'local minimum|局部最小值',
  'global minimum|全局最小值',
  'hyperparameter|hyperparameters|超参数',
  'epoch|epochs|迭代周期|轮次',
  'batch size|批量大小',
  'variance|方差',
  'initialization|初始化',
  'numerical stability|数值稳定性',
  'condition number|条件数',
  'preconditioning|预处理',
  'step size|步长',
  // Networks and training in general.
  'neural network|神经网络',
  'deep learning|深度学习',
  'multilayer perceptron|mlp|多层感知机',
  'activation function|激活函数',
  'relu|修正线性单元',
  'tanh|双曲正切',
  'linear layer|fully connected layer|dense layer|全连接层|线性层',
  'weight matrix|权重矩阵',
  'learnable parameter|learnable parameters|可学习的参数|可学习参数',
  'convolutional neural network|cnn|cnns|卷积神经网络',
  'convolution|卷积',
  'pooling|汇聚|池化',
  'computational complexity|计算复杂度|计算复杂性',
  'maximum path length|最大路径长度',
  'dimension|dimensions|维度',
  'square root|平方根',
  'sine|正弦',
  'cosine|余弦',
  'scaling|rescale|缩放',
  'parallel computation|parallelism|并行计算|并行',
  'generalization|泛化',
  'supervised learning|监督学习',
  'unsupervised learning|无监督学习',
  'reinforcement learning|强化学习',
  'classification|分类',
  'regression|回归',
  'probability distribution|概率分布',
  'conditional probability|条件概率',
  'maximum likelihood|最大似然',
  'entropy|熵',
  'harmonic mean|调和平均',
  'weighted average|加权平均',
  'kernel regression|核回归',
]

/** Only a few terms of one question are widened, so a long question cannot pull in passages about everything. */
const MAX_TERMS = 3
/** Only a few spellings of one term are added. */
const MAX_COUNTERPARTS = 3

const LATIN = /[a-z]/u

interface Term {
  readonly english: readonly string[]
  readonly chinese: readonly string[]
  /** One pattern per English spelling: whole words, with any space, hyphen or underscore between them. */
  readonly patterns: readonly RegExp[]
}

/**
 * `compute` remembering its last `size` answers, for work asked again and again of one question while its passages are
 * weighed. Each answer is shared, so it must never be changed.
 */
function remembered<T>(compute: (key: string) => T, size: number): (key: string) => T {
  const known = new Map<string, T>()
  return (key) => {
    if (known.has(key)) return known.get(key) as T
    const value = compute(key)
    if (known.size >= size) known.delete(known.keys().next().value as string)
    known.set(key, value)
    return value
  }
}

/** A spelling's pattern; the same object each time, so `everyOf` keeps its global copy. */
const patternOf = remembered((form: string): RegExp => {
  const words = form.split(/[\s-]+/u).map((word) => word.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
  // A plural (`attention heads`, `transformers`) is the same term.
  const source = `(?<![a-z0-9])${words.join('[\\s_-]*')}(?:e?s)?(?![a-z0-9])`
  return new RegExp(source, 'u')
}, 1024)

/**
 * Every place a pattern matches `text`. `matchAll` works on a copy, so the shared global pattern is never moved on.
 */
function matchesOf(pattern: RegExp, text: string): IterableIterator<RegExpExecArray> {
  return text.matchAll(everyOf(pattern))
}

const GLOBAL = new WeakMap<RegExp, RegExp>()

function everyOf(pattern: RegExp): RegExp {
  let every = GLOBAL.get(pattern)
  if (every === undefined) {
    every = new RegExp(pattern.source, 'gu')
    GLOBAL.set(pattern, every)
  }
  return every
}

/**
 * Whether the words a pattern matched at `at` to `end` are part of a longer name in code (`bias` in `v_bias_corr`,
 * `mask` in `attn_mask`), which names something of its own rather than the term.
 */
function inName(text: string, at: number, end: number): boolean {
  return (
    /[a-z0-9]_$/u.test(text.slice(Math.max(0, at - 2), at)) ||
    /^_[a-z0-9]/u.test(text.slice(end, end + 2))
  )
}

/** The first place a term's pattern matches `text` outside a name in code. */
function firstMatch(pattern: RegExp, text: string): RegExpExecArray | undefined {
  for (const match of matchesOf(pattern, text)) {
    if (!inName(text, match.index, match.index + match[0].length)) return match
  }
  return undefined
}

const ALL: readonly Term[] = TERMS.map((line) => {
  const forms = line.split('|')
  const english = forms.filter((form) => LATIN.test(form))
  return {
    english,
    chinese: forms.filter((form) => !LATIN.test(form)),
    patterns: english.map(patternOf),
  }
})

/** Every English spelling of every term, longest first, so a longer term is found before one inside it. */
const SPELLINGS = ALL.flatMap((term) =>
  term.english.map((form, index) => ({ term, form, pattern: term.patterns[index] as RegExp })),
).sort((left, right) => right.form.length - left.form.length)

/** Blanks what `match` covers, so a shorter term cannot match across the gap. */
function blanked(text: string, match: RegExpExecArray): string {
  const at = match.index
  return `${text.slice(0, at)}${' '.repeat(match[0].length)}${text.slice(at + match[0].length)}`
}

/**
 * The shorter glossary terms written inside an English term of several words whose Chinese the term's own Chinese
 * is built on: `bias` (`偏差`) in `bias correction` (`偏差校正`). A passage that never writes the whole term may still
 * write such a part, as the Adam chapter writes `初始偏差` and never `偏差校正`. A part the Chinese term is not built on
 * names something else: `attention head` (`注意力头`) inside `multiple attention heads` (`多头注意力`) is one head.
 */
function partsOf(
  form: string,
  chinese: readonly string[],
): readonly { readonly term: Term; readonly form: string }[] {
  return partsRemembered(JSON.stringify([form, chinese]))
}

/** `partsOf`, read once for each term and its Chinese spellings: it tries every spelling of the glossary. */
const partsRemembered = remembered((key: string) => {
  const [form, chinese] = JSON.parse(key) as [string, string[]]
  return findParts(form, chinese)
}, 256)

function findParts(
  form: string,
  chinese: readonly string[],
): readonly { readonly term: Term; readonly form: string }[] {
  let rest = form
  const parts: { readonly term: Term; readonly form: string }[] = []
  for (const { term, pattern } of SPELLINGS) {
    if (parts.some((part) => part.term === term)) continue
    const match = firstMatch(pattern, rest)
    if (match === undefined || match[0].length === form.length) continue
    rest = blanked(rest, match)
    if (
      term.chinese.some((part) => chinese.some((whole) => whole !== part && whole.includes(part)))
    )
      parts.push({ term, form: match[0] })
  }
  return parts
}

const CHINESE_FORMS: readonly string[] = [...new Set(ALL.flatMap((term) => term.chinese))]

function normalized(text: string): string {
  return text.normalize('NFKC').toLowerCase()
}

/** Marks a glossary term in the index, so it is its own word there and no question's word can match it by accident. */
export const TERM_PREFIX = 'term:'

/**
 * The glossary's Chinese terms a passage holds, one word per occurrence, each marked with `TERM_PREFIX`.
 *
 * Indexed so a term's Chinese spelling is one word to look up, not the several character pairs it tokenizes to, which
 * would count as several matched words and outweigh the question's own.
 */
export function glossaryWords(text: string): string[] {
  const words: string[] = []
  const plain = normalized(text)
  for (const form of CHINESE_FORMS) {
    for (let at = plain.indexOf(form); at !== -1; at = plain.indexOf(form, at + form.length)) {
      words.push(`${TERM_PREFIX}${form}`)
    }
  }
  return words
}

/** An English term of a question, and how Chinese text writes it. */
export interface Counterpart {
  /** The spelling the question used. */
  readonly found: string
  readonly chinese: readonly string[]
  /** Set for a shorter term inside one the question names (`bias` in `bias correction`), which says less. */
  readonly part?: true
}

/**
 * The glossary terms a question names in English, longest spelling first, with their Chinese spellings.
 *
 * Only English is widened to Chinese. A Chinese question already meets Chinese prose, and the English a Chinese
 * course holds is mostly names in its code, so widening the other way brought code ahead of the explanation. A term
 * the question already writes in Chinese too (`偏差校正（bias correction）`) needs nothing added, and a term inside
 * a longer one that matched (`attention` inside `self-attention`) is not counted again.
 */
export function counterparts(question: string): readonly Counterpart[] {
  return counterpartsRemembered(question)
}

/** `counterparts`, read once for a question asked of many passages: it tries every spelling of the glossary. */
const counterpartsRemembered = remembered(findCounterparts, 32)

function findCounterparts(question: string): readonly Counterpart[] {
  const whole = normalized(question)
  let rest = whole
  const found: { readonly at: number; readonly term: Term; readonly form: string }[] = []
  for (const { term, pattern } of SPELLINGS) {
    if (found.some((kept) => kept.term === term)) continue
    const match = firstMatch(pattern, rest)
    if (match === undefined) continue
    // Blanked rather than cut, so a shorter term cannot match across the gap.
    rest = blanked(rest, match)
    if (term.chinese.length === 0 || term.chinese.some((chinese) => whole.includes(chinese)))
      continue
    found.push({ at: match.index, term, form: match[0] })
  }
  const named = found.sort((left, right) => left.at - right.at).slice(0, MAX_TERMS)
  // A shorter term inside one named (`bias` in `bias correction`) comes after, marked as only part of it.
  const parts: { readonly term: Term; readonly form: string }[] = []
  for (const part of named.flatMap(({ term, form }) => partsOf(form, term.chinese))) {
    if (
      part.term.chinese.length === 0 ||
      part.term.chinese.some((chinese) => whole.includes(chinese))
    )
      continue
    if (
      named.some((kept) => kept.term === part.term) ||
      parts.some((kept) => kept.term === part.term)
    )
      continue
    parts.push(part)
  }
  return [
    ...named.map(({ term, form }) => ({
      found: form,
      chinese: term.chinese.slice(0, MAX_COUNTERPARTS),
    })),
    ...parts.map(({ term, form }) => ({
      found: form,
      chinese: term.chinese.slice(0, MAX_COUNTERPARTS),
      part: true as const,
    })),
  ]
}

/**
 * How many of the question's distinct words a passage holds, and out of how many.
 *
 * An English term of the question that the passage lacks is still found when the passage writes it in Chinese: each
 * of its words the passage lacks counts once, so `randomized truncation` met by `随机截断` is the two words the
 * question wrote, not one of them. Never more than that, however many spellings the passage holds, so a term's other
 * spellings cannot make a passage look more on topic than the question's own words would.
 */
export function sharedWords(
  question: string,
  text: string,
): { readonly found: number; readonly of: number } {
  const wanted = wordsOf(question)
  if (wanted.size === 0) return { found: 0, of: 0 }
  const present = wordsOf(text)
  let found = 0
  for (const word of wanted) if (present.has(word)) found += 1
  const plain = normalized(text)
  const credited = new Set<string>()
  for (const { found: form, chinese } of counterparts(question)) {
    if (!chinese.some((spelling) => plain.includes(spelling))) continue
    for (const word of tokenize(form)) {
      if (!wanted.has(word) || present.has(word) || credited.has(word)) continue
      credited.add(word)
      found += 1
    }
  }
  return { found: Math.min(found, wanted.size), of: wanted.size }
}

/**
 * The distinct words of a text, read once for a question weighed against many passages and for a passage weighed again
 * by each question that finds it.
 */
const wordsOf = remembered((text: string): ReadonlySet<string> => new Set(tokenize(text)), 512)

/** Whether a passage writes a term of a question: as one of its words in English or code, whole in Chinese. */
function writesTerm(term: string, plain: string, present: ReadonlySet<string>): boolean {
  return LATIN.test(term) ? present.has(term) : plain.includes(term)
}

/**
 * How many of the question's terms (see `questionTerms`) a passage writes: a term in English or code as a word of the
 * passage, a Chinese one written whole. Character pairs do not count here, so `积` and `大小` (from `点积` and
 * `批量大小`) are not two words of `卷积核大小怎么选`, and a passage on `卷积` does not hold `卷积核`. A glossary term
 * the passage writes only in another spelling (`perplexity` as `困惑度`, `马尔可夫假设` as `马尔可夫性质`) counts once.
 * A glossary term the question writes in English is one term, not its words: `language modeling` met by `语言模型`
 * is one, not also `language` from a label in the passage, and `vanishing gradients` met by `梯度消失` is one too.
 * Such a term the passage never writes whole still counts once when it writes a shorter term inside it: `bias
 * correction` met by `初始偏差`.
 */
export function sharedTerms(question: string, text: string): number {
  const plain = normalized(text)
  const writes = (spelling: string): boolean =>
    LATIN.test(spelling) ? patternOf(spelling).test(plain) : plain.includes(spelling)
  const present = wordsOf(text)
  const english = glossaryIn(question).filter((term) => LATIN.test(term.text.toLowerCase()))
  let found = english.filter(
    (term) =>
      term.spellings.some(writes) ||
      // Not written whole, a term still counts once when the passage writes a shorter term inside it.
      partsOf(
        normalized(term.text),
        term.spellings.filter((spelling) => !LATIN.test(spelling)),
      ).some((part) => spellingsOfTerm(part.term).some(writes)),
  ).length
  let rest = question
  for (const term of english) {
    rest = `${rest.slice(0, term.at)}${' '.repeat(term.text.length)}${rest.slice(term.at + term.text.length)}`
  }
  question = rest
  for (const term of questionTerms(question)) {
    if (writesTerm(term, plain, present)) found += 1
    else {
      // Characters joined back into one term may be two terms the glossary knows (`缩放点积` as `缩放` and `点积`).
      const parts = glossaryIn(term)
      if (parts.length < 2 || parts.reduce((sum, part) => sum + part.text.length, 0) < term.length)
        continue
      found += parts.filter((part) => part.spellings.some(writes)).length
    }
  }
  for (const term of glossaryIn(question)) {
    if (!writes(normalized(term.text)) && term.spellings.some(writes)) found += 1
  }
  return found
}

/**
 * Whether a passage holds everything a short question asks about and one of those words is strong: precise enough
 * that, alone, it says what the question is about. A glossary term is strong in either language (`perplexity` meets
 * `困惑度`); any other word is strong when it could name an idea (see `contentWords`) and `rare` says the space seldom
 * writes it. Generic words (`model`, `是什么`) are never strong and are not asked for, so `什么是 perplexity` is
 * carried by `困惑度` alone, while `梯度裁剪是什么` is not carried by a passage that only writes `梯度`. A character
 * left alone by the segmenter (`算` in `v_bias_corr 是怎么算的`) is not asked for either (see `questionTerms`).
 */
export function sharesStrongWord(
  question: string,
  text: string,
  rare: (word: string) => boolean,
): boolean {
  const plain = normalized(text)
  const times = (spelling: string): number =>
    LATIN.test(spelling)
      ? [...matchesOf(patternOf(spelling), plain)].length
      : plain.split(spelling).length - 1
  const timesOf = (spellings: readonly string[]): number =>
    spellings.reduce((sum, spelling) => sum + times(spelling), 0)
  const terms = glossaryIn(question)
  if (!terms.every((term) => timesOf(term.spellings) > 0)) return false
  // The words a glossary term spells are that term, already looked for in all its spellings.
  let rest = question
  for (const term of terms) {
    rest = `${rest.slice(0, term.at)}${' '.repeat(term.text.length)}${rest.slice(term.at + term.text.length)}`
  }
  const present = wordsOf(text)
  if (!questionTerms(rest).every((term) => writesTerm(term, plain, present))) return false
  const words = contentWords(rest)
  // Written once, a word is only mentioned (`…语言、视觉、语音和强化学习领域`); a passage about it writes it again.
  return (
    terms.some((term) => timesOf(term.spellings) >= 2) ||
    words.some(({ word, strong }) => strong && rare(word) && timesOf([word]) >= 2)
  )
}

/**
 * How many times a chapter writes a term before the term counts as what the chapter is about. On eight chapters of a
 * Chinese textbook, 3 to 10 answered the same questions and no question that should go unanswered.
 */
const SUBJECT_TIMES = 5

/**
 * Whether a glossary term of the question that a passage does not write is what the passage's chapter is about:
 * written there `SUBJECT_TIMES` times or more, in any spelling. A chapter on recurrent networks explains their
 * vanishing gradients in a passage that only says `梯度消失`, the chapter having said `循环神经网络` all along. The
 * chapter (see `chapterAt`), not the whole file, so a book in one file is not about every term it holds.
 */
export function aboutTermOf(question: string, text: string, chapter: string): boolean {
  const plain = normalized(text)
  const whole = normalized(chapter)
  const times = (spelling: string, within: string): number =>
    LATIN.test(spelling)
      ? [...matchesOf(patternOf(spelling), within)].length
      : within.split(spelling).length - 1
  return glossaryIn(question).some(
    (term) =>
      term.spellings.every((spelling) => times(spelling, plain) === 0) &&
      term.spellings.reduce((sum, spelling) => sum + times(spelling, whole), 0) >= SUBJECT_TIMES,
  )
}

/** A glossary term written in a text: where, as the text spells it, and every spelling the term has. */
export interface GlossaryMatch {
  readonly text: string
  readonly at: number
  readonly spellings: readonly string[]
}

const spellingsOfTerm = (term: Term): readonly string[] => [...term.english, ...term.chinese]

/**
 * The glossary terms a text writes, in either language, in order. Where two overlap, the longer one stands
 * (`缩放点积注意力`, not the `注意力` inside it), so each place in the text is one term.
 */
export function glossaryIn(text: string): readonly GlossaryMatch[] {
  return glossaryRemembered(text)
}

/** `glossaryIn`, read once for a question weighed against many passages. */
const glossaryRemembered = remembered(findGlossary, 256)

function findGlossary(text: string): readonly GlossaryMatch[] {
  const plain = text.toLowerCase()
  const found: { readonly at: number; readonly end: number; readonly term: Term }[] = []
  for (const term of ALL) {
    for (const form of term.chinese) {
      for (let at = plain.indexOf(form); at !== -1; at = plain.indexOf(form, at + form.length)) {
        found.push({ at, end: at + form.length, term })
      }
    }
    for (const pattern of term.patterns) {
      for (const match of matchesOf(pattern, plain)) {
        if (inName(plain, match.index, match.index + match[0].length)) continue
        found.push({ at: match.index, end: match.index + match[0].length, term })
      }
    }
  }
  const kept: typeof found = []
  for (const match of found.sort((left, right) => right.end - right.at - (left.end - left.at))) {
    if (kept.some((held) => match.at < held.end && held.at < match.end)) continue
    kept.push(match)
  }
  return kept
    .sort((left, right) => left.at - right.at)
    .map(({ at, end, term }) => ({
      text: text.slice(at, end),
      at,
      spellings: spellingsOfTerm(term),
    }))
}

/**
 * Every spelling, in both languages, of the glossary terms a word is one spelling of: `注意力` gives `attention`
 * too. Empty for a word the glossary does not hold.
 */
export function spellingsOf(word: string): readonly string[] {
  const plain = normalized(word).trim()
  if (plain === '') return []
  const spellings = new Set<string>()
  for (const term of ALL) {
    const spelt =
      term.chinese.includes(plain) ||
      term.patterns.some((pattern) => new RegExp(`^(?:${pattern.source})$`, 'u').test(plain))
    if (spelt) for (const form of spellingsOfTerm(term)) spellings.add(form)
  }
  return [...spellings]
}
