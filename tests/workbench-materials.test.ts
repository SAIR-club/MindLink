import { CognitiveSession } from '@episteme/application'
import {
  chunkText,
  coverage,
  MaterialRefusal,
  MaterialStore,
  parseMaterial,
  tokenize,
  workbenchScene,
} from '@mindlink/workbench'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

/** A page's lines, from a page written with `\n` between them, set one below the other. */
const linesOf = (page: string, show: (line: string) => string): string =>
  page
    .split('\n')
    .map((line, index) => `${index === 0 ? '' : 'T* '}${show(line)} Tj`)
    .join(' ')

/** A minimal, valid PDF with text on each page, lines split at `\n`, so a test needs no binary fixture. */
function pdfOf(pages: readonly string[]): Uint8Array {
  const objects: string[] = []
  const pageIds = pages.map((_, index) => 3 + index * 2)
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>'
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`
  const font = 3 + pages.length * 2
  pages.forEach((text, index) => {
    const page = 3 + index * 2
    const stream = `BT /F1 12 Tf 14 TL 50 700 Td ${linesOf(text, (line) => `(${line})`)} ET`
    objects[page] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${page + 1} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`
    objects[page + 1] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
  })
  objects[font] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  let body = '%PDF-1.4\n'
  const offsets: number[] = []
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = body.length
    body += `${id} 0 obj\n${objects[id]}\nendobj\n`
  }
  const xref = body.length
  body += `xref\n0 ${objects.length}\n0000000000 65535 f \n`
  for (let id = 1; id < objects.length; id += 1) {
    body += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`
  }
  body += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return bytes(body)
}

/**
 * A PDF whose Chinese is set in a CID font, the way Chinese PDFs are. `identity` writes it as modern tools do:
 * `Identity-H` with a ToUnicode map, which an extractor can read. `predefined` writes it as older tools do: a
 * non-embedded Adobe font under a predefined CMap, `UniGB-UCS2-H` unless `encoding` names another, readable only
 * with that CMap's data. A page is its text, written as UCS-2 with lines split at `\n`, or `{ hex }`, its codes as
 * they are in the font's encoding.
 */
function chinesePdfOf(
  pages: readonly (string | { readonly hex: string })[],
  style: 'identity' | 'predefined',
  encoding = 'UniGB-UCS2-H',
): Uint8Array {
  const hex = (text: string | { readonly hex: string }): string =>
    typeof text === 'string'
      ? [...text].map((char) => char.charCodeAt(0).toString(16).padStart(4, '0')).join('')
      : text.hex
  const objects: string[] = []
  const add = (body: string): number => objects.push(body)
  const catalog = add('')
  const pageTree = add('')
  const descriptor = add(
    '<< /Type /FontDescriptor /FontName /STSong-Light /Flags 6 /FontBBox [-25 -254 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 93 >>',
  )
  const cidFont = add(
    `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (${style === 'identity' ? 'Identity' : 'GB1'}) /Supplement 0 >> /FontDescriptor ${descriptor} 0 R /DW 1000 >>`,
  )
  let toUnicode = ''
  if (style === 'identity') {
    const map =
      '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /U def 1 begincodespacerange <0000> <FFFF> endcodespacerange 1 beginbfrange <0000> <FFFF> <0000> endbfrange endcmap CMapName currentdict /CMap defineresource pop end end'
    toUnicode = ` /ToUnicode ${add(`<< /Length ${map.length} >>\nstream\n${map}\nendstream`)} 0 R`
  }
  const font = add(
    `<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /${style === 'identity' ? 'Identity-H' : encoding} /DescendantFonts [${cidFont} 0 R]${toUnicode} >>`,
  )
  const kids = pages.map((text) => {
    const stream =
      typeof text === 'string'
        ? `BT /F1 18 Tf 22 TL 50 750 Td ${linesOf(text, (line) => `<${hex(line)}>`)} ET`
        : `BT /F1 18 Tf 50 750 Td <${text.hex}> Tj ET`
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)
    return add(
      `<< /Type /Page /Parent ${pageTree} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`,
    )
  })
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pageTree} 0 R >>`
  objects[pageTree - 1] =
    `<< /Type /Pages /Kids [${kids.map((kid) => `${kid} 0 R`).join(' ')}] /Count ${kids.length} >>`
  let body = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => {
    const offset = body.length
    body += `${index + 1} 0 obj\n${object}\nendobj\n`
    return offset
  })
  const xref = body.length
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`
  body += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new Uint8Array([...body].map((char) => char.charCodeAt(0)))
}

async function refusalOf(work: Promise<unknown>): Promise<string> {
  const error = await work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  )
  expect(error).toBeInstanceOf(MaterialRefusal)
  return (error as MaterialRefusal).code
}

async function storeInMemory(): Promise<MaterialStore> {
  const session = await CognitiveSession.open({ scene: workbenchScene })
  return MaterialStore.open(session.sceneLog('materials'))
}

const added = (store: MaterialStore, space: string, title: string, text: string) =>
  store.add({ owner: 'a', space, title, parsed: { kind: 'text', text }, at: 1 })

describe('tokens', () => {
  it('finds Chinese words and pairs, and drops words that say nothing', () => {
    const tokens = tokenize('什么是位置编码？')
    expect(tokens).toContain('位置')
    expect(tokens).toContain('编码')
    expect(tokens).not.toContain('什么')
    expect(tokenize('the Attention of it')).toEqual(['attention'])
  })

  it('measures how much of a question a passage holds', () => {
    expect(coverage('位置编码', '位置编码把顺序告诉模型')).toBe(1)
    expect(coverage('光合作用', '位置编码把顺序告诉模型')).toBe(0)
    expect(coverage('的了吗', '的了吗')).toBe(0)
  })
})

describe('chunks', () => {
  it('points exactly at its text, and covers the material', () => {
    const text = Array.from(
      { length: 120 },
      (_, index) => `第 ${index} 句话讲一件事。This is sentence ${index}.`,
    ).join('\n')
    const chunks = chunkText(text)
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) {
      expect(text.slice(chunk.start, chunk.end)).toBe(chunk.text)
      expect(chunk.text.length).toBeLessThanOrEqual(800)
      expect(text.split('\n')[chunk.line - 1]).toContain(chunk.text.split('\n')[0]?.slice(0, 4))
    }
    expect(chunks[0]?.start).toBe(0)
    expect(chunks.at(-1)?.end).toBe(text.length)
    for (let index = 1; index < chunks.length; index += 1) {
      expect(chunks[index]!.start).toBeLessThanOrEqual(chunks[index - 1]!.end)
    }
  })

  it('never splits a character outside the basic plane', () => {
    const text = '𠮷'.repeat(2000)
    for (const chunk of chunkText(text)) {
      expect(chunk.text).toBe('𠮷'.repeat(chunk.text.length / 2))
    }
  })

  it('names the Markdown section and the PDF page', () => {
    const long = `intro\n\n# 第一章\n\n${'正文。'.repeat(400)}\n\n# 第二章\n\n${'后文。'.repeat(400)}`
    const sections = chunkText(long).map((chunk) => chunk.section)
    expect(sections[0]).toBeUndefined()
    expect(sections).toContain('第一章')
    expect(sections.at(-1)).toBe('第二章')
    const chunks = chunkText('page one text', [{ page: 3, start: 0, end: 13 }])
    expect(chunks[0]?.page).toBe(3)
  })

  it('keeps each passage on one PDF page, a slide whole with its title', () => {
    const pages = [
      '动量法\n• 用过去梯度的指数加权平均更新参数',
      'Adam\n• 同时用动量和梯度平方',
      '正文。'.repeat(700),
    ]
    let text = ''
    const spans = pages.map((page, index) => {
      const start = text.length
      text += `${page}\n\n`
      return { page: index + 1, start, end: start + page.length }
    })
    const chunks = chunkText(text.trimEnd(), spans)
    expect(chunks.slice(0, 2).map((chunk) => [chunk.page, chunk.text])).toEqual([
      [1, pages[0]],
      [2, pages[1]],
    ])
    expect(chunks.length).toBeGreaterThan(3)
    for (const chunk of chunks) {
      const span = spans[chunk.page! - 1]!
      expect(chunk.start).toBeGreaterThanOrEqual(span.start)
      expect(chunk.end).toBeLessThanOrEqual(span.end)
      expect(chunk.line).toBe(text.slice(0, chunk.start).split('\n').length)
    }
  })

  it('finishes on text with no place to cut', () => {
    const chunks = chunkText('x'.repeat(5000))
    expect(chunks.at(-1)?.end).toBe(5000)
    expect(chunks.length).toBeLessThan(10)
  })
})

describe('parsing', () => {
  it('reads text and Markdown, and normalizes line ends', async () => {
    expect(await parseMaterial('a.txt', bytes('一\r\n二'))).toMatchObject({
      kind: 'text',
      text: '一\n二',
    })
    expect((await parseMaterial('a.MD', bytes('# 标题'))).kind).toBe('markdown')
  })

  it('reads a text PDF page by page', async () => {
    const parsed = await parseMaterial(
      'a.pdf',
      pdfOf(['Attention mixes tokens without any order.', 'Positional encoding adds the order.']),
    )
    expect(parsed.kind).toBe('pdf')
    expect(parsed.pages?.map((page) => page.page)).toEqual([1, 2])
    const second = parsed.pages![1]!
    expect(parsed.text.slice(second.start, second.end)).toContain('Positional encoding')
    const chunk = chunkText(parsed.text, parsed.pages)[0]
    expect(chunk?.page).toBe(1)
  })

  it('reads a Chinese PDF set the way current tools set it, page by page', async () => {
    const parsed = await parseMaterial(
      '注意力.pdf',
      chinesePdfOf(
        [
          '自注意力本身不区分词的顺序，因此需要位置编码。',
          '旋转位置编码把相对位置写进注意力分数。',
        ],
        'identity',
      ),
    )
    expect(parsed.pages?.map((page) => page.page)).toEqual([1, 2])
    const [first, second] = parsed.pages!
    expect(parsed.text.slice(first!.start, first!.end)).toBe(
      '自注意力本身不区分词的顺序，因此需要位置编码。',
    )
    expect(parsed.text.slice(second!.start, second!.end)).toBe(
      '旋转位置编码把相对位置写进注意力分数。',
    )
  })

  it('reads a Chinese PDF in an older encoding with its character map, page by page', async () => {
    const parsed = await parseMaterial(
      '旧.pdf',
      chinesePdfOf(
        [
          '自注意力本身不区分词的顺序，因此需要位置编码。',
          '旋转位置编码把相对位置写进注意力分数。',
        ],
        'predefined',
      ),
    )
    expect(parsed.pages?.map((page) => page.page)).toEqual([1, 2])
    const [first, second] = parsed.pages!
    expect(parsed.text.slice(first!.start, first!.end)).toBe(
      '自注意力本身不区分词的顺序，因此需要位置编码。',
    )
    expect(parsed.text.slice(second!.start, second!.end)).toBe(
      '旋转位置编码把相对位置写进注意力分数。',
    )
  })

  it('reads a Chinese PDF whose codes are GBK', async () => {
    // 多头注意力把表示投到几个子空间里分别计算。, as GBK bytes.
    const gbk =
      'B6E0CDB7D7A2D2E2C1A6B0D1B1EDCABECDB6B5BDBCB8B8F6D7D3BFD5BCE4C0EFB7D6B1F0BCC6CBE3A1A3'
    const parsed = await parseMaterial(
      '旧.pdf',
      chinesePdfOf([{ hex: gbk }], 'predefined', 'GBK-EUC-H'),
    )
    expect(parsed.text).toBe('多头注意力把表示投到几个子空间里分别计算。')
    expect(parsed.pages?.map((page) => page.page)).toEqual([1])
  })

  it('does not call a Chinese PDF a scan when its character map is not one it has', async () => {
    const refused = await parseMaterial(
      '旧.pdf',
      chinesePdfOf(
        ['自注意力本身不区分词的顺序，因此需要位置编码。'],
        'predefined',
        'UniGB-Missing-H',
      ),
    ).then(
      () => undefined,
      (error: unknown) => error as MaterialRefusal,
    )
    expect(refused?.code).toBe('pdf_cjk_encoding')
    expect(refused?.message).toContain('不是扫描件')
    expect(refused?.message).toContain('.txt')
  })

  it('drops the header, footer and page numbers that repeat on slides, and keeps each page where it was', async () => {
    const topics = ['查询', '键', '值', '多头', '掩码']
    const body = (topic: string) =>
      `${topic}：${`${topic}向量在注意力机制里的作用是帮助模型理解整个句子，`.repeat(12)}${topic}讲完了。`
    const wrapped = (text: string) => text.match(/.{1,24}/gu)!
    const slides = topics.map((topic, index) =>
      [
        '机器学习导论',
        '第三讲 注意力机制',
        ...wrapped(body(topic)),
        '某某大学 版权所有 2026',
        `第 ${index + 1} 页 / 共 5 页`,
      ].join('\n'),
    )
    const parsed = await parseMaterial('讲义.pdf', chinesePdfOf(slides, 'identity'))
    expect(parsed.text).toBe(topics.map(body).join('\n\n'))
    expect(parsed.pages?.map((span) => span.page)).toEqual([1, 2, 3, 4, 5])
    for (const span of parsed.pages!) {
      expect(parsed.text.slice(span.start, span.end)).toBe(body(topics[span.page - 1]!))
    }
    const chunks = chunkText(parsed.text, parsed.pages)
    expect(new Set(chunks.map((chunk) => chunk.page)).size).toBeGreaterThan(2)
    for (const chunk of chunks) {
      expect(chunk.page).toBe(parsed.pages!.findLast((span) => span.start <= chunk.start)?.page)
      expect(chunk.text).toContain(`${topics[chunk.page! - 1]}向量`)
    }
  })

  it('keeps a sentence that repeats in the body of each page, and strips nothing from two pages', async () => {
    const topics = ['queries', 'keys', 'values', 'heads']
    const slide = (page: number, pages: number) =>
      [
        'Deep Learning for NLP',
        `Lecture 3 slide ${page}`,
        `Topic: ${topics[page - 1]}`,
        'Remember: attention has no sense of order.',
        `About ${topics[page - 1]}.`,
        'More detail here.',
        `Last word on ${topics[page - 1]}.`,
        'Copyright 2026 Example University',
        `${page} / ${pages}`,
      ].join('\n')
    const four = await parseMaterial('deck.pdf', pdfOf([1, 2, 3, 4].map((page) => slide(page, 4))))
    for (const span of four.pages!) {
      expect(four.text.slice(span.start, span.end)).toBe(
        [
          `Topic: ${topics[span.page - 1]}`,
          'Remember: attention has no sense of order.',
          `About ${topics[span.page - 1]}.`,
          'More detail here.',
          `Last word on ${topics[span.page - 1]}.`,
        ].join('\n'),
      )
    }
    const two = await parseMaterial('deck.pdf', pdfOf([1, 2].map((page) => slide(page, 2))))
    expect(two.text.split('Deep Learning for NLP')).toHaveLength(3)
    expect(two.text.split('Copyright 2026 Example University')).toHaveLength(3)
    expect(two.text).not.toMatch(/^\d \/ 2$/mu)
  })

  it('rejoins lines broken inside a paragraph, but not list items, headings or formulas', async () => {
    const english = await parseMaterial(
      'notes.pdf',
      pdfOf([
        [
          'Self-attention lets every token look at every other token in the',
          'sequence and weigh them by relevance.',
          'The attention score between a query and a key is computed as',
          'score = q * k / sqrt d',
          'Key ideas',
          '- Queries and keys are compared with a dot product',
          '- the values are mixed by those weights',
          '1. Scale the scores by the square root of the dimension',
          '2. apply softmax over each row of the score matrix',
          'Chapter 2 Positional encoding for the transformer',
          'adds order to the tokens.',
        ].join('\n'),
      ]),
    )
    expect(english.text).toBe(
      [
        'Self-attention lets every token look at every other token in the sequence and weigh them by relevance.',
        'The attention score between a query and a key is computed as',
        'score = q * k / sqrt d',
        'Key ideas',
        '- Queries and keys are compared with a dot product',
        '- the values are mixed by those weights',
        '1. Scale the scores by the square root of the dimension',
        '2. apply softmax over each row of the score matrix',
        'Chapter 2 Positional encoding for the transformer',
        'adds order to the tokens.',
      ].join('\n'),
    )
    const chinese = await parseMaterial(
      '位置编码.pdf',
      chinesePdfOf(
        [
          [
            '位置编码把每个词在句子中的位置信息加到它的向量表示里，让模型',
            '知道词的先后顺序。',
            '（1）正弦位置编码用不同频率的正弦和余弦函数生成位置向量',
            '（2）可学习的位置编码把位置向量当成参数来训练',
            '第二节 相对位置编码的基本思想和它在长文本上的好处',
            '相对位置编码只关心两个词之间的距离。',
          ].join('\n'),
        ],
        'identity',
      ),
    )
    expect(chinese.text).toBe(
      [
        '位置编码把每个词在句子中的位置信息加到它的向量表示里，让模型知道词的先后顺序。',
        '（1）正弦位置编码用不同频率的正弦和余弦函数生成位置向量',
        '（2）可学习的位置编码把位置向量当成参数来训练',
        '第二节 相对位置编码的基本思想和它在长文本上的好处',
        '相对位置编码只关心两个词之间的距离。',
      ].join('\n'),
    )
  })

  it('joins a sentence broken after a symbol in it, and keeps a formula on its own line', async () => {
    const parsed = await parseMaterial(
      '矩阵乘.pdf',
      chinesePdfOf(
        [
          [
            '• 计算 M×N 小块时在 K 维上拆分，每次只计',
            '算 K 维的局部，输出要反复加载。',
            'y = W × x + b',
            '其中 W 是权重。',
          ].join('\n'),
        ],
        'identity',
      ),
    )
    expect(parsed.text).toBe(
      [
        '• 计算 M×N 小块时在 K 维上拆分，每次只计算 K 维的局部，输出要反复加载。',
        'y = W × x + b',
        '其中 W 是权重。',
      ].join('\n'),
    )
  })

  it('refuses what it cannot read, each with its own reason', async () => {
    expect(await refusalOf(parseMaterial('a.docx', bytes('x')))).toBe('unsupported_type')
    expect(await refusalOf(parseMaterial('noext', bytes('x')))).toBe('unsupported_type')
    expect(await refusalOf(parseMaterial('a.txt', bytes('  \n ')))).toBe('empty')
    expect(await refusalOf(parseMaterial('a.txt', new Uint8Array([0xff, 0xfe, 0x00])))).toBe(
      'not_utf8',
    )
    expect(await refusalOf(parseMaterial('a.txt', new Uint8Array([0x41, 0x00, 0x42])))).toBe(
      'not_text',
    )
    expect(await refusalOf(parseMaterial('a.pdf', bytes('not a pdf')))).toBe('pdf_unreadable')
    expect(await refusalOf(parseMaterial('a.pdf', bytes('%PDF-1.4 garbage')))).toBe(
      'pdf_unreadable',
    )
    expect(await refusalOf(parseMaterial('a.pdf', pdfOf([''])))).toBe('pdf_no_text')
    expect(await refusalOf(parseMaterial('a.txt', new Uint8Array(20 * 1024 * 1024 + 1)))).toBe(
      'too_large',
    )
  })
})

describe('the material store', () => {
  it('keeps the same words once per space, and again in another', async () => {
    const store = await storeInMemory()
    const first = await added(store, 's1', 'one', '位置编码')
    expect(first.duplicate).toBe(false)
    expect((await added(store, 's1', 'again', '位置编码')).material.id).toBe(first.material.id)
    expect((await added(store, 's1', 'again', '位置编码')).duplicate).toBe(true)
    expect((await added(store, 's2', 'other', '位置编码')).duplicate).toBe(false)
  })

  it('does not keep the same upload twice when two arrive together', async () => {
    const store = await storeInMemory()
    const [left, right] = await Promise.all([
      added(store, 's', 'one', '同一段'),
      added(store, 's', 'two', '同一段'),
    ])
    expect(left.material.id).toBe(right.material.id)
    expect(store.list('a', 's')).toHaveLength(1)
  })

  it('cites a slide by its own page, and gives a deck of short slides room among other files', async () => {
    const slides = [
      '优化算法\n第五讲',
      '动量法\n• 动量法用过去梯度的指数加权平均更新参数\n• 动量能减小震荡，加快收敛',
      'AdaGrad\n• 按每个坐标累积梯度平方来缩放学习率\n• 学习率会单调下降',
      'RMSProp\n• 用梯度平方的指数加权平均代替累加\n• 解决了学习率过早变小的问题',
      'Adam\n• 同时使用动量和梯度平方的指数加权平均\n• 常用 β1 = 0.9，β2 = 0.999',
      'Yogi\n• 改了 Adam 中梯度平方指数加权平均的更新方式',
    ]
    const deck = chinesePdfOf(
      slides.map((slide, index) =>
        ['深度学习导论', slide, '某某大学 2026', `第 ${index + 1} 页`].join('\n'),
      ),
      'identity',
    )
    const store = await storeInMemory()
    const parsed = await parseMaterial('优化.pdf', deck)
    const { material } = await store.add({ owner: 'a', space: 's', title: '优化', parsed, at: 1 })
    expect(chunkText(material.text, material.pages).map((chunk) => chunk.text)).toEqual(slides)
    await added(store, 's', '注意力', '注意力汇聚的输出是值的加权平均。')
    await added(store, 's', '池化', '平均池化取窗口内的平均值。')
    await added(store, 's', '函数', '指数函数增长得很快。')
    const hits = store.search('a', 's', '梯度的指数加权平均')
    const fromDeck = hits.filter((hit) => hit.material.id === material.id)
    expect(fromDeck.length).toBeGreaterThan(3)
    for (const hit of fromDeck) expect(hit.chunk.text).toBe(slides[hit.chunk.page! - 1])
  })

  it('searches Chinese and English, and across documents', async () => {
    const store = await storeInMemory()
    await added(store, 's', '编码', '位置编码把序列的顺序告诉模型。')
    await added(store, 's', 'attention', 'Self-attention mixes tokens with no sense of order.')
    await added(store, 's', '无关', '光合作用发生在叶绿体中。')
    const chinese = store.search('a', 's', '位置编码是做什么的')
    expect(chinese[0]?.material.title).toBe('编码')
    expect(chinese[0]?.coverage).toBeGreaterThan(0.5)
    expect(store.search('a', 's', 'attention tokens')[0]?.material.title).toBe('attention')
    const both = store.search('a', 's', '位置编码 attention').map((hit) => hit.material.title)
    expect(both).toEqual(expect.arrayContaining(['编码', 'attention']))
    expect(store.search('a', 's', '量子纠缠')).toEqual([])
  })

  it('keeps people and spaces apart', async () => {
    const store = await storeInMemory()
    const { material } = await added(store, 's1', 'one', '位置编码')
    expect(store.search('a', 's2', '位置编码')).toEqual([])
    expect(store.search('b', 's1', '位置编码')).toEqual([])
    expect(store.get('b', material.id)).toBeUndefined()
    expect(await store.remove('b', material.id)).toBe(false)
    expect(store.list('b', 's1')).toEqual([])
    expect(store.list('a', 's1')).toHaveLength(1)
  })

  it('stops finding what was removed or replaced, and allows it again', async () => {
    const store = await storeInMemory()
    const { material } = await added(store, 's', 'one', '位置编码')
    expect(store.search('a', 's', '位置编码')).toHaveLength(1)
    const next = await store.replace('a', material.id, { kind: 'text', text: '注意力机制' })
    expect(next?.version).toBe(2)
    expect(store.search('a', 's', '位置编码')).toEqual([])
    expect(store.search('a', 's', '注意力')).toHaveLength(1)
    expect(await store.remove('a', material.id)).toBe(true)
    expect(store.search('a', 's', '注意力')).toEqual([])
    expect(store.list('a', 's')).toEqual([])
    expect((await added(store, 's', 'back', '注意力机制')).duplicate).toBe(false)
  })

  it('survives a restart, and what was deleted leaves the file', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'episteme-workbench-'))
    const path = join(directory, 'graph.db')
    try {
      const first = await CognitiveSession.open({ filePath: path, scene: workbenchScene })
      const store = await MaterialStore.open(first.sceneLog('materials'))
      await added(store, 's', 'kept', '保留的位置编码')
      const gone = await added(store, 's', 'gone', '要删除的秘密内容')
      await store.remove('a', gone.material.id)
      await first.close()

      const second = await CognitiveSession.open({ filePath: path, scene: workbenchScene })
      const log = second.sceneLog('materials')
      expect((await log.read()).join('\n')).not.toContain('秘密')
      const reopened = await MaterialStore.open(log)
      expect(reopened.list('a', 's').map((material) => material.title)).toEqual(['kept'])
      expect(reopened.search('a', 's', '位置编码')).toHaveLength(1)
      await second.close()
    } finally {
      await rm(directory, { recursive: true, force: true, maxRetries: 5 })
    }
  })

  it('refuses a log it cannot read rather than skipping it', async () => {
    const session = await CognitiveSession.open({ scene: workbenchScene })
    const log = session.sceneLog('materials')
    await log.append('{"schemaVersion":99}')
    await expect(MaterialStore.open(log)).rejects.toThrow(/material log/)
  })
})
