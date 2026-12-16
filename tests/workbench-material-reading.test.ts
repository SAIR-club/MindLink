import { createRequire } from 'node:module'
import { performance } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  headingAt,
  linkMaterials,
  linkOf,
  markQuote,
  noteLinks,
  obsidianSyntax,
  offsetOf,
  pageParts,
  quoteIn,
  readingPieces,
  resolveLinks,
  resolveNote,
  sourceOffsets,
  splitBlocks,
  type ReadingNode,
  type Span,
} from '../apps/workbench/web/src/materialReading.js'
import { materialsChanged, materialsRevision } from '../apps/workbench/web/src/materialsChange.js'

/** The page's own React and Markdown renderer, found from its folder, so the marks are tested as the page renders. */
const web = createRequire(new URL('../apps/workbench/web/package.json', import.meta.url))
const load = async <T>(name: string): Promise<T> =>
  (await import(pathToFileURL(web.resolve(name)).href)) as T
const { createElement } = await load<{
  createElement: (type: unknown, props: unknown, ...children: unknown[]) => unknown
}>('react')
const { renderToStaticMarkup } = await load<{ renderToStaticMarkup: (node: unknown) => string }>(
  'react-dom/server',
)
const ReactMarkdown = (await load<{ default: unknown }>('react-markdown')).default
const remarkGfm = (await load<{ default: unknown }>('remark-gfm')).default
const remarkMath = (await load<{ default: unknown }>('remark-math')).default

const render = (source: string, quote: Span): string =>
  renderToStaticMarkup(
    createElement(
      ReactMarkdown,
      { remarkPlugins: [remarkGfm, remarkMath], rehypePlugins: [markQuote(source, quote)] },
      source,
    ),
  )

/** The quote of `words` in `source`, as a citation's offsets. */
const at = (source: string, words: string): Span => {
  const start = source.indexOf(words)
  expect(start).toBeGreaterThanOrEqual(0)
  return { start, end: start + words.length }
}

const marks = (html: string): string[] =>
  [...html.matchAll(/<mark>([\s\S]*?)<\/mark>/g)].map((match) => match[1] ?? '')

const blockTexts = (text: string): string[] =>
  splitBlocks(text).map((block) => text.slice(block.start, block.end))

describe('cutting a note into blocks', () => {
  it('cuts at blank lines and covers the text end to end', () => {
    const text = '# 标题\n\n第一段。\n第一段的第二行。\n\n\n- 一\n- 二\n'
    expect(blockTexts(text)).toEqual([
      '# 标题\n\n',
      '第一段。\n第一段的第二行。\n\n\n',
      '- 一\n- 二\n',
    ])
    expect(blockTexts(text).join('')).toBe(text)
  })

  it('keeps a fenced code block whole across its blank lines', () => {
    const text = '前文\n\n```python\ndef f():\n\n    return 1\n```\n\n后文'
    expect(blockTexts(text)).toEqual([
      '前文\n\n',
      '```python\ndef f():\n\n    return 1\n```\n\n',
      '后文',
    ])
  })

  it('keeps a display formula whole across its blank lines', () => {
    const text = '公式：\n\n$$\na = b\n\nc = d\n$$\n\n完。'
    expect(blockTexts(text)).toEqual(['公式：\n\n', '$$\na = b\n\nc = d\n$$\n\n', '完。'])
    expect(blockTexts('$$a=b$$\n\n后')).toEqual(['$$a=b$$\n\n', '后'])
  })

  it('keeps an indented run with the block above it', () => {
    const text = '- 第一项\n\n  第一项的第二段\n\n普通段落'
    expect(blockTexts(text)).toEqual(['- 第一项\n\n  第一项的第二段\n\n', '普通段落'])
  })

  it('keeps leading blank lines with the first block', () => {
    expect(blockTexts('\n\n正文')).toEqual(['\n\n正文'])
    expect(splitBlocks('')).toEqual([])
  })

  it('makes pieces of at least the size asked, cut only at block starts', () => {
    const text = Array.from({ length: 50 }, (_, n) => `段落 ${n}。`.repeat(20)).join('\n\n')
    const pieces = readingPieces(text, 1000)
    expect(pieces.length).toBeGreaterThan(1)
    expect(pieces.map((piece) => text.slice(piece.start, piece.end)).join('')).toBe(text)
    const starts = new Set(splitBlocks(text).map((block) => block.start))
    for (const piece of pieces.slice(0, -1)) {
      expect(piece.end - piece.start).toBeGreaterThanOrEqual(1000)
      expect(starts.has(piece.end)).toBe(true)
    }
    expect(readingPieces('')).toEqual([{ start: 0, end: 0 }])
  })

  it('finds the part of a quote inside a piece, and none for blank space alone', () => {
    const text = 'aaaa\n\nbbbb'
    expect(quoteIn(text, { start: 6, end: 10 }, { start: 2, end: 8 })).toEqual({ start: 0, end: 2 })
    expect(quoteIn(text, { start: 0, end: 6 }, { start: 4, end: 8 })).toBeUndefined()
    expect(quoteIn(text, { start: 0, end: 6 }, undefined)).toBeUndefined()
  })
})

describe('marking the quote in a rendered note', () => {
  it('marks exactly the quoted words inside a paragraph, CJK included', () => {
    const source = '# 位置编码\n\n位置编码把序列的顺序告诉模型。注意力机制让词元彼此关联。\n'
    const html = render(source, at(source, '序列的顺序告诉模型。'))
    expect(marks(html)).toEqual(['序列的顺序告诉模型。'])
    expect(html).toContain('<p class="cited">位置编码把<mark>')
    expect(html).toContain('<h1>位置编码</h1>')
  })

  it('marks a quote at the very start and the very end of a block', () => {
    const source = '第一句。第二句。\n\n下一段。'
    expect(marks(render(source, at(source, '第一句。')))).toEqual(['第一句。'])
    expect(marks(render(source, at(source, '第二句。')))).toEqual(['第二句。'])
  })

  it('marks a quote across two blocks in each, and both blocks', () => {
    const source = '# 位置编码\n\n位置编码把序列的顺序告诉模型。\n\n# 注意力\n'
    const html = render(source, at(source, '位置编码\n\n位置编码把'))
    expect(marks(html)).toEqual(['位置编码', '位置编码把'])
    expect(html).toContain('<h1 class="cited">')
    expect(html).toContain('<p class="cited">')
    expect(html).not.toContain('<h1 class="cited">注意力')
  })

  it('marks the words of a quote around emphasis, each text run on its own', () => {
    const source = '先说 **关键点** 再说后面'
    expect(marks(render(source, at(source, '说 **关键点** 再')))).toEqual(['说 ', '关键点', ' 再'])
  })

  it('marks words inside a fenced code block', () => {
    const source = '前文\n\n```js\nconst x = 1\nconst y = 2\n```\n'
    const html = render(source, at(source, 'y = 2'))
    expect(marks(html)).toEqual(['y = 2'])
    expect(html).toContain('<pre class="cited">')
  })

  it('marks an inline formula whole and a display formula through its block, keeping the TeX', () => {
    const source = '能量 $E=mc^2$ 守恒。\n\n$$\n\\int_0^1 x\\,dx\n$$\n'
    const inline = render(source, at(source, 'mc^2'))
    expect(inline).toMatch(/<mark><code class="language-math math-inline">E=mc\^2<\/code><\/mark>/)
    const display = render(source, at(source, '\\int_0^1'))
    expect(display).toContain('<pre class="cited"><code class="language-math math-display">')
    expect(display).toContain('\\int_0^1 x\\,dx')
  })

  it('marks a text run whole when its source has an escape', () => {
    const source = '价格是 5\\* 元'
    expect(marks(render(source, at(source, '5\\*')))).toEqual(['价格是 5* 元'])
  })

  it('marks the nearest block when the quote is only blank space between blocks', () => {
    const source = '甲\n\n\n\n乙'
    const html = render(source, { start: 2, end: 4 })
    expect(html).toContain('class="cited"')
  })

  it('renders the pieces of a 200 KB note in bounded time', () => {
    const unit =
      '## 一节\n\n一段中文笔记，带 **加粗**、`代码` 和公式 $E=mc^2$。\n\n- 列表\n- 列表\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```js\nconst x = 1\n```\n\n'
    const text = unit.repeat(Math.ceil(200_000 / unit.length))
    const pieces = readingPieces(text)
    const quote = at(text, 'const x = 1')
    const began = performance.now()
    // Near the quote only: what the side column renders at once for a long note.
    const near = pieces.filter(
      (piece) => piece.end > quote.start - 8000 && piece.start < quote.end + 8000,
    )
    for (const piece of near) {
      const source = text.slice(piece.start, piece.end)
      render(source, quoteIn(text, piece, quote) ?? { start: 0, end: 0 })
    }
    expect(near.length).toBeLessThan(8)
    expect(performance.now() - began).toBeLessThan(2000)
  })
})

describe('the pages of a PDF', () => {
  it('starts a part at each page so a page line can stand before it', () => {
    const pages = [
      { page: 1, start: 0, end: 4 },
      { page: 2, start: 6, end: 10 },
    ]
    expect(pageParts(10, pages)).toEqual([
      { start: 0, end: 6, page: 1 },
      { start: 6, end: 10, page: 2 },
    ])
  })

  it('shows no page line for one page or none', () => {
    expect(pageParts(5, undefined)).toEqual([{ start: 0, end: 5 }])
    expect(pageParts(5, [{ page: 1, start: 0, end: 5 }])).toEqual([{ start: 0, end: 5 }])
  })

  it('keeps text before the first known page, after a blank page was left out', () => {
    expect(
      pageParts(12, [
        { page: 2, start: 3, end: 6 },
        { page: 3, start: 8, end: 12 },
      ]),
    ).toEqual([
      { start: 0, end: 3 },
      { start: 3, end: 8, page: 2 },
      { start: 8, end: 12, page: 3 },
    ])
  })
})

/** A node of the page as the selection reads it, parsed from the renderer's markup. */
interface Parsed extends ReadingNode {
  readonly tag?: string
  readonly attributes: Record<string, string>
  readonly childNodes: Parsed[]
  parentNode: Parsed | null
}

const VOID = new Set(['br', 'hr', 'img', 'input'])
const decode = (text: string): string =>
  text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#x27;', "'")
    .replaceAll('&amp;', '&')

function parse(html: string): Parsed {
  const element = (tag: string | undefined, attributes: Record<string, string>): Parsed => ({
    nodeType: 1,
    nodeValue: null,
    ...(tag === undefined ? {} : { tag }),
    attributes,
    childNodes: [],
    parentNode: null,
    getAttribute: (name: string) => attributes[name] ?? null,
  })
  const root = element(undefined, { 'data-at': '0', 'data-end': '0' })
  let open = root
  for (const match of html.matchAll(/<(\/?)([a-z0-9]+)([^>]*)>|([^<]+)/gu)) {
    const [, closing, tag, rest, text] = match
    if (text !== undefined) {
      open.childNodes.push({
        nodeType: 3,
        nodeValue: decode(text),
        attributes: {},
        childNodes: [],
        parentNode: open,
      })
    } else if (closing === '/') {
      open = open.parentNode ?? root
    } else if (tag !== undefined) {
      const attributes = Object.fromEntries(
        [...(rest ?? '').matchAll(/([a-z-]+)="([^"]*)"/gu)].map(([, name, value]) => [
          name ?? '',
          decode(value ?? ''),
        ]),
      )
      const child = element(tag, attributes)
      child.parentNode = open
      open.childNodes.push(child)
      if (!VOID.has(tag) && !(rest ?? '').endsWith('/')) open = child
    }
  }
  return root
}

/** The `occurrence`-th text node holding `words`, and where they start in it. */
function textHolding(node: Parsed, words: string, occurrence = 1): { node: Parsed; at: number } {
  const found: { node: Parsed; at: number }[] = []
  const visit = (each: Parsed): void => {
    if (each.nodeType === 3) {
      for (let at = (each.nodeValue ?? '').indexOf(words); at !== -1; ) {
        found.push({ node: each, at })
        at = (each.nodeValue ?? '').indexOf(words, at + 1)
      }
    }
    each.childNodes.forEach(visit)
  }
  visit(node)
  const hit = found[occurrence - 1]
  if (hit === undefined) throw new Error(`no text holding ${words}`)
  return hit
}

describe('reading a selection back to the material', () => {
  /** A piece of `whole` from `base`, rendered as the source column renders it. */
  const page = (whole: string, base = 0, end = whole.length): Parsed => {
    const source = whole.slice(base, end)
    const tree = parse(
      renderToStaticMarkup(
        createElement(
          ReactMarkdown,
          { remarkPlugins: [remarkGfm, remarkMath], rehypePlugins: [sourceOffsets(base)] },
          source,
        ),
      ),
    )
    // The piece's own box knows its place, as the page's does.
    tree.attributes['data-at'] = String(base)
    tree.attributes['data-end'] = String(end)
    return tree
  }

  /** Selects `words` (its `occurrence`-th time on the page) and reads both ends back. */
  const select = (tree: Parsed, whole: string, words: string, occurrence = 1) => {
    const { node, at } = textHolding(tree, words, occurrence)
    return {
      start: offsetOf(whole, node, at, 'start'),
      end: offsetOf(whole, node, at + words.length, 'end'),
    }
  }

  it('maps words inside formatting to their offsets, a repeated word to its own place', () => {
    const whole =
      '# 优化\n\nAdam 用**偏差校正**；没有偏差校正时，[动量](https://example.com)偏向零。\n'
    const tree = page(whole)
    const second = whole.indexOf('偏差校正', whole.indexOf('偏差校正') + 1)
    expect(select(tree, whole, '偏差校正', 2)).toEqual({ start: second, end: second + 4 })
    const first = whole.indexOf('偏差校正')
    expect(select(tree, whole, '偏差校正', 1)).toEqual({ start: first, end: first + 4 })
    const link = whole.indexOf('动量')
    expect(select(tree, whole, '动量')).toEqual({ start: link, end: link + 2 })
    expect(select(tree, whole, '优化')).toEqual({ start: 2, end: 4 })
  })

  it('counts from where a piece starts in the whole note', () => {
    const whole = '# 一\n\n前一段。\n\n## 二\n\n后一段里的**词**和词。\n'
    const base = whole.indexOf('## 二')
    const tree = page(whole, base)
    const bold = whole.indexOf('**词**') + 2
    expect(select(tree, whole, '词')).toEqual({ start: bold, end: bold + 1 })
    const plain = whole.lastIndexOf('词')
    expect(select(tree, whole, '词', 2)).toEqual({ start: plain, end: plain + 1 })
  })

  it('reads a boundary between elements as the edge of the child beside it', () => {
    const whole = '第一段。\n\n第二段。\n'
    const tree = page(whole)
    const [first, second] = tree.childNodes.filter((node) => node.tag === 'p')
    // Before the second paragraph, and after the first.
    expect(offsetOf(whole, tree, tree.childNodes.indexOf(second!), 'start')).toBe(
      whole.indexOf('第二段'),
    )
    expect(offsetOf(whole, tree, tree.childNodes.indexOf(first!) + 1, 'end')).toBe(
      whole.indexOf('。') + 1,
    )
  })

  it('falls back to the nearest known place for words the page shows differently', () => {
    const whole = '设 $x^2$ 为 a &amp; b。\n'
    const tree = page(whole)
    const after = select(tree, whole, '为')
    expect(after).toEqual({ start: whole.indexOf('为'), end: whole.indexOf('为') + 1 })
    // The entity reads as "&" on the page: the words before it place it.
    const amp = textHolding(tree, '&')
    expect(offsetOf(whole, amp.node, amp.at, 'start')).toBe(whole.indexOf('&amp;'))
  })

  it('is undefined outside the material', () => {
    const orphan: ReadingNode = { nodeType: 3, nodeValue: '别处', childNodes: [], parentNode: null }
    expect(offsetOf('材料', orphan, 0, 'start')).toBeUndefined()
  })
})

describe('an Obsidian note on the page', () => {
  const show = (source: string, quote?: Span): string =>
    renderToStaticMarkup(
      createElement(
        ReactMarkdown,
        {
          remarkPlugins: [remarkGfm, remarkMath, obsidianSyntax],
          rehypePlugins: [
            sourceOffsets(0),
            ...(quote === undefined ? [] : [markQuote(source, quote)]),
          ],
        },
        source,
      ),
    )
  /** Each element of `className`, with the words it shows and the source its offsets point at. */
  const placed = (html: string, className: string) =>
    [
      ...html.matchAll(
        new RegExp(
          `<(\\w+) class="${className}" data-at="(\\d+)" data-end="(\\d+)">(.*?)</\\1>`,
          'gu',
        ),
      ),
    ].map(([, , at, end, inner]) => ({
      shown: (inner ?? '').replace(/<[^>]+>/gu, ''),
      at: Number(at),
      end: Number(end),
    }))

  const note =
    '> [!note] 自注意力的一句话\n> 每个位置按 ==相似度加权求和== 得到新的表示。\n\n' +
    '> [!warning]- 易错点\n> 缩放因子是维度的平方根。\n\n> [!tip]+\n> 先算形状。\n\n' +
    '> 普通引用 [!note] 不是标注。\n\n复习 #LLM 和 #llm/注意力，C# 与 #1 不是标签。\n\n`#不是 ==高亮==`\n'

  it('shows a callout as a box headed by its title, folded where the note folds it', () => {
    const html = show(note)
    expect(html).toContain('<div class="callout callout-note"')
    expect(html).toMatch(/<div class="callout-title"[^>]*>自注意力的一句话<\/div>/u)
    expect(html).toMatch(
      /<details class="callout callout-warning"[^>]*>\s*<summary class="callout-title"/u,
    )
    expect(html).toMatch(
      /<details class="callout callout-tip" open=""[^>]*>\s*<summary[^>]*>提示<\/summary>/u,
    )
    expect(html).not.toContain('[!note] 自注意力')
    expect(html).not.toContain('[!warning]')
    expect(html).toContain('<blockquote')
    expect(html).toContain('普通引用 [!note] 不是标注。')
    for (const title of placed(html, 'callout-title').filter(({ shown }) => shown !== '提示'))
      expect(note.slice(title.at, title.end)).toBe(title.shown)
  })

  it('shows highlights and tags as spans whose offsets point at their words, and leaves code alone', () => {
    const html = show(note)
    expect(placed(html, 'highlight').map(({ shown }) => shown)).toEqual(['相似度加权求和'])
    expect(html).not.toMatch(/==相似度/u)
    const tags = placed(html, 'tag')
    expect(tags.map(({ shown }) => shown)).toEqual(['#LLM', '#llm/注意力'])
    for (const tag of tags) expect(note.slice(tag.at, tag.end)).toBe(tag.shown)
    const [highlight] = placed(html, 'highlight')
    expect(note.slice(highlight?.at, highlight?.end)).toBe('相似度加权求和')
    expect(html).toMatch(/<code[^>]*>#不是 ==高亮==<\/code>/u)
  })

  it('marks a quote inside a highlight, a callout title and across a highlight exactly', () => {
    expect(marks(show(note, at(note, '加权')))).toEqual(['加权'])
    expect(marks(show(note, at(note, '一句话')))).toEqual(['一句话'])
    expect(marks(show(note, at(note, '位置按 ==相似度')))).toEqual(['位置按 ', '相似度'])
    // A quote inside a folded callout cites the box, which the page opens.
    expect(show(note, at(note, '平方根'))).toMatch(
      /<details class="callout callout-warning cited"/u,
    )
  })

  it('reads a selection in a callout, a highlight or a tag back to the note', () => {
    const tree = parse(show(note))
    tree.attributes['data-end'] = String(note.length)
    const select = (words: string) => {
      const { node, at: start } = textHolding(tree, words)
      return {
        start: offsetOf(note, node, start, 'start'),
        end: offsetOf(note, node, start + words.length, 'end'),
      }
    }
    for (const words of ['一句话', '加权求和', '新的表示', '易错点', 'llm/注意力'])
      expect(select(words)).toEqual(at(note, words))
  })

  it('leaves a highlight mark with no words beside it, and an escaped one, as written', () => {
    const html = show('a == b 和 c == d，\\==转义== 不算。\n')
    expect(html).not.toContain('highlight')
    expect(html).toContain('a == b 和 c == d')
  })
})

describe('a wikilink in the note', () => {
  const space = [
    { id: 'a', title: '基础/分词.md' },
    { id: 'b', title: '训练/深一层/分词.md' },
    { id: 'c', title: '训练/Transformer复习.md' },
    { id: 'd', title: '讲义第三章.pdf' },
  ]

  it('finds the note by file name, case aside, the shortest path when two share it', () => {
    expect(resolveNote('分词', space)?.id).toBe('a')
    expect(resolveNote('transformer复习', space)?.id).toBe('c')
    expect(resolveNote('Transformer复习.md', space)?.id).toBe('c')
    expect(resolveNote('深一层/分词', space)?.id).toBe('b')
    expect(resolveNote('讲义第三章.pdf', space)?.id).toBe('d')
    expect(resolveNote('', space, 'c')?.id).toBe('c')
  })

  it('finds nothing for a name the space lacks, a part of a name, or an address', () => {
    for (const name of ['词表', '词', '复习', 'https://example.com/分词', '讲义第三章'])
      expect(resolveNote(name, space)).toBeUndefined()
    expect(resolveLinks([{ start: 0, end: 2, note: '词表' }], space)).toEqual([
      { start: 0, end: 2, note: '词表' },
    ])
  })

  it('finds where a named heading starts, outside code, case and closing marks aside', () => {
    const text = '# 注意力\n\n```\n## 缩放点积\n```\n\n## 缩放点积 ##\n正文\n### Multi Head\n'
    expect(headingAt(text, '缩放点积')).toBe(text.indexOf('## 缩放点积 ##'))
    expect(headingAt(text, 'multi  head')).toBe(text.indexOf('### Multi'))
    expect(headingAt(text, '没有这节')).toBeUndefined()
  })

  const render = (
    source: string,
    base: number,
    links: Parameters<typeof noteLinks>[2],
    quote?: Span,
  ) =>
    renderToStaticMarkup(
      createElement(
        ReactMarkdown,
        {
          remarkPlugins: [remarkGfm, remarkMath, obsidianSyntax],
          rehypePlugins: [
            noteLinks(base, source, links),
            sourceOffsets(base),
            ...(quote === undefined ? [] : [markQuote(source, quote)]),
          ],
        },
        source,
      ),
    )

  it('shows a link to a note of the space as a button naming it and its heading', () => {
    const text = '前言\n\n这一页串起 **注意力** 和 训练 两篇。\n'
    const base = 100
    const links = resolveLinks(
      [
        {
          start: base + text.indexOf('注意力'),
          end: base + text.indexOf('注意力') + 3,
          note: '注意力',
        },
        {
          start: base + text.indexOf('训练'),
          end: base + text.indexOf('训练') + 2,
          note: '小型GPT训练循环',
          heading: '训练循环',
        },
      ],
      [
        { id: 'att', title: '基础/注意力.md' },
        { id: 'gpt', title: '训练/小型GPT训练循环.md' },
      ],
    )
    const html = render(text, base, links)
    expect(html).toContain(
      `<strong data-at="${base + text.indexOf('**')}" data-end="${base + text.indexOf('**') + 7}"><button type="button" class="note-link" data-note="att" data-at="${base + text.indexOf('注意力')}" data-end="${base + text.indexOf('注意力') + 3}">注意力</button></strong>`,
    )
    expect(html).toContain(
      `<button type="button" class="note-link" data-note="gpt" data-heading="训练循环" data-at="${base + text.indexOf('训练')}" data-end="${base + text.indexOf('训练') + 2}">训练</button>`,
    )
    expect(html).not.toMatch(/href|小型GPT/u)
  })

  it('shows a link the space cannot follow as quiet words that say so', () => {
    const text = '见 词表 一节。'
    const html = render(text, 0, resolveLinks([{ start: 2, end: 4, note: '词表' }], []))
    expect(html).toContain(
      '<span class="note-link-missing" title="这个空间里没有《词表》" data-at="2" data-end="4">词表</span>',
    )
    expect(html).not.toContain('button')
  })

  it('still marks a quote across the link exactly, and leaves code alone', () => {
    const text = '看 注意力 和 `注意力`。'
    const links = resolveLinks(
      [
        { start: 2, end: 5, note: '注意力' },
        { start: 9, end: 12, note: '注意力' },
      ],
      [{ id: 'att', title: '注意力.md' }],
    )
    const html = render(text, 0, links, { start: 3, end: 7 })
    expect(html).toContain(
      '<button type="button" class="note-link" data-note="att" data-at="2" data-end="5">注<mark>意力</mark></button><mark> 和</mark>',
    )
    expect(html).toContain('<code data-at="8" data-end="13">注意力</code>')
  })

  it('tells the click handler the material and heading of the pressed link, and nothing for other clicks', () => {
    const button = (attributes: Record<string, string>) => ({
      getAttribute: (name: string) => attributes[name] ?? null,
    })
    const inside = (found: ReturnType<typeof button> | null) => ({
      closest: (selector: string) => (selector === 'button.note-link' ? found : null),
    })
    expect(linkOf(inside(button({ 'data-note': 'gpt', 'data-heading': '训练循环' })))).toEqual({
      materialId: 'gpt',
      heading: '训练循环',
    })
    expect(linkOf(inside(button({ 'data-note': 'att' })))).toEqual({ materialId: 'att' })
    expect(linkOf(inside(null))).toBeUndefined()
    expect(linkOf(null)).toBeUndefined()
  })
})

describe('the materials a note links to', () => {
  /** A fake of the page's api: each space's list, and how many times it was read. */
  const fakeApi = () => {
    const lists = new Map<string, { id: string; title: string }[]>([
      ['ml', [{ id: 'a', title: '分词.md' }]],
      ['art', [{ id: 'p', title: '透视.md' }]],
    ])
    const reads: string[] = []
    let failing = false
    return {
      lists,
      reads,
      fail: (on: boolean) => {
        failing = on
      },
      materials: (space: string) => {
        reads.push(space)
        return failing
          ? Promise.reject(new Error('offline'))
          : Promise.resolve(lists.get(space) ?? [])
      },
    }
  }

  it('reads a space once a session, so a second linked note opens with its links at once', async () => {
    const api = fakeApi()
    const held = linkMaterials(api.materials, materialsRevision)
    expect(held.peek('ml')).toBeUndefined()
    const first = await held.read('ml')
    expect(first.map((one) => one.id)).toEqual(['a'])
    expect(held.peek('ml')).toBe(first)
    expect(await held.read('ml')).toBe(first)
    // Two notes opened together still read once.
    await Promise.all([held.read('art'), held.read('art')])
    expect(api.reads).toEqual(['ml', 'art'])
  })

  it('reads again after an upload, a replacement or a removal changed the materials', async () => {
    const api = fakeApi()
    const held = linkMaterials(api.materials, materialsRevision)
    await held.read('ml')
    api.lists.get('ml')?.push({ id: 'b', title: '词表.md' })
    // The upload counts as a change: the old list is no longer offered.
    materialsChanged()
    expect(held.peek('ml')).toBeUndefined()
    expect((await held.read('ml')).map((one) => one.id)).toEqual(['a', 'b'])
    expect(await held.read('ml')).toBe(held.peek('ml'))
    expect(api.reads).toEqual(['ml', 'ml'])
  })

  it('keeps counting changes when the page mounts again, so a list read before a change is never reused', async () => {
    const api = fakeApi()
    const held = linkMaterials(api.materials, materialsRevision)
    // The page as first mounted reads the list, then the person uploads with no note open.
    const mounted = materialsRevision()
    await held.read('ml')
    api.lists.get('ml')?.push({ id: 'b', title: '词表.md' })
    const afterUpload = materialsChanged()
    expect(afterUpload).toBeGreaterThan(mounted)
    // Mounted again without a reload, the page starts from the count so far, not from the start.
    expect(materialsRevision()).toBe(afterUpload)
    expect(held.peek('ml')).toBeUndefined()
    expect((await held.read('ml')).map((one) => one.id)).toEqual(['a', 'b'])
  })

  it('keeps no failed read, so the next note tries again', async () => {
    const api = fakeApi()
    const held = linkMaterials(api.materials, materialsRevision)
    api.fail(true)
    await expect(held.read('ml')).rejects.toThrow('offline')
    expect(held.peek('ml')).toBeUndefined()
    api.fail(false)
    expect((await held.read('ml')).map((one) => one.id)).toEqual(['a'])
    expect(api.reads).toEqual(['ml', 'ml'])
  })
})
