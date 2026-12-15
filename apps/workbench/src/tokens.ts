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
/** `β` and `\\beta` both read as `beta`; any other TeX command (`\\mathbf`, `\\frac`) is markup, not a word. */
function plainMath(text: string): string {
  return text
    .replace(/[α-ω]/gu, (letter) => {
      // `ς` sits between `ρ` and `σ`.
      const code = letter.codePointAt(0) ?? 0
      return ` ${GREEK[code - 0x3b1 - (code > 0x3c2 ? 1 : 0)] ?? ''} `
    })
    .replace(/\\([a-z]+)/gu, (_command, name: string) => (GREEK.includes(name) ? ` ${name} ` : ' '))
}

/** The searchable words of `text`, lowercased, in order, with repeats. */
export function tokenize(text: string): string[] {
  const normalized = plainMath(text.normalize('NFKC').toLowerCase())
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

/** How many of `query`'s distinct words appear in `text`, from 0 to 1; 0 for a query with no words. */
export function coverage(query: string, text: string): number {
  const wanted = new Set(tokenize(query))
  if (wanted.size === 0) return 0
  const present = new Set(tokenize(text))
  let found = 0
  for (const word of wanted) if (present.has(word)) found += 1
  return found / wanted.size
}
