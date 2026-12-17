import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startService, type EpistemeService } from '@episteme/service'
import { MaterialRefusal, parseMaterial, workbenchProfile } from '@mindlink/workbench'
import { afterEach, describe, expect, it } from 'vitest'
import { convertedLine } from '../apps/workbench/web/src/folderImport.js'
import { rest } from './rest.js'
import { SimulatedModel } from './simulated-model.js'

/**
 * Notes saved on Chinese Windows: Notepad's "Unicode" and PowerShell 5's `>` write UTF-16 LE with a byte order mark,
 * and older notes are GBK (code page 936). Each reads as the same text, links and offsets as the UTF-8 note.
 */

const note = [
  '# 缩放点积注意力',
  '',
  '注意力的分数除以 [[基础/维度|维度]] 的平方根，见 [[分词]]。',
  '',
  '## 为什么要缩放',
  '',
  '点积随维度变大——“软最大”会饱和。',
  '',
]

let gbk: Map<string, number[]> | undefined
/** Node encodes only UTF-8, so GBK bytes come from its decoder's own two-byte table, read backwards. */
function gbkOf(text: string): Uint8Array {
  if (gbk === undefined) {
    gbk = new Map()
    const decoder = new TextDecoder('gbk', { fatal: true })
    for (let lead = 0x81; lead <= 0xfe; lead += 1) {
      for (let trail = 0x40; trail <= 0xfe; trail += 1) {
        if (trail === 0x7f) continue
        try {
          const character = decoder.decode(new Uint8Array([lead, trail]))
          if (!gbk.has(character)) gbk.set(character, [lead, trail])
        } catch {
          // Not a character in the table.
        }
      }
    }
  }
  const out: number[] = []
  for (const character of text) {
    const code = character.codePointAt(0) as number
    if (code < 0x80) out.push(code)
    else {
      const pair = gbk.get(character)
      if (pair === undefined) throw new Error(`not in GBK: ${character}`)
      out.push(...pair)
    }
  }
  return new Uint8Array(out)
}

function utf16(text: string, order: 'le' | 'be'): Uint8Array {
  const out = new Uint8Array(2 + text.length * 2)
  const view = new DataView(out.buffer)
  view.setUint16(0, 0xfeff, order === 'le')
  for (let at = 0; at < text.length; at += 1) {
    view.setUint16(2 + at * 2, text.charCodeAt(at), order === 'le')
  }
  return out
}

async function refusalOf(parsing: Promise<unknown>): Promise<string> {
  const error = await parsing.then(
    () => undefined,
    (thrown: unknown) => thrown,
  )
  expect(error).toBeInstanceOf(MaterialRefusal)
  return (error as MaterialRefusal).code
}

describe('text files in the encodings of Chinese Windows', () => {
  it('reads a UTF-8 note as it always did, and names no encoding', async () => {
    const bytes = Buffer.from(note.join('\n'))
    const parsed = await parseMaterial('注意力.md', bytes)
    expect(parsed.encoding).toBeUndefined()
    expect('encoding' in parsed).toBe(false)
    expect(Buffer.from(parsed.text)).toEqual(
      Buffer.from(
        '# 缩放点积注意力\n\n注意力的分数除以 维度 的平方根，见 分词。\n\n## 为什么要缩放\n\n点积随维度变大——“软最大”会饱和。\n',
      ),
    )
    const plain = await parseMaterial('a.txt', Buffer.from('第一行\n第二行'))
    expect(plain).toEqual({ kind: 'text', text: '第一行\n第二行' })
  })

  it('reads UTF-16 with a byte order mark, little- and big-endian, as the UTF-8 note', async () => {
    const utf8 = await parseMaterial('注意力.md', Buffer.from(note.join('\n')))
    for (const [order, encoding] of [
      ['le', 'UTF-16LE'],
      ['be', 'UTF-16BE'],
    ] as const) {
      const parsed = await parseMaterial('注意力.md', utf16(note.join('\r\n'), order))
      expect(parsed).toEqual({ ...utf8, encoding })
      expect(parsed.text.startsWith('\uFEFF')).toBe(false)
    }
    const text = await parseMaterial('a.txt', utf16('Get-Process 输出\r\n', 'le'))
    expect(text).toEqual({ kind: 'text', text: 'Get-Process 输出\n', encoding: 'UTF-16LE' })
  })

  it('reads a GBK Markdown note with its headings and wikilinks, CRLF or not', async () => {
    const utf8 = await parseMaterial('注意力.md', Buffer.from(note.join('\n')))
    for (const separator of ['\n', '\r\n']) {
      const parsed = await parseMaterial('注意力.md', gbkOf(note.join(separator)))
      expect(parsed).toEqual({ ...utf8, encoding: 'GB18030' })
      expect(parsed.title).toBe('缩放点积注意力')
      expect(parsed.text).not.toContain('\r')
      expect(parsed.links?.map((link) => parsed.text.slice(link.start, link.end))).toEqual([
        '维度',
        '分词',
      ])
      expect(parsed.links?.map((link) => link.note)).toEqual(['基础/维度', '分词'])
    }
  })

  it('still refuses binaries, and bytes that read as nothing', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d])
    expect(await refusalOf(parseMaterial('a.md', png))).toBe('not_text')
    // A NUL with GBK around it is still a binary, not a note.
    expect(
      await refusalOf(parseMaterial('a.txt', new Uint8Array([0xc4, 0xe3, 0, 0xba, 0xc3]))),
    ).toBe('not_text')
    // A lone lead byte: not UTF-8 and not GB18030.
    expect(await refusalOf(parseMaterial('a.txt', new Uint8Array([0x41, 0xff, 0x42])))).toBe(
      'not_utf8',
    )
    // Reads cleanly as GB18030, but as four-byte characters no note is made of.
    const noise = new Uint8Array(
      Array.from({ length: 40 }, (_, index) => [0x81, 0x30 + (index % 10), 0x81, 0x30]).flat(),
    )
    expect(new TextDecoder('gb18030', { fatal: true }).decode(noise)).toHaveLength(40)
    expect(await refusalOf(parseMaterial('a.txt', noise))).toBe('not_utf8')
    // A UTF-16 mark with half a character after it.
    expect(await refusalOf(parseMaterial('a.txt', new Uint8Array([0xff, 0xfe, 0x41])))).toBe(
      'not_utf8',
    )
  })

  it('reads a UTF-8 note with a damaged or cut-off character as UTF-8, and says how many places were replaced', async () => {
    const sentence = Buffer.from('注意力的分数除以维度的平方根。')
    // One byte lost from the last character: these bytes also read cleanly as GB18030, as nonsense.
    const lost = new Uint8Array([...sentence.subarray(0, 43), ...sentence.subarray(44)])
    expect(new TextDecoder('gb18030', { fatal: true }).decode(lost)).toContain('鍒嗘暟')
    expect(await parseMaterial('a.txt', lost)).toEqual({
      kind: 'text',
      text: '注意力的分数除以维度的平方根\uFFFD',
      replaced: 1,
    })
    // Cut off in the middle of its last character, as a copy that stopped short leaves it.
    const cut = new Uint8Array(Buffer.from('点积随维度变大').subarray(0, 20))
    expect(await parseMaterial('a.txt', cut)).toEqual({
      kind: 'text',
      text: '点积随维度变\uFFFD',
      replaced: 1,
    })
    // One byte overwritten in a longer note.
    const longer = Buffer.from(note.join('\n'))
    longer[3] = 0xff
    const damaged = await parseMaterial('注意力.md', longer)
    expect(damaged.replaced).toBe(1)
    expect(damaged.encoding).toBeUndefined()
    expect(damaged.text).toContain('注意力的分数除以 维度 的平方根')
    expect(convertedLine(undefined, 3)).toBe('有 3 处无法识别的字节已替换')
  })

  it('refuses bytes that read as GB18030 but not as everyday Chinese, such as Shift-JIS', async () => {
    const shiftJis = [
      [0x93, 0xfa, 0x96, 0x7b, 0x8c, 0xea, 0x82, 0xcc, 0x83, 0x65, 0x83, 0x58, 0x83, 0x67], // 日本語のテスト
      [0x82, 0xb1, 0x82, 0xf1, 0x82, 0xc9, 0x82, 0xbf, 0x82, 0xcd], // こんにちは
      [0x82, 0xa0, 0x82, 0xe8, 0x82, 0xaa, 0x82, 0xc6, 0x82, 0xa4], // ありがとう
    ]
    for (const bytes of shiftJis) {
      const sample = new Uint8Array([...Buffer.from('# note\n'), ...bytes, 0x0a])
      expect(new TextDecoder('gb18030', { fatal: true }).decode(sample)).toBeTruthy()
      expect(await refusalOf(parseMaterial('a.md', sample))).toBe('not_utf8')
    }
  })

  it('says plainly how a converted file was read', () => {
    expect(convertedLine('GB18030')).toBe('已按 GBK 读取')
    expect(convertedLine('UTF-16LE')).toBe('已按 UTF-16 读取')
    expect(convertedLine('UTF-16BE')).toBe('已按 UTF-16 读取')
  })
})

describe('a converted note through the API', () => {
  let directory: string | undefined
  let service: EpistemeService | undefined

  afterEach(async () => {
    await service?.close()
    if (directory !== undefined)
      await rm(directory, { recursive: true, force: true, maxRetries: 5 })
  })

  it('names the encoding only for a file that was converted, and keeps the text as UTF-8', async () => {
    directory = await mkdtemp(join(tmpdir(), 'mindlink-encodings-'))
    service = await startService({
      graph: join(directory, 'graph.db'),
      port: 0,
      profile: workbenchProfile({ model: new SimulatedModel() }),
    })
    const scene = '/scene/workbench'
    const call = <T>(path: string, body?: unknown) =>
      rest<T>(service!.apiUrl, path, body, service!.humanToken)
    const space = (await call<{ space: { id: string } }>(`${scene}/spaces`, { name: '旧笔记' }))
      .body.space
    const upload = (fileName: string, bytes: Uint8Array) =>
      call<{ id: string; duplicate: boolean; encoding?: string }>(`${scene}/materials`, {
        space: space.id,
        fileName,
        contentBase64: Buffer.from(bytes).toString('base64'),
      })

    const old = await upload('旧/注意力.md', gbkOf(note.join('\r\n')))
    expect(old.status).toBe(200)
    expect(old.body.encoding).toBe('GB18030')
    const fresh = await upload('新/分词.md', Buffer.from('# 分词\n\n切成词元。'))
    expect(fresh.status).toBe(200)
    expect('encoding' in fresh.body).toBe(false)

    const read = await call<{ material: { text: string } }>(`${scene}/material?id=${old.body.id}`)
    expect(read.body.material.text).toContain('注意力的分数除以 维度 的平方根')
    // The same words in UTF-16 are already here.
    const again = await upload('旧/注意力-副本.md', utf16(note.join('\r\n'), 'le'))
    expect(again.body).toMatchObject({ duplicate: true, encoding: 'UTF-16LE' })
  })
})
