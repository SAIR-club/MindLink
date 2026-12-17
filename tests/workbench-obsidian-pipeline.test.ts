import { readFile } from 'node:fs/promises'
import {
  buildAnkiExport,
  chunkText,
  type Citation,
  cleanObsidianMarkdown,
  clozeIn,
  coverage,
  plainMarkup,
  tokenize,
} from '@mindlink/workbench'
import { describe, expect, it } from 'vitest'

/** The vault's review note, as material keeps it. */
const text = cleanObsidianMarkdown(
  await readFile(new URL('./obsidian-vault/训练/Transformer复习.md', import.meta.url), 'utf8'),
)

const cite = (quote: string, n = 1): Citation => {
  const start = text.indexOf(quote)
  expect(start).toBeGreaterThanOrEqual(0)
  return {
    n,
    materialId: 'review',
    title: '训练/Transformer复习.md',
    materialVersion: 1,
    start,
    end: start + quote.length,
    line: 1,
    quote,
  }
}

/** From the start of the line holding `from` up to the line holding `to`. */
const between = (from: string, to: string): string =>
  text.slice(text.lastIndexOf('\n', text.indexOf(from)) + 1, text.indexOf(to))

describe('an Obsidian note through search', () => {
  it('cuts passages that are exactly the stored text, the first under the note heading', () => {
    const chunks = chunkText(text)
    for (const chunk of chunks) expect(text.slice(chunk.start, chunk.end)).toBe(chunk.text)
    expect(chunks[0]?.section).toBe('Transformer 复习')
    expect(chunks[0]?.text).toContain('别名：Transformer 复习、变换器；标签：#LLM #期末')
  })

  it('finds the note by an alias or a tag, and not by markup', () => {
    const words = tokenize(text)
    expect(words).toEqual(expect.arrayContaining(['变换', '换器', 'llm', '期末', '易错']))
    for (const markup of ['note', 'warning', 'x', 'aliases', 'tags', 'scale', 'tip', 'res1'])
      expect(words).not.toContain(markup)
    expect(coverage('变换器 期末', text)).toBe(1)
    expect(tokenize('> [!Warning]- 易错点\n- [x] 复习\n- [ ] 手推')).toEqual(
      tokenize('易错点\n复习\n手推'),
    )
  })
})

describe('an Obsidian note read back in short', () => {
  it('reads a callout as its title leading its words, with no marks left', () => {
    const note = between('[!note]', '> [!warning]')
    expect(plainMarkup(note)).toBe(
      '自注意力的一句话：每个位置都用自己的查询去问所有位置，再按 相似度加权求和 得到新的表示。',
    )
    expect(plainMarkup(between('[!warning]', '残差'))).toBe(
      '易错点：缩放因子是键向量维度的平方根，不是序列长度。',
    )
    expect(plainMarkup('> [!tip]\n> 先算形状。 ^b1 %%不读%%')).toBe('先算形状。')
    expect(plainMarkup('- [x] 复习注意力')).toBe('复习注意力')
  })

  it('cuts a blank from the words of a callout, never from a tag or a callout type', () => {
    const quote = between('[!note]', '> [!warning]')
    const question = clozeIn('自注意力', [cite(quote)])
    expect(question?.kind).toBe('cloze')
    expect(question?.prompt).not.toMatch(/\[!|==|>/u)
    expect(question?.citation.quote).toBe(quote)

    const tagged = clozeIn('复习', [cite('这一页串起 注意力、分词器 和 训练 三篇笔记。#复习')])
    expect(tagged?.answer).not.toMatch(/复习/u)
    const onlyTags = clozeIn('期末', [cite('别名：Transformer 复习、变换器；标签：#LLM #期末')])
    expect(onlyTags?.answer ?? '').not.toMatch(/^(?:LLM|期末)$/u)
  })

  it('exports a card with the callout read as words', () => {
    const quote = between('[!note]', '> [!warning]')
    const cloze = clozeIn('自注意力', [cite(quote)])
    const exported = buildAnkiExport({
      spaceName: '期末复习',
      items: [
        {
          label: '自注意力按相似度加权求和',
          quotes: [cite(quote)],
          status: 'shaky',
          ...(cloze === undefined ? {} : { cloze }),
        },
      ],
    })
    expect(exported.text).toContain('相似度加权求和')
    expect(exported.text).not.toMatch(/\[!note\]|==|\^scale/u)
  })
})
