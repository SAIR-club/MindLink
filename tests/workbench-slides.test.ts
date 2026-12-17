import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CognitiveSession } from '@episteme/application'
import { startService, type EpistemeService } from '@episteme/service'
import {
  asksFor,
  chunkText,
  excerptOf,
  lectureAsked,
  MaterialStore,
  ModelSettings,
  pageAsked,
  pageKind,
  pageName,
  passagesFor,
  placeAt,
  proseSentences,
  titleNumbers,
  workbenchProfile,
  workbenchScene,
  type PageSpan,
  type Space,
} from '@mindlink/workbench'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { pdfOf } from './pdf.js'
import { pageBody } from './rest.js'

/**
 * Reviewing lecture slides for an exam: a page per slide, a title on each, short points, a formula or a figure on a
 * page of its own. The title names a slide and says nothing; a question names the page it is about; a point picked off
 * a slide is short enough that the person's own words hold all of it.
 */

/** A deck as a PDF reads once its running header and footer are gone: one string per page. */
function deck(pages: readonly string[]): { text: string; pages: PageSpan[] } {
  let text = ''
  const spans: PageSpan[] = []
  pages.forEach((page, index) => {
    if (index > 0) text += '\n'
    spans.push({ page: index + 1, start: text.length, end: text.length + page.length })
    text += page
  })
  return { text, pages: spans }
}

const ATTENTION = [
  '第 2 讲 注意力机制',
  '本讲内容\n• 一、注意力评分函数\n• 二、多头注意力',
  '加性注意力\n• 当查询和键是不同长度的矢量时，可以使用加性注意力作为评分函数。',
  '加性注意力\n• $$a(\\mathbf q, \\mathbf k) = \\mathbf w_v^\\top \\tanh(\\mathbf W_q\\mathbf q + \\mathbf W_k \\mathbf k)$$',
  '加性注意力\n• 其中可学习的参数是查询的投影、键的投影和一个向量。',
  '多头注意力\n• 这种设计被称为多头注意力（multihead attention）。\n• 对于h个注意力汇聚输出，每一个注意力汇聚都被称作一个头（head）。\n• 每个头的输出拼接后再经过一个全连接层。',
  '多头注意力\n图 2 多头注意力：多个头连结然后线性变换',
]
const RNN = [
  '第 1 讲 循环神经网络',
  '困惑度（Perplexity）\n• 一个更好的语言模型应该能让我们更准确地预测下一个词元。',
  '困惑度（Perplexity）\n• 困惑度是下一个词元的平均交叉熵的指数。',
  '加性注意力的前身\n• 序列到序列学习中，编码器把整个输入压成一个向量。',
]

describe('a slide title', () => {
  const slide = ATTENTION[5]!

  it('is not a sentence of the slide', () => {
    expect(proseSentences(slide)).toEqual([
      '• 这种设计被称为多头注意力（multihead attention）。',
      '• 对于h个注意力汇聚输出，每一个注意力汇聚都被称作一个头（head）。',
      '• 每个头的输出拼接后再经过一个全连接层。',
    ])
  })

  it('is not what a passage shows for a question in its words', () => {
    const shown = excerptOf(
      '困惑度（Perplexity）\n• 困惑度是下一个词元的平均交叉熵的指数。',
      { about: '困惑度是怎么定义的' },
      { math: 'text', neighbours: 'none' },
    )
    expect(shown?.text).toBe('困惑度是下一个词元的平均交叉熵的指数。')
  })

  it('does not run on into the caption under it', () => {
    expect(proseSentences(ATTENTION[6]!)).toEqual(['图 2 多头注意力：多个头连结然后线性变换'])
  })

  it('stays when it is all the passage has, or is a line of prose', () => {
    expect(proseSentences('第一部分 注意力评分函数')).toEqual(['第一部分 注意力评分函数'])
    // A wrapped line of a paragraph runs on into the next line, as before.
    expect(proseSentences('注意力机制通过查询和键\n计算权重，再加权求和。')).toEqual([
      '注意力机制通过查询和键计算权重，再加权求和。',
    ])
  })
})

describe('a page a question names', () => {
  it('reads the page and the lecture from the question', () => {
    expect(pageAsked('第 2 讲第 14 页的公式是什么意思')).toBe(14)
    expect(pageAsked('第十四页那张图')).toBe(14)
    expect(pageAsked('What does slide 7 say?')).toBe(7)
    expect(pageAsked('see p. 12')).toBe(12)
    expect(pageAsked('第 3 题怎么做')).toBeUndefined()
    expect(pageAsked('top 5 的意思')).toBeUndefined()
    expect(pageAsked('p12 的公式')).toBe(12)
    expect(pageAsked('p12的公式')).toBe(12)
    expect(pageAsked('see p.3 and P 4')).toBe(3)
    for (const words of [
      'P2P 网络怎么工作',
      'p2p 下载',
      'GPT2 的结构',
      'mp3 格式',
      'x-p3 型号',
      'p2-p5 讲的',
    ]) {
      expect(pageAsked(words)).toBeUndefined()
    }
    expect(lectureAsked('第 2 讲第 14 页')).toBe(2)
    expect(lectureAsked('第二讲里的困惑度')).toBe(2)
    expect(lectureAsked('lecture 3 attention')).toBe(3)
    expect(lectureAsked('L2 正则化是什么')).toBeUndefined()
    expect(titleNumbers('lecture02.pdf')).toContain(2)
    expect(titleNumbers('第三讲 注意力.pdf')).toContain(3)
  })

  it('reads a lecture number from a file name, not a year or a course code', () => {
    expect(titleNumbers('cs224n-2024-lecture03.pdf')).toEqual([3])
    expect(titleNumbers('CS231n_Lec_7_CNN.pdf')).toEqual([7])
    expect(titleNumbers('L2-RNN.pdf')).toEqual([2])
    expect(titleNumbers('MATH101 week 4.pdf')).toEqual([4])
    expect(titleNumbers('第3章/第二讲 注意力.md')).toEqual([3, 2])
    expect(titleNumbers('5讲 残差.pdf')).toEqual([5])
    expect(titleNumbers('03 注意力.pdf')).toEqual([3])
    expect(titleNumbers('attention-2.md')).toEqual([2])
    expect(titleNumbers('cs231n notes.pdf')).toEqual([])
    expect(titleNumbers('2024 期末复习.pdf')).toEqual([])
    expect(titleNumbers('2024-03-15 笔记.md')).toEqual([])
    expect(titleNumbers('resnet152.pdf')).toEqual([])
  })

  let session: CognitiveSession
  let store: MaterialStore

  beforeEach(async () => {
    session = await CognitiveSession.open({ scene: workbenchScene })
    store = await MaterialStore.open(session.sceneLog('materials'))
    for (const [title, pages] of [
      ['lecture01.pdf', RNN],
      ['lecture02.pdf', ATTENTION],
    ] as const) {
      await store.add({
        owner: 'me',
        space: 's',
        title,
        parsed: { kind: 'pdf', ...deck(pages) },
        at: 0,
      })
    }
  })

  afterEach(async () => {
    await session.close()
  })

  const first = (question: string) => {
    const hit = passagesFor(store, 'me', 's', question)[0]
    return hit === undefined ? undefined : `${hit.material.title} ${hit.chunk.page}`
  }

  it('comes first, though a formula shares no words with the question', () => {
    expect(first('第 2 讲第 4 页加性注意力的公式是什么意思')).toBe('lecture02.pdf 4')
    // With no lecture named, from the material the question's own words find.
    expect(first('加性注意力第 4 页的公式是什么意思')).toBe('lecture02.pdf 4')
    expect(first('slide 3 of lecture 1: what is perplexity?')).toBe('lecture01.pdf 3')
  })

  it('puts the lecture named before the others, and changes nothing without one', () => {
    expect(first('加性注意力')).toBe('lecture02.pdf 3')
    expect(first('第 1 讲里的加性注意力')).toBe('lecture01.pdf 4')
    expect(
      passagesFor(store, 'me', 's', '第 9 讲里的加性注意力').map((hit) => hit.chunk.start),
    ).toEqual(passagesFor(store, 'me', 's', '加性注意力').map((hit) => hit.chunk.start))
  })
})

describe('a point picked off a slide', () => {
  const scene = '/scene/workbench'
  let directory: string
  let service: EpistemeService
  const call = <T>(path: string, body?: unknown) => pageBody<T>(service, path, body)

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'mindlink-slides-'))
    const settings = await ModelSettings.open(join(directory, 'model.json'))
    service = await startService({
      graph: join(directory, 'graph.db'),
      port: 0,
      profile: workbenchProfile({ model: settings, modelSettings: settings }),
    })
  })

  afterEach(async () => {
    await service.close()
    await rm(directory, { recursive: true, force: true, maxRetries: 5 })
  })

  it('is quizzed from the rest of its slide when the person already wrote all of it', async () => {
    const { space } = await call<{ space: Space }>(`${scene}/spaces`, { name: '期末' })
    const notes = [
      '# 注意力',
      '',
      '## 多头注意力',
      '',
      ...ATTENTION[5]!.split('\n').slice(1),
      '',
    ].join('\n')
    const added = await call<{ id: string }>(`${scene}/materials`, {
      space: space.id,
      fileName: '多头注意力.md',
      contentBase64: Buffer.from(notes).toString('base64'),
    })
    const picked = '这种设计被称为多头注意力（multihead attention）。'
    const start = notes.indexOf(picked)
    const offered = await call<{ suggestions: readonly { id: string }[] }>(
      `${scene}/candidates/passage`,
      {
        space: space.id,
        material: added.id,
        version: 1,
        start,
        end: start + picked.length,
        label: '这种设计被称为多头注意力，英文 multihead attention',
      },
    )
    await call('/suggestions/decide', { id: offered.suggestions[0]!.id, action: 'accept' })
    const round = await call<{
      questions: readonly { question: { kind: string; prompt: string } }[]
      skipped: readonly unknown[]
    }>(`${scene}/quiz/start`, { space: space.id })
    expect(round.skipped).toEqual([])
    expect(round.questions).toHaveLength(1)
    expect(round.questions[0]!.question.kind).toBe('cloze')
    expect(round.questions[0]!.question.prompt).not.toContain('multihead')
  })
})

describe("a slide's name", () => {
  it('is the title its page opens with, on every passage of the page and beside its number', () => {
    const { text, pages } = deck(ATTENTION)
    const named = chunkText(text, pages).map((chunk) => [chunk.page, chunk.slide ?? null])
    expect(named).toEqual([
      [1, null],
      [2, '本讲内容'],
      [3, '加性注意力'],
      [4, '加性注意力'],
      [5, '加性注意力'],
      [6, '多头注意力'],
      [7, '多头注意力'],
    ])
    // Never a section: a title such as `模型` repeats across lectures and would make a poor topic.
    expect(chunkText(text, pages).every((chunk) => chunk.section === undefined)).toBe(true)
    const picked = text.indexOf('每个头的输出')
    expect(placeAt(text, pages, picked)).toEqual({ line: 14, page: 6, slide: '多头注意力' })
    expect(pageName(6, '多头注意力')).toBe('第 6 页 · 多头注意力')
    expect(pageName(4, '$\\mathbf q$ 的投影')).toBe('第 4 页 · \\mathbf q 的投影')
    expect(pageName(1)).toBe('第 1 页')
  })

  it('is not read off a page of prose or a Markdown text', () => {
    const { text, pages } = deck(['注意力机制通过查询和键\n计算权重，再加权求和。'])
    expect(chunkText(text, pages)[0]?.slide).toBeUndefined()
    expect(chunkText(ATTENTION[5]!)[0]?.slide).toBeUndefined()
  })
})

describe('a page that only finds the way', () => {
  it('is an agenda, a title page or a part divider, not a slide of points', () => {
    expect(pageKind(ATTENTION[0]!)).toBe('outline')
    expect(pageKind(ATTENTION[1]!)).toBe('outline')
    expect(pageKind('第二部分 多头注意力')).toBe('outline')
    expect(pageKind('Outline\n- Perplexity\n- Attention')).toBe('outline')
    expect(pageKind('第 2 讲 注意力机制 Attention\n主讲：张老师')).toBe('outline')
    expect(pageKind('小结\n• 多头注意力')).toBe('summary')
    for (const slide of [...ATTENTION.slice(2), ...RNN.slice(1)])
      expect(pageKind(slide)).toBeUndefined()
    expect(pageKind('一个短句就是全部内容。')).toBeUndefined()
  })

  it('is asked for by a question about the outline', () => {
    expect(asksFor('第 2 讲讲了哪些内容', 'outline')).toBe(true)
    expect(asksFor('这门课的大纲是什么', 'outline')).toBe(true)
    expect(asksFor('What is in lecture 3?', 'outline')).toBe(true)
    expect(asksFor('多头注意力是什么', 'outline')).toBe(false)
    expect(asksFor('Which slides cover the course', 'outline')).toBe(true)
    expect(asksFor('Which topics are covered\nin the chapter', 'outline')).toBe(false)
  })

  it('is told from a long question in one pass, not a time that grows with its square', () => {
    // A search weighs every passage of an outline page by it; a question may run to 4000 characters.
    const long = 'what in '.repeat(500)
    const started = performance.now()
    for (let round = 0; round < 5; round += 1) expect(asksFor(long, 'outline')).toBe(false)
    expect(performance.now() - started).toBeLessThan(250)
  })

  let session: CognitiveSession
  let store: MaterialStore

  beforeEach(async () => {
    session = await CognitiveSession.open({ scene: workbenchScene })
    store = await MaterialStore.open(session.sceneLog('materials'))
    const pages = [
      '第 2 讲 注意力机制',
      '本讲内容\n• 一、注意力评分函数\n• 二、多头注意力',
      '第一部分 注意力评分函数',
      '注意力评分函数\n• 选择不同的注意力评分函数会导致不同的注意力汇聚操作。',
      '第二部分 多头注意力',
      ATTENTION[5]!,
    ]
    await store.add({
      owner: 'me',
      space: 's',
      title: 'lecture02.pdf',
      parsed: { kind: 'pdf', ...deck(pages) },
      at: 0,
    })
  })

  afterEach(async () => {
    await session.close()
  })

  const pagesFound = (question: string) =>
    store.search('me', 's', question).map((hit) => hit.chunk.page)

  it('comes after the slides that explain, unless the question asks for the outline', () => {
    expect(pagesFound('注意力评分函数').slice(0, 1)).toEqual([4])
    expect(pagesFound('多头注意力').slice(0, 1)).toEqual([6])
    expect(pagesFound('多头注意力').indexOf(5)).toBeGreaterThan(pagesFound('多头注意力').indexOf(6))
    expect(pagesFound('第 2 讲讲了哪些内容 注意力评分函数 多头注意力')[0]).toBe(2)
  })
})

describe('a deck read over the service', () => {
  const scene = '/scene/workbench'
  let directory: string
  let service: EpistemeService
  const call = <T>(path: string, body?: unknown) => pageBody<T>(service, path, body)

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'mindlink-slides-'))
    const settings = await ModelSettings.open(join(directory, 'model.json'))
    service = await startService({
      graph: join(directory, 'graph.db'),
      port: 0,
      profile: workbenchProfile({ model: settings, modelSettings: settings }),
    })
  })

  afterEach(async () => {
    await service.close()
    await rm(directory, { recursive: true, force: true, maxRetries: 5 })
  })

  it('names each passage by its slide, and keeps the agenda and dividers behind the slides', async () => {
    const { space } = await call<{ space: Space }>(`${scene}/spaces`, { name: 'exam' })
    const bytes = pdfOf([
      'Lecture 2 Language models',
      'Outline\n- Perplexity\n- Attention',
      'Part 1 Perplexity',
      'Perplexity\n- Perplexity is the exponential of the average cross-entropy.',
      'Perplexity\n- A perfect model has a perplexity of 1.',
    ])
    await call(`${scene}/materials`, {
      space: space.id,
      fileName: 'lecture02.pdf',
      contentBase64: Buffer.from(bytes).toString('base64'),
    })
    const asked = await call<{
      passages: readonly { page?: number; slide?: string; section?: string }[]
    }>(`${scene}/ask`, { space: space.id, question: 'What is perplexity?' })
    const places = asked.passages.map((passage) => [passage.page, passage.slide ?? null])
    expect(places.slice(0, 2)).toEqual([
      [4, 'Perplexity'],
      [5, 'Perplexity'],
    ])
    expect(places.filter(([page]) => page === 3 || page === 2)).toEqual(
      places.slice(places.length - places.filter(([page]) => page === 3 || page === 2).length),
    )
    expect(asked.passages.every((passage) => passage.section === undefined)).toBe(true)
  })
})
