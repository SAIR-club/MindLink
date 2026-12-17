/**
 * The words a text is searched by, in Chinese and in English alike.
 *
 * `Intl.Segmenter` finds Chinese words with no dictionary of ours and no native module. It may cut a question and a
 * passage differently, so every run of Chinese characters also yields its character pairs, which still meet.
 */

const SEGMENTER = new Intl.Segmenter('zh', { granularity: 'word' })

/** Words that say nothing about what a passage is about, so a question made of them matches nothing. */
const STOP_WORDS: ReadonlySet<string> = new Set(
  (
    'the a an of to in on at is are was were be been it its this that these those and or but if then for with as by ' +
    'from what which who whom how why when where do does did can could should would will i you he she they we me my ' +
    'your about into than there here not no so such ' +
    '的 了 和 与 及 或 是 在 有 就 都 而 也 很 吗 呢 吧 啊 着 过 把 被 对 从 到 为 以 于 之 其 这 那 这个 那个 这些 那些 ' +
    '什么 怎么 怎样 为什么 如何 哪些 哪个 是否 可以 能够 一个 一些 我 你 他 她 它 我们 你们 他们 请问 告诉 一下'
  ).split(' '),
)

/** Characters that only glue words together, so a character pair across one is not a word. */
const PARTICLES = /[的了和与及或是在就都而也很吗呢吧啊着把被这那我你他她它么什怎]/u
const CJK_RUN = /[㐀-鿿]{2,}/gu

const GREEK =
  'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega'.split(
    ' ',
  )
/** Where a lowercase Greek letter stands in `GREEK`; `ς` sits between `ρ` and `σ`. */
function greekIndex(letter: string): number {
  const code = letter.codePointAt(0) ?? 0
  return code - 0x3b1 - (code > 0x3c2 ? 1 : 0)
}

/** `β` and `\\beta` both read as `beta`; any other TeX command (`\\mathbf`, `\\frac`) is markup, not a word. */
function plainMath(text: string): string {
  return text
    .replace(
      /(?:\\([a-z]+)|([α-ω]))_(?:\{([0-9])\}|([0-9])(?![0-9]))/gu,
      (whole, command?: string, letter?: string, braced?: string, bare?: string) => {
        // `\\beta_1` and `β_1` also read as `beta1`, as code and English prose write the name.
        const name = command ?? GREEK[greekIndex(letter ?? '')] ?? ''
        return GREEK.includes(name) ? ` ${name} ${name}${braced ?? bare ?? ''} ` : whole
      },
    )
    .replace(/[α-ω]/gu, (letter) => {
      return ` ${GREEK[greekIndex(letter)] ?? ''} `
    })
    .replace(/\\([a-z]+)/gu, (_command, name: string) => (GREEK.includes(name) ? ` ${name} ` : ' '))
}

/**
 * An Obsidian callout's type (`> [!warning]-`) and a task's box (`- [x]`): how the note looks, not what the passage
 * says.
 */
const NOTE_MARKUP = /\[![a-z][\w-]*\][+-]?|^([ \t>]*(?:[*+-]|\d{1,3}[.)])[ \t]+)\[[ x]\]/gmu

const normalizedOf = (text: string): string =>
  plainMath(
    text
      .normalize('NFKC')
      .toLowerCase()
      .replace(NOTE_MARKUP, (_, item?: string) => `${item ?? ''} `),
  )

/** The searchable words of `text`, lowercased, in order, with repeats. */
export function tokenize(text: string): string[] {
  const normalized = normalizedOf(text)
  const tokens = segmented(normalized)
  // The segmenter cuts a term it does not know into single characters (`缩放点积` as `缩/放/点/积`), and may cut a
  // question and a passage differently. Character pairs over the whole run meet either way.
  for (const [run] of normalized.matchAll(CJK_RUN)) {
    for (let index = 0; index + 2 <= run.length; index += 1) {
      const pair = run.slice(index, index + 2)
      if (PARTICLES.test(pair) || STOP_WORDS.has(pair)) continue
      tokens.push(pair)
    }
  }
  return tokens
}

/** The words the segmenter finds in already normalized text, without stop words, with the parts of names in code. */
function segmented(normalized: string): string[] {
  const tokens: string[] = []
  for (const { segment, isWordLike } of SEGMENTER.segment(normalized)) {
    if (isWordLike !== true || STOP_WORDS.has(segment)) continue
    tokens.push(segment)
    // A name in code (`masked_softmax`, `nn.LayerNorm`) is also found by its parts.
    if (/[._]/u.test(segment) && /[a-z]/u.test(segment)) {
      for (const part of segment.split(/[._]+/u)) {
        if (part !== '' && !STOP_WORDS.has(part)) tokens.push(part)
      }
    }
  }
  return tokens
}

/**
 * Words that are not stop words but still name no one idea (`model`, `方法`, `讲`), so they never carry a question to a
 * passage on their own, however rarely a space happens to write them.
 */
const GENERIC_WORDS: ReadonlySet<string> = new Set(
  (
    'model models method methods data example examples problem problems result results thing things way ways work ' +
    'works use used using mean means meaning question questions answer answers chapter section part parts content ' +
    'contents summary summarize introduction introduce overview idea ideas concept concepts difference differences ' +
    'different explain explanation define definition purpose role function value values number numbers time step ' +
    'steps type types kind kinds case cases point points also need needs make makes get gets one two first new good ' +
    'best like just more most other some any each many much very well really still even only learn learning study ' +
    'text book paper article note notes topic topics talk talks say says said tell main important help ' +
    '模型 方法 数据 问题 结果 例子 东西 内容 意思 作用 区别 原理 概念 定义 介绍 总结 讲讲 讲解 解释 部分 章节 本章 ' +
    '这章 这节 文章 材料 笔记 学习 理解 知道 应该 需要 时候 情况 不同 一样 主要 重要 用途 用处 功能 目的 关系 影响 ' +
    '优点 缺点 步骤 过程 计算 使用 实现 代码 例如 比如 可能 为何 哪里 哪儿 多少 几个 多个 怎么样 有用 看看 一下 下面 ' +
    '上面 文中 书中 这里 讲了 说了 意义 用法 作者 知识 主题 话题'
  ).split(' '),
)

/** Whether a word is one of the generic words that name no one idea (`model`, `方法`, `use`). */
export function isGeneric(word: string): boolean {
  return GENERIC_WORDS.has(word)
}

/**
 * The words of a question that say what it is about: what the segmenter finds, less stop words and generic words.
 * Each one is marked `strong` when it could name one idea by itself: a word in code or English of three letters or
 * more, or a Chinese word of two characters or more found whole. Character pairs are left out, since a pair can
 * straddle two words. Whether a strong word is rare enough to count is the caller's to judge.
 */
export function contentWords(text: string): { readonly word: string; readonly strong: boolean }[] {
  const normalized = normalizedOf(text)
  const kept = new Set(
    segmented(normalized).filter(
      (word) =>
        !GENERIC_WORDS.has(word) &&
        /[a-z]{2}|[㐀-鿿]/u.test(word) &&
        !(word.length === 1 && PARTICLES.test(word)),
    ),
  )
  return [...kept].map((word) => ({
    word,
    strong: /^(?=.*[a-z])[a-z0-9_.+-]{3,}$/u.test(word) || /^[㐀-鿿]{2,}$/u.test(word),
  }))
}

/**
 * The terms of a question, for counting how many of them a passage shares: each word the segmenter finds whole, and
 * each run of single characters it left (`卷积核` cut as `卷/积/核`) joined back into the one term it spells. Stop
 * words, generic words, words built on a particle (`中的`), and a character or letter left alone (`用`, `q`) are left
 * out, since none names an idea by itself. Unlike `tokenize`, there are no character pairs: `卷积核` is one term, not
 * `卷积` and `积核`, and `强化学习` is not also `化学`.
 */
export function questionTerms(text: string): string[] {
  const normalized = normalizedOf(text)
  const terms = new Set<string>()
  let run = ''
  const keep = (word: string) => {
    if (!STOP_WORDS.has(word) && !GENERIC_WORDS.has(word)) terms.add(word)
  }
  for (const { segment, isWordLike } of SEGMENTER.segment(normalized)) {
    if (
      isWordLike === true &&
      /^[㐀-鿿]$/u.test(segment) &&
      !STOP_WORDS.has(segment) &&
      !PARTICLES.test(segment)
    ) {
      run += segment
      continue
    }
    if (run.length >= 2) keep(run)
    run = ''
    if (isWordLike !== true) continue
    if (/^[㐀-鿿]+$/u.test(segment) ? !/[的了]/u.test(segment) : /[a-z]{2}/u.test(segment))
      keep(segment)
  }
  if (run.length >= 2) keep(run)
  return [...terms]
}

/** How many of `query`'s distinct words appear in `text`, from 0 to 1; 0 for a query with no words. */
export function coverage(query: string, text: string): number {
  const wanted = new Set(tokenize(query))
  if (wanted.size === 0) return 0
  const present = new Set(tokenize(text))
  let found = 0
  for (const word of wanted) if (present.has(word)) found += 1
  return found / wanted.size
}
