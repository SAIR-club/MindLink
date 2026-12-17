import { CognitiveSession } from '@episteme/application'
import { readFile } from 'node:fs/promises'
import {
  type Citation,
  chunkText,
  cleanObsidianMarkdown,
  clozeIn,
  MaterialStore,
  parseMaterial,
  plainMarkup,
  readObsidianNote,
  tokenize,
  workbenchScene,
} from '@mindlink/workbench'
import { describe, expect, it } from 'vitest'

const vault = (path: string): Promise<string> =>
  readFile(new URL(`./obsidian-vault/${path}`, import.meta.url), 'utf8')

const shown = (text: string, links: readonly { start: number; end: number }[]): string[] =>
  links.map((link) => text.slice(link.start, link.end))

describe('a note keeps its wikilinks beside its text', () => {
  it('keeps the shown words in the text and each target, heading and alias beside it', async () => {
    const markdown = await vault('训练/Transformer复习.md')
    const { text, links } = readObsidianNote(markdown)
    expect(text).toBe(cleanObsidianMarkdown(markdown))
    expect(shown(text, links)).toEqual(['注意力', '分词器', '训练', '分词'])
    expect(links.map(({ note, heading }) => ({ note, heading }))).toEqual([
      { note: '注意力', heading: undefined },
      { note: '分词', heading: undefined },
      { note: '小型GPT训练循环', heading: '训练循环' },
      { note: '分词', heading: undefined },
    ])
    // An embedded picture still leaves nothing behind.
    expect(text).not.toContain('架构图')
  })

  it('reads a block link as the note alone, and nothing inside code as a link', async () => {
    const { text, links } = readObsidianNote(await vault('基础/注意力.md'))
    expect(links.map((link) => link.note)).toEqual(['注意力', '分词'])
    expect(links[0]).toMatchObject({ heading: '缩放点积' })
    expect(links[1]?.heading).toBeUndefined()
    expect(shown(text, links)).toEqual(['缩放的理由', '分词'])
    expect(text).toContain('[[这里不是链接]]')
    expect(text).toContain('`[[也不是链接]]`')
    expect(text).not.toContain('注意力示意图')
  })

  it('places links after front matter, removed comments and block ids exactly', () => {
    const markdown =
      '---\naliases: [甲]\n---\n# 题\n\n%%不读%%先看 [[A/B.md#一#二|乙]] ^b1\n\n再看 [[#本节]] 和 [[#^c]]。'
    const { text, links } = readObsidianNote(markdown)
    expect(text).toBe(cleanObsidianMarkdown(markdown))
    expect(shown(text, links)).toEqual(['乙', '本节'])
    expect(links).toMatchObject([
      { note: 'A/B.md', heading: '二' },
      { note: '', heading: '本节' },
    ])
  })

  it('keeps the text and no links for a note that already holds the marks the cleaning borrows', () => {
    const markdown = '奇怪 [[甲]]'
    expect(readObsidianNote(markdown)).toEqual({ text: '奇怪 甲', links: [] })
  })

  it('stores links with an uploaded note, never in its text', async () => {
    const parsed = await parseMaterial(
      'a.md',
      new TextEncoder().encode('见 [[量子退火#隧穿效应|这里]]。'),
    )
    expect(parsed.text).toBe('见 这里。')
    expect(parsed.links).toEqual([{ start: 2, end: 4, note: '量子退火', heading: '隧穿效应' }])
    const plain = await parseMaterial('a.txt', new TextEncoder().encode('见 [[量子退火]]。'))
    expect(plain.links).toBeUndefined()
    expect(
      (await parseMaterial('b.md', new TextEncoder().encode('没有链接'))).links,
    ).toBeUndefined()
  })
})

describe('a link target stays out of search, excerpts and practice', () => {
  const markdown = '# 退火\n\n模拟时要看 [[量子退火#隧穿效应|这一步]] 的能量。'
  const { text } = readObsidianNote(markdown)

  it('searches the shown words only', () => {
    const words = tokenize(text)
    expect(words).toEqual(tokenize('# 退火\n\n模拟时要看 这一步 的能量。'))
    for (const target of ['量子', '隧穿', '效应']) expect(words).not.toContain(target)
    for (const chunk of chunkText(text)) expect(chunk.text).not.toContain('隧穿')
  })

  it('reads back and blanks only the words the note shows', () => {
    expect(plainMarkup(text)).not.toMatch(/隧穿|mindlink|\[\[/u)
    const quote = '模拟时要看 这一步 的能量。'
    const start = text.indexOf(quote)
    const citation: Citation = {
      n: 1,
      materialId: 'm',
      title: '退火.md',
      materialVersion: 1,
      start,
      end: start + quote.length,
      line: 3,
      quote,
    }
    const question = clozeIn('能量', [citation])
    expect(`${question?.prompt ?? ''}${question?.answer ?? ''}`).not.toMatch(/隧穿|量子/u)
  })
})

describe('the material store', () => {
  it('keeps links with the material, leaves them out of a list, and finds the same words a duplicate', async () => {
    const session = await CognitiveSession.open({ scene: workbenchScene })
    const store = await MaterialStore.open(session.sceneLog('materials'))
    const parsed = await parseMaterial('a.md', new TextEncoder().encode('见 [[乙]]。'))
    const { material } = await store.add({ owner: 'p', space: 's', title: 'a.md', parsed, at: 1 })
    expect(store.get('p', material.id)?.links).toEqual([{ start: 2, end: 3, note: '乙' }])
    expect(store.list('p', 's')[0]).not.toHaveProperty('links')
    const again = await store.add({
      owner: 'p',
      space: 's',
      title: 'b.md',
      parsed: { kind: 'markdown', text: '见 乙。' },
      at: 2,
    })
    expect(again.duplicate).toBe(true)
    const replaced = await store.replace('p', material.id, { kind: 'markdown', text: '没有了' })
    expect(replaced?.links).toBeUndefined()
  })
})
