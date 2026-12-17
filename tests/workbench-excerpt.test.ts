import {
  buildAnkiExport,
  buildExportNotes,
  clozeCues,
  excerptOf,
  plainMarkup,
  readAgain,
  type Citation,
  type HeldNode,
  type Question,
} from '@mindlink/workbench'
import { describe, expect, it } from 'vitest'

// A d2l-like passage: a heading and its label, hard-wrapped Chinese prose with d2l's bracket-bold, an English number
// with a full stop in it, a formula, a fenced code block with a tab line, a picture and a role.
const PASSAGE = [
  '## [**缩放点积注意力**]',
  ':label:`subsec_dot-attention`',
  '',
  '使用点积可以得到计算效率更高的评分函数，',
  '但是点积操作要求查询和键具有相同的长度$d$。',
  '假设查询和键的所有元素都是独立的随机变量，',
  '并且都满足零均值和单位方差，那么两个向量的点积的均值为$0$，方差为$d$。',
  '为确保无论向量长度如何，点积的方差在不考虑向量长度的情况下仍然是$1$，',
  '我们再将点积除以$\\sqrt{d}$，则*缩放点积注意力*（scaled dot-product attention）评分函数为：',
  '',
  '$$a(\\mathbf q, \\mathbf k) = \\mathbf{q}^\\top \\mathbf{k}  /\\sqrt{d}.$$',
  '',
  '下面的缩放点积注意力的实现使用了暂退法进行模型正则化，丢弃率取 0.5 时效果最好！',
  '见 :numref:`fig_qkv` 的说明。',
  '',
  '![查询、键和值](../img/qkv.svg)',
  '',
  '```{.python .input}',
  '#@tab pytorch',
  'class DotProductAttention(nn.Module):',
  '    """缩放点积注意力。"""',
  '    def forward(self, queries, keys, values):',
  '        return torch.bmm(self.dropout(weights), values)',
  '```',
].join('\n')

const citation = (quote: string, extra: Partial<Citation> = {}): Citation => ({
  n: 1,
  materialId: 'm',
  title: '注意力评分函数.md',
  materialVersion: 1,
  start: 100,
  end: 100 + quote.length,
  line: 1,
  page: 3,
  quote,
  ...extra,
})

describe('plainMarkup', () => {
  it('takes off d2l and Markdown markup and keeps formulas whole', () => {
    expect(plainMarkup('[**缩放点积注意力**]')).toBe('缩放点积注意力')
    expect(plainMarkup('称为*多头注意力*（multihead attention）\n :cite:`Vaswani.2017`。')).toBe(
      '称为多头注意力（multihead attention）。',
    )
    expect(plainMarkup('见[这里](../x.md)和`code`，**粗体**', 'text')).toBe('见这里和code，粗体')
    expect(plainMarkup('长度$d$的向量 $a*b$', 'anki')).toBe('长度\\(d\\)的向量 \\(a*b\\)')
    expect(plainMarkup('长度$d$', 'tex')).toBe('长度$d$')
    expect(plainMarkup('two\nlines')).toBe('two lines')
  })
})

describe('excerptOf', () => {
  it('finds the sentence a blank was cut from and adds at most one neighbour', () => {
    const cues = clozeCues('填空：那么两个向量的点积的均值为$0$，方差为____。', '$d$', '点积')
    // The blank's sentence is found across hard-wrapped lines, with the sentence before it as its one neighbour.
    const excerpt = excerptOf(PASSAGE, cues, { math: 'text', neighbours: 'one' })!
    expect(excerpt.text).toBe(
      '使用点积可以得到计算效率更高的评分函数，但是点积操作要求查询和键具有相同的长度d。' +
        '假设查询和键的所有元素都是独立的随机变量，并且都满足零均值和单位方差，那么两个向量的点积的均值为0，方差为d。',
    )
    expect(PASSAGE.slice(excerpt.start, excerpt.end)).toContain('并且都满足零均值')
    expect(excerpt.text).not.toMatch(/缩放点积注意力\*\*|label|```/u)
  })

  it('splits Chinese sentences on 。！？ but not on the full stop in 0.5', () => {
    const excerpt = excerptOf(
      PASSAGE,
      { about: '暂退法 丢弃率', answer: '暂退法' },
      { math: 'text', neighbours: 'none' },
    )!
    expect(excerpt.text).toBe(
      '下面的缩放点积注意力的实现使用了暂退法进行模型正则化，丢弃率取 0.5 时效果最好！',
    )
  })

  it('keeps a formula the sentence introduces whole, and never shows code the answer is not in', () => {
    const excerpt = excerptOf(
      PASSAGE,
      { about: '缩放点积注意力 评分函数 除以' },
      { math: 'anki', neighbours: 'one' },
    )!
    expect(excerpt.text).toContain(
      '评分函数为：\n\\[a(\\mathbf q, \\mathbf k) = \\mathbf{q}^\\top \\mathbf{k}  /\\sqrt{d}.\\]',
    )
    expect(excerpt.text).not.toMatch(/class|torch|#@tab/u)
  })

  it('shows a code block whole when only the code holds the answer', () => {
    const excerpt = excerptOf(
      PASSAGE,
      { about: 'bmm', answer: 'torch.bmm' },
      { math: 'text', neighbours: 'one' },
    )!
    expect(excerpt.text).toMatch(
      /^class DotProductAttention[\s\S]*torch\.bmm\(self\.dropout\(weights\), values\)$/u,
    )
    expect(excerpt.text).not.toMatch(/```|#@tab/u)
  })

  it('reads a quote that starts inside a code block as code, and drops half a formula', () => {
    const cut = 'x = torch.ones(2)\nreturn x\n```\n\n这里的张量全是1。\n\n$$\\begin{aligned}a'
    const excerpt = excerptOf(cut, { about: '张量' }, { math: 'text', neighbours: 'one' })!
    expect(excerpt.text).toBe('这里的张量全是1。')
    expect(
      excerptOf(
        '```python\nprint(1)\n```',
        { about: 'print' },
        { math: 'text', neighbours: 'one' },
      ),
    ).toBeUndefined()
  })
})

describe('a slide', () => {
  const SLIDE = [
    'RMSProp',
    '• 用梯度平方的指数加权平均代替累加',
    '◦ 解决了 AdaGrad 学习率过早变小的问题',
    '- 常用衰减率 0.9',
  ].join('\n')

  it('reads back one point, without its bullet or the title', () => {
    const cues = clozeCues('填空：解决了 ____ 学习率过早变小的问题', 'AdaGrad', '学习率')
    expect(excerptOf(SLIDE, cues, { math: 'text', neighbours: 'one' })?.text).toBe(
      '解决了 AdaGrad 学习率过早变小的问题',
    )
    expect(plainMarkup('▪ 常用衰减率 0.9')).toBe('常用衰减率 0.9')
  })
})

describe('Anki backs', () => {
  it('show the sentence that matters, markup off, with the title and page, never a cut code block', () => {
    const quote = citation(PASSAGE)
    const cloze: Question = {
      kind: 'cloze',
      prompt: '填空：下面的缩放点积注意力的实现使用了____进行模型正则化，丢弃率取 0.5 时效果最好！',
      answer: '暂退法',
      citation: quote,
    }
    const code = citation('```{.python .input}\n#@tab pytorch\nx = 1\n```', { page: 4 })
    const exported = buildAnkiExport({
      spaceName: 'd2l',
      items: [
        { label: '缩放点积注意力用暂退法正则化', quotes: [quote], status: 'shaky', cloze },
        { label: '只有代码', quotes: [code], status: 'untested' },
      ],
    })
    const [first, second] = exported.text.trimEnd().split('\n').slice(4)
    const back = first!.split('\t')[1]!
    expect(back).toBe(
      '答案：暂退法<br><br>' +
        '下面的缩放点积注意力的实现使用了暂退法进行模型正则化，丢弃率取 0.5 时效果最好！见的说明。' +
        '<br>—— 《注意力评分函数.md》 第 3 页',
    )
    expect(back).toContain('—— 《注意力评分函数.md》 第 3 页')
    expect(back).not.toMatch(/\*\*|label|```|class|#@tab|:numref:/u)
    expect([...back].length).toBeLessThan(400)
    // A card is never only its front.
    expect(second!.split('\t')[1]).toBe(
      '（引用的是代码，见原文）<br>—— 《注意力评分函数.md》 第 4 页',
    )
  })
})

describe('read again', () => {
  it('starts at the sentence that matters with a short lead-in, not at the heading', () => {
    const quote = citation(PASSAGE)
    const question: Question = {
      kind: 'cloze',
      prompt: '填空：见 :numref:`fig_qkv` 的____。',
      answer: '说明',
      citation: quote,
    }
    const focus = readAgain(question)!
    expect(focus.text).toBe(
      '下面的缩放点积注意力的实现使用了暂退法进行模型正则化，丢弃率取 0.5 时效果最好！见的说明。',
    )
    expect(PASSAGE.slice(focus.start, focus.end)).toBe(
      '下面的缩放点积注意力的实现使用了暂退法进行模型正则化，丢弃率取 0.5 时效果最好！\n见 :numref:`fig_qkv` 的说明。',
    )
    expect(focus.text).not.toContain('缩放点积注意力**')
  })
})

describe('Markdown export topics', () => {
  const node = (nodeId: string, label: string, topics: HeldNode['topics']): HeldNode => ({
    nodeId,
    label,
    type: 'claim',
    author: 'me',
    understanding: [],
    relations: [],
    elsewhere: [],
    withdrawn: false,
    conflict: false,
    openChallenges: 0,
    topics,
  })

  it('names topics without markup and folds boilerplate headings into the material, losing no item', () => {
    const one = { materialId: 'a', title: '注意力评分函数.md' }
    const two = { materialId: 'b', title: '多头注意力.md' }
    const result = buildExportNotes({
      spaceName: 'd2l',
      exportedAt: 0,
      actor: 'me',
      nodes: [
        node('n1', '点积要缩放', [{ ...one, section: '[**缩放点积注意力**]' }]),
        node('n2', '小结一', [{ ...one, section: '小结' }]),
        node('n3', '小结二', [{ ...two, section: '小结' }]),
        node('n4', '练习题', [
          { ...two, section: '练习' },
          { ...two, section: 'Exercises' },
        ]),
        node('n5', '总结', [{ ...one, section: 'Summary (2)' }]),
      ],
      confirmedAt: new Map(),
      threadTitle: () => undefined,
      authorName: () => undefined,
    })
    const files = new Map(result.files.map(({ path, text }) => [path, text]))
    const topics = [...files.keys()].filter((path) => path.startsWith('主题/')).sort()
    expect(topics).toEqual([
      '主题/多头注意力.md.md',
      '主题/注意力评分函数.md.md',
      '主题/缩放点积注意力.md',
    ])
    expect(files.get('主题/缩放点积注意力.md')).toBe('# 缩放点积注意力\n\n- [[点积要缩放]]\n')
    expect(files.get('主题/注意力评分函数.md.md')).toBe(
      '# 注意力评分函数.md\n\n- [[小结一]]\n- [[总结]]\n',
    )
    expect(files.get('主题/多头注意力.md.md')).toBe(
      '# 多头注意力.md\n\n- [[小结二]]\n- [[练习题]]\n',
    )
    expect(files.get('理解/练习题.md')).toContain('topics: ["多头注意力.md"]')
    expect(files.get('理解/点积要缩放.md')).toContain('topics: ["缩放点积注意力"]')
  })
})
