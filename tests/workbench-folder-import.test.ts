import { SimulatedModel } from './simulated-model.js'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startService, type EpistemeService } from '@episteme/service'
import {
  cleanObsidianMarkdown,
  parseMaterial,
  workbenchProfile,
  type Answer,
} from '@mindlink/workbench'
import { afterEach, describe, expect, it } from 'vitest'
import {
  importable,
  progressLine,
  sendInOrder,
  tallyOf,
} from '../apps/workbench/web/src/folderImport.js'
import { rest } from './rest.js'

/** A small Obsidian vault: notes in folders, its own `.obsidian/` settings and a `.trash/`. */
const VAULT = fileURLToPath(new URL('./obsidian-vault', import.meta.url))
const scene = '/scene/workbench'

describe('Obsidian notes as material', () => {
  it('drops YAML front matter, and only at the very start', () => {
    expect(cleanObsidianMarkdown('---\ntitle: 分词\ncssclass: wide\n---\n\n# 分词\n正文')).toBe(
      '# 分词\n正文',
    )
    expect(cleanObsidianMarkdown('---\n---\n正文')).toBe('正文')
    expect(cleanObsidianMarkdown('# 标题\n\n---\n\n下一节\n\n---\n')).toBe(
      '# 标题\n\n---\n\n下一节\n\n---\n',
    )
    expect(cleanObsidianMarkdown('---\n没有结束的分隔')).toBe('---\n没有结束的分隔')
  })

  it('keeps the aliases and tags of front matter as one line under the first heading', () => {
    expect(cleanObsidianMarkdown('---\ntitle: 分词\ntags: [a, b]\n---\n\n# 分词\n正文')).toBe(
      '# 分词\n\n标签：#a #b\n\n正文',
    )
    expect(
      cleanObsidianMarkdown(
        '---\naliases:\n  - "BPE"\n  - 字节对编码\ntags: nlp #基础\nalias: BPE\n---\n正文',
      ),
    ).toBe('别名：BPE、字节对编码；标签：#nlp #基础\n\n正文')
    expect(cleanObsidianMarkdown("---\ntags:\n- 'llm/注意力'\nnext: 1\n---\n## 小节\n")).toBe(
      '## 小节\n\n标签：#llm/注意力\n\n',
    )
  })

  it('drops block ids, at a line end or alone on a line, and leaves a power of a number', () => {
    expect(cleanObsidianMarkdown('残差连接直接回传。 ^res1\n\n- 一\n- 二\n^list-a\n\n下文')).toBe(
      '残差连接直接回传。\n\n- 一\n- 二\n\n下文',
    )
    expect(cleanObsidianMarkdown('写作 2 ^2\n`x ^b1`')).toBe('写作 2 ^2\n`x ^b1`')
  })

  it('shows a wikilink as the words Obsidian shows', () => {
    expect(cleanObsidianMarkdown('见 [[词表]] 和 [[词表|词表的大小]]。')).toBe(
      '见 词表 和 词表的大小。',
    )
    expect(cleanObsidianMarkdown('[[注意力#缩放点积]] [[#小节]] [[分词#^b1]] [[a/b.md]]')).toBe(
      '注意力 > 缩放点积 小节 分词 a/b.md',
    )
  })

  it('drops embedded pictures and PDFs, and keeps an embedded note as its name', () => {
    expect(cleanObsidianMarkdown('上文\n\n![[图.png]]\n\n下文 ![[讲义.pdf#page=3]]')).toBe(
      '上文\n\n下文 ',
    )
    expect(cleanObsidianMarkdown('![[另一篇笔记]]')).toBe('另一篇笔记')
  })

  it('leaves code, tags and plain Markdown as written, and drops comments', () => {
    const code = '```python\n# [[不是链接]]\nx = 1\n```'
    expect(cleanObsidianMarkdown(`前 [[a]]\n${code}\n后 [[b]]`)).toBe(`前 a\n${code}\n后 b`)
    expect(cleanObsidianMarkdown('~~~~\n[[a]]\n~~~\n[[b]]\n~~~~\n[[c]]')).toBe(
      '~~~~\n[[a]]\n~~~\n[[b]]\n~~~~\nc',
    )
    expect(cleanObsidianMarkdown('`[[x]]` 和 [[y]] #tag ![图](a.png)')).toBe(
      '`[[x]]` 和 y #tag ![图](a.png)',
    )
    expect(cleanObsidianMarkdown('留下%%不留%%这些')).toBe('留下这些')
  })

  it('cleans Markdown only, so a text file keeps its brackets', async () => {
    expect((await parseMaterial('a.md', new TextEncoder().encode('[[x]]'))).text).toBe('x')
    expect((await parseMaterial('a.txt', new TextEncoder().encode('[[x]]'))).text).toBe('[[x]]')
  })
})

describe('picking a folder', () => {
  const picked = (path: string) => ({
    name: path.split('/').at(-1) ?? path,
    webkitRelativePath: path,
  })

  it('keeps notes and PDFs under their path inside the folder, and skips the rest', () => {
    const taken = importable([
      picked('vault/第3章/注意力.md'),
      picked('vault/.obsidian/README.md'),
      picked('vault/.trash/旧.md'),
      picked('vault/第3章/.DS_Store'),
      picked('vault/附件/图.png'),
      picked('vault/复习地图.canvas'),
      picked('vault/画板.excalidraw.md'),
      picked('vault/讲义.PDF'),
      picked('vault/第10章/总结.markdown'),
      picked('vault/第2章/记录.txt'),
    ])
    expect(taken.map(({ title }) => title)).toEqual([
      '第2章/记录.txt',
      '第3章/注意力.md',
      '第10章/总结.markdown',
      '讲义.PDF',
    ])
  })

  it('titles a file picked on its own by its name', () => {
    expect(importable([{ name: '笔记.md', webkitRelativePath: '' }])).toEqual([
      { file: { name: '笔记.md', webkitRelativePath: '' }, title: '笔记.md' },
    ])
  })
})

describe('a folder of many files', () => {
  it('counts what happened in one line, naming only what did', () => {
    const states = [
      ...Array<'kept'>(120).fill('kept'),
      ...Array<'duplicate'>(4).fill('duplicate'),
      ...Array<'refused'>(2).fill('refused'),
      ...Array<'waiting'>(204).fill('waiting'),
    ]
    expect(progressLine(tallyOf(states))).toBe('已加入 120 / 330，重复 4，未加入 2')
    expect(progressLine(tallyOf(['kept', 'waiting', 'waiting']))).toBe('已加入 1 / 3')
    expect(progressLine(tallyOf(['kept', 'refused', 'skipped', 'skipped']))).toBe(
      '已加入 1 / 4，未加入 1，已停止，剩下 2 份没有上传',
    )
  })

  it('sends in order, reading only a little ahead, and stops when asked', async () => {
    const events: string[] = []
    let reading = 0
    let most = 0
    const items = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
    let stop = false
    const sent = await sendInOrder(
      items,
      async (item) => {
        reading += 1
        most = Math.max(most, reading)
        events.push(`read ${item}`)
        await new Promise((resolve) => setTimeout(resolve, 1))
        reading -= 1
        if (item === 'c') throw new Error('unreadable')
        return item.toUpperCase()
      },
      async (item, content, index) => {
        try {
          events.push(`send ${await content}`)
        } catch {
          events.push(`refused ${item}`)
        }
        if (index === 3) stop = true
      },
      { ahead: 2, stopped: () => stop },
    )
    expect(sent).toBe(4)
    expect(events.filter((event) => !event.startsWith('read'))).toEqual([
      'send A',
      'send B',
      'refused c',
      'send D',
    ])
    // Never more than the one on its way and two ahead, and nothing read past what could still be sent.
    expect(most).toBeLessThanOrEqual(3)
    expect(events.indexOf('read d')).toBeGreaterThan(events.indexOf('send A'))
    expect(events).toContain('read f')
    expect(events).not.toContain('read g')
  })

  it('leaves a failed read ahead for its own turn, without an unhandled rejection', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    try {
      const sent = await sendInOrder(
        ['slow', 'bad'],
        (item) =>
          item === 'bad'
            ? Promise.reject(new Error('unreadable'))
            : new Promise<string>((resolve) => setTimeout(() => resolve(item), 20)),
        async (_item, content) => {
          await content.catch(() => undefined)
        },
        { ahead: 2, stopped: () => false },
      )
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(sent).toBe(2)
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})

describe('a vault through the API', () => {
  let directory: string | undefined
  let service: EpistemeService | undefined

  afterEach(async () => {
    await service?.close()
    if (directory !== undefined)
      await rm(directory, { recursive: true, force: true, maxRetries: 5 })
  })

  it('takes every note once, under its folder path, and cites what the note reads', async () => {
    directory = await mkdtemp(join(tmpdir(), 'mindlink-vault-'))
    service = await startService({
      graph: join(directory, 'graph.db'),
      port: 0,
      profile: workbenchProfile({ model: new SimulatedModel() }),
    })
    const call = <T>(path: string, body?: unknown) =>
      rest<T & { code?: string }>(service!.apiUrl, path, body, service!.humanToken)
    const space = (await call<{ space: { id: string } }>(`${scene}/spaces`, { name: '期末复习' }))
      .body.space

    const files = (await readdir(VAULT, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const path = join(entry.parentPath, entry.name)
        return {
          name: entry.name,
          webkitRelativePath: ['obsidian-vault', ...relative(VAULT, path).split(sep)].join('/'),
          path,
        }
      })
    expect(files.some((file) => file.webkitRelativePath.includes('/.obsidian/'))).toBe(true)

    const outcomes: Record<string, boolean | string> = {}
    for (const { file, title } of importable(files)) {
      const { status, body } = await call<{ duplicate: boolean }>(`${scene}/materials`, {
        space: space.id,
        fileName: title,
        contentBase64: (await readFile(file.path)).toString('base64'),
      })
      outcomes[title] = status === 200 ? body.duplicate : (body.code ?? String(status))
    }
    expect(outcomes).toEqual({
      '基础/分词.md': false,
      '基础/注意力.md': false,
      '训练/Transformer复习.md': false,
      '训练/小型GPT训练循环.md': false,
      '训练/注意力-副本.md': true,
    })

    const listed = await call<{ materials: { id: string; title: string; fileName?: string }[] }>(
      `${scene}/materials?space=${space.id}`,
    )
    const attention = listed.body.materials.find(
      (material) => material.fileName === '基础/注意力.md',
    )
    const read = await call<{ material: { text: string } }>(`${scene}/material?id=${attention?.id}`)
    expect(read.body.material.text).not.toMatch(/!\[\[|%%/u)
    expect(read.body.material.text).toContain('见 缩放的理由 和 分词。')
    expect(read.body.material.text).toContain('# [[这里不是链接]]')
    const review = listed.body.materials.find(
      (material) => material.fileName === '训练/Transformer复习.md',
    )
    const reviewText = (
      await call<{ material: { text: string } }>(`${scene}/material?id=${review?.id}`)
    ).body.material.text
    expect(reviewText).toContain('别名：Transformer 复习、变换器；标签：#LLM #期末')
    expect(reviewText).toContain('> [!warning]- 易错点')
    expect(reviewText).not.toMatch(/\[\[|%%|\^(?:scale-tip|res1)|aliases:|架构图/u)

    const asked = await call<{ answer?: Answer }>(`${scene}/ask`, {
      space: space.id,
      question: '缩放点积为什么要除以维度',
    })
    const citations = asked.body.answer?.citations ?? []
    expect(citations.length).toBeGreaterThan(0)
    for (const citation of citations) {
      const cited = await call<{ material: { text: string } }>(
        `${scene}/material?id=${citation.materialId}`,
      )
      expect(cited.body.material.text.slice(citation.start, citation.end)).toBe(citation.quote)
      expect(citation.quote).not.toContain('[[注意力')
    }
  })
})
