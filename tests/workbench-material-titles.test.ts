import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startService, type EpistemeService } from '@episteme/service'
import {
  cleanTitle,
  ModelSettings,
  materialTitle,
  parseMaterial,
  workbenchProfile,
  type FoundPassage,
  type Space,
} from '@mindlink/workbench'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveNote } from '../apps/workbench/web/src/materialReading.js'
import { pdfOf } from './pdf.js'
import { pageBody, rest } from './rest.js'

/**
 * A material is named as a person reads it: a PDF's own title, else its title page's first line, a note's front matter
 * title or its one top heading, else its file name without the extension. The file name stays beside it, and a note's
 * links and a lecture's number still go by it. The person can rename it; an agent cannot.
 */

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)
const titled = async (fileName: string, content: Uint8Array): Promise<string> =>
  materialTitle(fileName, await parseMaterial(fileName, content))
const SLIDE = 'Attention\nQueries and keys decide the weights of the values in every head.'

describe('the title a material keeps', () => {
  it('reads a PDF’s own title, unless it is what an editor fills in', async () => {
    const pages = ['Lecture 2 Attention\nDr. Lin', SLIDE]
    expect(await titled('lecture02.pdf', pdfOf(pages, { title: 'Attention Mechanisms' }))).toBe(
      'Attention Mechanisms',
    )
    for (const placeholder of ['untitled', 'Microsoft PowerPoint - deck.pptx', 'slides.tex']) {
      expect(await titled('lecture02.pdf', pdfOf(pages, { title: placeholder }))).toBe(
        'Lecture 2 Attention',
      )
    }
  })

  it('reads the first line of a title page, and nothing from a first page that is already the text', async () => {
    expect(await titled('lecture02.pdf', pdfOf(['Lecture 2 Attention\nDr. Lin', SLIDE]))).toBe(
      'Lecture 2 Attention',
    )
    const prose = Array.from({ length: 8 }, (_, at) => `Line ${at + 1} of a page that is all text.`)
    expect(await titled('chapter3.pdf', pdfOf([prose.join('\n'), SLIDE]))).toBe('chapter3')
    expect(await titled('notes.pdf', pdfOf(['It begins with a sentence.\nMore', SLIDE]))).toBe(
      'notes',
    )
  })

  it('reads a note’s front matter title, else its one top heading, else its file name', async () => {
    expect(
      await titled('a.md', bytes('---\ntitle: "注意力机制"\ntags: [nlp]\n---\n# 别的\n\n正文。')),
    ).toBe('注意力机制')
    expect(await titled('第3章/注意力.md', bytes('# 注意力 **机制**\n\n## 评分\n\n正文。'))).toBe(
      '注意力 机制',
    )
    expect(await titled('第3章/注意力.md', bytes('# 为什么\n\n正文。\n\n# 用法\n\n正文。'))).toBe(
      '注意力',
    )
    expect(await titled('代码.md', bytes('```\n# 不是标题\n```\n\n正文。'))).toBe('代码')
    expect(await titled('读书笔记.txt', bytes('# 纯文本不读标题\n正文。'))).toBe('读书笔记')
  })
})

describe('a title read from the file or given by the person', () => {
  it('keeps no mark that reorders or hides its words, and no control character', async () => {
    const pages = ['Lecture 2 Attention\nDr. Lin', SLIDE]
    const spoofed = 'Attention\u202Efdp.exe\u200B'
    expect(await titled('lecture02.pdf', pdfOf(pages, { title: spoofed }))).toBe('Attentionfdp.exe')
    expect(
      await titled('a.md', bytes('---\ntitle: "注意力\u2067机制\u2069\u0085"\n---\n正文。')),
    ).toBe('注意力机制')
    expect(cleanTitle('\u202B 第 2 讲\u0007注意力 \uFEFF')).toBe('第 2 讲 注意力')
    expect(await titled('笔记/\u202E笔记\u200F.txt', bytes('正文。'))).toBe('笔记')
  })
})

describe('a note’s links', () => {
  it('lead to the note by its file name, whatever it is titled', () => {
    const space = [
      { id: 'a', title: '分词：从字到词元', fileName: '基础/分词.md' },
      { id: 'b', title: '分词', fileName: '草稿/别的.md' },
      { id: 'c', title: '旧的.md' },
    ]
    expect(resolveNote('分词', space)?.id).toBe('a')
    expect(resolveNote('旧的', space)?.id).toBe('c')
  })
})

describe('titles through the API', () => {
  let directory: string
  let service: EpistemeService
  let space: Space
  const scene = '/scene/workbench'
  const call = <T>(path: string, body?: unknown) => pageBody<T>(service, path, body)
  const lecture = (name: string, topic: string) =>
    pdfOf([
      `${name}\nDr. Lin`,
      `${topic}\nThe first slide of ${topic} says what the lecture covers.`,
      `${topic}\nThe third slide holds the formula with learnable parameters.`,
    ])
  const upload = (fileName: string, content: Uint8Array) =>
    call<{ id: string }>(`${scene}/materials`, {
      space: space.id,
      fileName,
      contentBase64: Buffer.from(content).toString('base64'),
    })
  const listed = async () =>
    (
      await call<{ materials: { id: string; title: string; fileName?: string }[] }>(
        `${scene}/materials?space=${space.id}`,
      )
    ).materials

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'mindlink-titles-'))
    const settings = await ModelSettings.open(join(directory, 'model.json'))
    service = await startService({
      graph: join(directory, 'graph.db'),
      port: 0,
      profile: workbenchProfile({ model: settings, modelSettings: settings }),
    })
    space = (await call<{ space: Space }>(`${scene}/spaces`, { name: '期末复习' })).space
  })

  afterEach(async () => {
    await service.close()
    await rm(directory, { recursive: true, force: true, maxRetries: 5 })
  })

  it('cites a lecture by its title page, keeps the file name, and finds 第 N 讲 by the file', async () => {
    await upload('lecture01.pdf', lecture('Language Models', 'Perplexity'))
    const { id } = await upload(
      'lecture02.pdf',
      lecture('Attention Mechanisms', 'Additive attention'),
    )
    expect(await listed()).toMatchObject([
      { title: 'Language Models', fileName: 'lecture01.pdf' },
      { id, title: 'Attention Mechanisms', fileName: 'lecture02.pdf' },
    ])

    const ask = () =>
      call<{ passages?: readonly FoundPassage[] }>(`${scene}/ask`, {
        space: space.id,
        question: '第 2 讲第 3 页有哪些可学习参数',
      })
    expect((await ask()).passages?.[0]).toMatchObject({ title: 'Attention Mechanisms', page: 3 })

    // The person's own name for it; the file, its lecture number and its page stay.
    await call(`${scene}/materials/rename`, { id, title: '  第 2 讲   注意力  ' })
    expect((await listed())[1]).toMatchObject({
      id,
      title: '第 2 讲 注意力',
      fileName: 'lecture02.pdf',
    })
    expect((await ask()).passages?.[0]).toMatchObject({ title: '第 2 讲 注意力', page: 3 })
  })

  it('tells a material named in another space by its title, and never one whose name this space also has', async () => {
    await upload('lecture01.pdf', lecture('Language Models', 'Perplexity'))
    const other = (await call<{ space: Space }>(`${scene}/spaces`, { name: '另一门课' })).space
    const ask = (question: string, at = other) =>
      call<{ failure?: { code: string } }>(`${scene}/ask`, { space: at.id, question })
    // Another course's first lecture has the same file name.
    await call(`${scene}/materials`, {
      space: other.id,
      fileName: 'lecture01.pdf',
      contentBase64: Buffer.from(lecture('Compilers', 'Parsing')).toString('base64'),
    })
    expect((await ask('@lecture01.pdf 讲了什么')).failure?.code).not.toBe('material_elsewhere')
    expect((await ask('@Compilers 讲了什么')).failure?.code).not.toBe('material_elsewhere')
    // The title the page puts after `@` names the material as its file name did.
    expect((await ask('@Language Models 讲了什么')).failure?.code).toBe('material_elsewhere')
    expect((await ask('@language models，讲了什么')).failure?.code).toBe('material_elsewhere')
    expect((await ask('@Language Modelsxyz 讲了什么')).failure?.code).not.toBe('material_elsewhere')
    expect((await ask('@Language Models 讲了什么', space)).failure?.code).not.toBe(
      'material_elsewhere',
    )
  })

  it('renames only the person’s own material, never to nothing', async () => {
    const { id } = await upload('笔记.md', bytes('# 位置编码\n\n位置编码把序列的顺序告诉模型。\n'))
    expect(await listed()).toMatchObject([{ id, title: '位置编码', fileName: '笔记.md' }])
    const token = service.humanToken
    const blank = await rest(
      service.apiUrl,
      `${scene}/materials/rename`,
      { id, title: '  ' },
      token,
    )
    expect(blank.status).toBe(422)
    const unseen = await rest(
      service.apiUrl,
      `${scene}/materials/rename`,
      { id, title: '\u202E\u200B\u0007' },
      token,
    )
    expect(unseen.status).toBe(422)
    await rest(
      service.apiUrl,
      `${scene}/materials/rename`,
      { id, title: '位置\u202E编码\u0000笔记' },
      token,
    )
    expect((await listed())[0]?.title).toBe('位置编码 笔记')
    await rest(service.apiUrl, `${scene}/materials/rename`, { id, title: '位置编码' }, token)
    const missing = await rest(
      service.apiUrl,
      `${scene}/materials/rename`,
      { id: 'mat_none', title: '别的' },
      token,
    )
    expect([missing.status, (missing.body as { code?: string }).code]).toEqual([
      422,
      'unknown_material',
    ])
    expect((await listed())[0]?.title).toBe('位置编码')
  })
})
