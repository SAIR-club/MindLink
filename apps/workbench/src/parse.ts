import { canonicalText } from '@episteme/distillation'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { extractText, getDocumentProxy, getMeta } from 'unpdf'
import type { PageSpan } from './chunk.js'
import { cleanPdfPages } from './pdf-clean.js'

/** A material the workbench will not take, with why, as a value the person can act on. */
export class MaterialRefusal extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'MaterialRefusal'
  }
}

export type MaterialKind = 'text' | 'markdown' | 'pdf'

export interface ParsedMaterial {
  readonly kind: MaterialKind
  /** Canonical; every chunk and citation offset points into it. */
  readonly text: string
  readonly pages?: readonly PageSpan[]
  /** The wikilinks of a Markdown note, where their shown words stand in the text. */
  readonly links?: readonly NoteLink[]
  /**
   * The name the file gives itself, when it gives one a person would read: a PDF's title, else its title page's first
   * line; a note's front matter `title`, else its first top heading. {@link materialTitle} falls back to the file name.
   */
  readonly title?: string
  /** Set only when a text file was not UTF-8 and was converted from this; the text is UTF-8 like any other. */
  readonly encoding?: TextEncoding
  /** Set only when a UTF-8 file had a few bytes that read as nothing: how many places now hold `\uFFFD`. */
  readonly replaced?: number
}

/**
 * A wikilink kept beside the text: `text.slice(start, end)` is the words it shows, `note` the note it names as written
 * (`分词`, `基础/分词`, or empty for a heading of the same note), `heading` the heading after `#`, if any. The text keeps
 * only the shown words, so offsets, search and excerpts read the note as before; the target rides alongside.
 */
export interface NoteLink {
  readonly start: number
  readonly end: number
  readonly note: string
  readonly heading?: string
}

/** The largest file taken, before decoding. */
export const MAX_MATERIAL_BYTES = 20 * 1024 * 1024
/** Below this much text per page, a PDF is a scan: extraction found page furniture at most. */
const MIN_CHARACTERS_PER_PAGE = 16

const KINDS: Readonly<Record<string, MaterialKind>> = {
  txt: 'text',
  text: 'text',
  md: 'markdown',
  markdown: 'markdown',
  pdf: 'pdf',
}

/** How a text file was read, when it was not UTF-8: Notepad's "Unicode" and PowerShell 5 save UTF-16, older notes GBK. */
export type TextEncoding = 'UTF-16LE' | 'UTF-16BE' | 'GB18030'

/** Of a GB18030 reading's visible characters, at least this share must be Chinese, ASCII or common punctuation. */
const MIN_PLAIN_SHARE = 0.95

/**
 * Characters a Chinese note is made of: ASCII, Latin-1's signs (`·`, `×`, `°`), Greek and Cyrillic letters, general
 * punctuation (`“”`, `—`, `…`), numbers, arrows, maths, box drawing and shapes, CJK punctuation, kana, bopomofo, the
 * unified ideographs with extension A, and full-width forms. GB18030 maps almost any byte run to some character, so
 * bytes that read as mostly something else were never a GBK note.
 */
const PLAIN =
  /[\t\n\r\x20-\x7e\u00a0-\u00ff\u0391-\u03c9\u0401-\u0451\u2010-\u203b\u2100-\u22ff\u2460-\u26ff\u3000-\u312f\u3400-\u4dbf\u4e00-\u9fff\ufe30-\ufe4f\uff00-\uffef]/u

function readsAsChineseText(text: string): boolean {
  let visible = 0
  let plain = 0
  for (const character of text) {
    if (/\s/u.test(character)) continue
    visible += 1
    if (PLAIN.test(character)) plain += 1
  }
  return visible > 0 && plain / visible >= MIN_PLAIN_SHARE
}

function strictly(encoding: string, bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes)
  } catch {
    return undefined
  }
}

/** Of a GB18030 reading's Chinese characters, at least this share must be among the 3,755 everyday ones. */
const MIN_COMMON_SHARE = 0.6

let common: Set<number> | undefined
/**
 * GB2312's level-1 characters (rows 16 to 55, lead bytes B0 to D7), read once from the decoder's own table: everyday
 * Chinese is almost all of them, while UTF-8 or Shift-JIS bytes read as GBK land in level 2 and GBK's extensions.
 */
function commonCharacters(): Set<number> {
  if (common === undefined) {
    const bytes: number[] = []
    for (let lead = 0xb0; lead <= 0xd7; lead += 1) {
      for (let trail = 0xa1; trail <= (lead === 0xd7 ? 0xf9 : 0xfe); trail += 1)
        bytes.push(lead, trail)
    }
    common = new Set(
      Array.from(new TextDecoder('gb18030').decode(new Uint8Array(bytes)), (character) =>
        character.codePointAt(0),
      ).filter((point): point is number => point !== undefined),
    )
  }
  return common
}

const HAN = /\p{Script=Han}/u

/** A GBK note is written in everyday Chinese: it has Chinese characters, and most of them are common ones. */
function readsAsCommonChinese(text: string): boolean {
  let han = 0
  let everyday = 0
  const table = commonCharacters()
  for (const character of text) {
    if (!HAN.test(character)) continue
    han += 1
    if (table.has(character.codePointAt(0) ?? 0)) everyday += 1
  }
  return han > 0 && everyday / han >= MIN_COMMON_SHARE
}

/** A UTF-8 file with a few damaged spots, at most this share of its bytes (and at least one), is still read as UTF-8. */
const MAX_BAD_SHARE = 0.01
/** One damaged byte spoils at most the character it is in and the one it runs into; a longer run is no damage. */
const MAX_SPOT_BYTES = 6

/**
 * Where bytes are not clean UTF-8: `spots` counts runs of ill-formed sequences (each replaced as the decoder does, one
 * maximal part at a time), `widest` is the longest run in bytes, `damaged` all of them, and `cut` is set when the last character alone is cut
 * short by the end of the file.
 */
function utf8Faults(bytes: Uint8Array): {
  spots: number
  widest: number
  damaged: number
  cut: boolean
} {
  let spots = 0
  let widest = 0
  let damaged = 0
  let spotStart = -1
  let spotEnd = -1
  const close = () => {
    if (spotStart >= 0) widest = Math.max(widest, spotEnd - spotStart)
  }
  let at = 0
  while (at < bytes.length) {
    const lead = bytes[at] ?? 0
    if (lead < 0x80) {
      at += 1
      continue
    }
    let need = 0
    let low = 0x80
    let high = 0xbf
    if (lead >= 0xc2 && lead <= 0xdf) need = 1
    else if (lead >= 0xe0 && lead <= 0xef) {
      need = 2
      if (lead === 0xe0) low = 0xa0
      if (lead === 0xed) high = 0x9f
    } else if (lead >= 0xf0 && lead <= 0xf4) {
      need = 3
      if (lead === 0xf0) low = 0x90
      if (lead === 0xf4) high = 0x8f
    }
    let length = 1
    let whole = need > 0
    for (let next = 1; whole && next <= need; next += 1) {
      const byte = bytes[at + next]
      if (byte === undefined) {
        close()
        return { spots, widest, damaged, cut: true }
      }
      if (byte < low || byte > high) whole = false
      else length += 1
      low = 0x80
      high = 0xbf
    }
    if (!whole) {
      if (spotEnd !== at) {
        close()
        spots += 1
        spotStart = at
      }
      spotEnd = at + length
      damaged += length
    }
    at += length
  }
  close()
  return { spots, widest, damaged, cut: false }
}

/**
 * Reads a text file's bytes: UTF-16 by its byte order mark, else UTF-8 (a mark dropped), else GB18030 when the bytes
 * read cleanly as it and come out as everyday Chinese text, else UTF-8 with its few stray bad bytes replaced. No other
 * encoding is guessed. `encoding` is set only when the file was not UTF-8, so the person can be told it was converted,
 * and `replaced` only when bytes were replaced, so they can be told that too.
 */
function decode(bytes: Uint8Array): { text: string; encoding?: TextEncoding; replaced?: number } {
  let text: string | undefined
  let encoding: TextEncoding | undefined
  let replaced: number | undefined
  if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'UTF-16LE'
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'UTF-16BE'
  if (encoding !== undefined) {
    text = strictly(encoding.toLowerCase(), bytes)
  } else {
    text = strictly('utf-8', bytes)
    if (text === undefined) {
      const gb = strictly('gb18030', bytes)
      if (gb !== undefined && readsAsChineseText(gb) && readsAsCommonChinese(gb)) {
        text = gb
        encoding = 'GB18030'
      }
    }
    if (text === undefined && !bytes.includes(0)) {
      // A UTF-8 note with a byte or two damaged, or its last character cut off, is still that note.
      const { spots, widest, damaged, cut } = utf8Faults(bytes)
      if (
        widest <= MAX_SPOT_BYTES &&
        damaged * 4 <= bytes.length &&
        spots <= Math.max(1, Math.floor(bytes.length * MAX_BAD_SHARE))
      ) {
        text = new TextDecoder('utf-8').decode(bytes)
        replaced = spots + (cut ? 1 : 0)
      }
    }
  }
  // Outside UTF-16 a NUL byte is never text, so such a file is refused as binary rather than as an encoding.
  if (text === undefined && (encoding !== undefined || !bytes.includes(0))) {
    throw new MaterialRefusal(
      'not_utf8',
      '读不出这个文件的文字编码。支持 UTF-8、UTF-16（带 BOM）和 GBK；请另存为 UTF-8 再上传。',
    )
  }
  if (text === undefined || text.includes('\0')) {
    throw new MaterialRefusal('not_text', '这个文件看起来是二进制文件，不是文本。')
  }
  return {
    text: canonicalText(text),
    ...(encoding === undefined ? {} : { encoding }),
    ...(replaced === undefined ? {} : { replaced }),
  }
}

interface PdfData {
  readonly cMapUrl: string
  readonly standardFontDataUrl: string
}
let pdfData: PdfData | undefined

/**
 * Where the extractor finds Adobe's character maps and the standard fonts, as directories on disk.
 *
 * Chinese, Japanese and Korean text in a font encoded with a predefined CMap (`UniGB-UCS2-H`, `GBK-EUC-H`, …) can
 * be read only with that CMap's data; without it the text comes back empty. The data ships in `pdfjs-dist`, resolved
 * from this module so it is found wherever the workbench runs from, and read from disk, never fetched.
 */
function pdfDataDirectories(): PdfData {
  if (pdfData === undefined) {
    const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
    pdfData = {
      cMapUrl: `${join(root, 'cmaps')}/`,
      standardFontDataUrl: `${join(root, 'standard_fonts')}/`,
    }
  }
  return pdfData
}

async function readPdf(bytes: Uint8Array): Promise<ParsedMaterial> {
  if (new TextDecoder('latin1').decode(bytes.subarray(0, 5)) !== '%PDF-') {
    throw new MaterialRefusal('pdf_unreadable', '这个文件不是有效的 PDF。')
  }
  let pageTexts: readonly string[]
  let named: string | undefined
  try {
    const document = await getDocumentProxy(new Uint8Array(bytes), {
      ...pdfDataDirectories(),
      cMapPacked: true,
      useSystemFonts: false,
    })
    const { text } = await extractText(document, { mergePages: false })
    pageTexts = text
    named = await getMeta(document).then(
      ({ info }) => (typeof info.Title === 'string' ? info.Title : undefined),
      () => undefined,
    )
  } catch (error) {
    if ((error as Error).name === 'PasswordException') {
      throw new MaterialRefusal('pdf_encrypted', '这个 PDF 有密码保护。请解除密码后再上传。')
    }
    throw new MaterialRefusal('pdf_unreadable', '无法读取这个 PDF，文件可能已损坏。')
  }
  const pages: PageSpan[] = []
  let text = ''
  // Page furniture is gone before the scan test, so a scan that carries only a repeated header is still one.
  for (const [index, canonical] of cleanPdfPages(pageTexts.map(canonicalText)).entries()) {
    if (canonical === '') continue
    const start = text.length
    text += canonical
    pages.push({ page: index + 1, start, end: text.length })
    text += '\n\n'
  }
  if (text.replace(/\s/g, '').length < MIN_CHARACTERS_PER_PAGE * Math.max(pageTexts.length, 1)) {
    if (usesPredefinedCjkCMap(bytes)) {
      throw new MaterialRefusal(
        'pdf_cjk_encoding',
        '这个 PDF 的中日韩文字用了未嵌入的字体编码，目前还读不出来；它不是扫描件。可以在 PDF 阅读器里复制文字，存成 .txt 再上传。',
      )
    }
    throw new MaterialRefusal(
      'pdf_no_text',
      '这个 PDF 里几乎没有可提取的文字，可能是扫描件。目前只支持文本 PDF，请先做 OCR。',
    )
  }
  const title = shownTitle(named) ?? titlePageLine(text, pages)
  return { kind: 'pdf', text: text.trimEnd(), pages, ...(title === undefined ? {} : { title }) }
}

/** The longest title kept; a longer line is a sentence, not a name. */
const MAX_TITLE = 80

/**
 * A title written into a file that names nothing: what an editor fills in when nobody named the file
 * (`untitled`, `PowerPoint Presentation`, `Slide 1`, `Microsoft Word - notes.docx`), or a file name of its own.
 */
const PLACEHOLDER_TITLE =
  /^(?:untitled(?:[ -]?\d+)?|无标题|未命名|title|slide ?\d*|presentation\d*|(?:microsoft )?powerpoint presentation|document\d*|microsoft (?:word|powerpoint|excel) - .*|.*\.(?:pptx?|docx?|key|tex|dvi|ps|indd|pdf|md|txt|odp|odt))$/iu

/**
 * Marks that change which way the text around them runs, or take no room at all: a title that holds one can show its
 * words in another order than they are kept (`lecture\u202Efdp.exe` reads `lectureexe.pdf`), in the page and in a file
 * an export names by it.
 */
const INVISIBLE = /[\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/gu

/**
 * A title's words as they are shown: control characters and the replacement mark (what a title read from a damaged
 * file is left with) as spaces, marks that reorder or hide text gone, and its spaces made one.
 */
export function cleanTitle(raw: string): string {
  return [...raw.replace(INVISIBLE, '')]
    .map((char) => {
      const code = char.codePointAt(0) ?? 0
      return code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0xfffd ? ' ' : char
    })
    .join('')
    .replace(/\s+/gu, ' ')
    .trim()
}

/** A title as a person reads it, or nothing when it names nothing a person would read. */
function shownTitle(raw: string | undefined): string | undefined {
  const title = cleanTitle(raw ?? '')
  if (title === '' || title.length > MAX_TITLE || !/\p{L}/u.test(title)) return undefined
  return PLACEHOLDER_TITLE.test(title) ? undefined : title
}

/** At most this many lines on a first page for it to be a title page rather than the first page of the text. */
const TITLE_PAGE_LINES = 6

/**
 * The first line of a title page: a first page of a few short lines (`第 1 讲 语言模型` over the lecturer's name). A
 * first page that is already the text, or a first line that is a sentence, names nothing.
 */
function titlePageLine(text: string, pages: readonly PageSpan[]): string | undefined {
  const first = pages[0]
  if (first === undefined || first.page > 2) return undefined
  const lines = text
    .slice(first.start, first.end)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
  if (lines.length > TITLE_PAGE_LINES) return undefined
  const line = lines[0] ?? ''
  if (/[。！？；.!?;：:，,]$/u.test(line) || /^[•·\-*\d\s.]+$/u.test(line)) return undefined
  return shownTitle(line)
}

/**
 * A note's own name: its front matter `title`, else its top heading (`# 分词`, or a line underlined `===`) when it
 * has only one. A note with several top headings uses them for its sections, and none of them names the note.
 */
function noteTitle(markdown: string, text: string): string | undefined {
  const frontMatter =
    /^---[ \t]*\n([\s\S]*?\n)?(?:---|\.\.\.)[ \t]*(?:\n|$)/u.exec(markdown)?.[1] ?? ''
  const fromFrontMatter = /^title[ \t]*:[ \t]*(.+)$/imu
    .exec(frontMatter)?.[1]
    ?.trim()
    .replace(/^(['"])(.*)\1$/u, '$2')
  const named = shownTitle(fromFrontMatter)
  if (named !== undefined) return named
  let fence: string | undefined
  const headings: string[] = []
  const lines = text.split('\n')
  for (const [index, line] of lines.entries()) {
    const marker = FENCE.exec(line)?.[1]
    if (fence !== undefined) {
      if (marker !== undefined && marker[0] === fence[0] && marker.length >= fence.length)
        fence = undefined
      continue
    }
    if (marker !== undefined) {
      fence = marker
      continue
    }
    const heading =
      /^ {0,3}#[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/u.exec(line)?.[1] ??
      (line.trim() !== '' && /^ {0,3}=+[ \t]*$/u.test(lines[index + 1] ?? '') ? line : undefined)
    if (heading !== undefined) headings.push(heading)
  }
  return headings.length === 1 ? shownTitle(headings[0]?.replace(/[*_`]/gu, '')) : undefined
}

/**
 * The title a material keeps: the one the file gives itself ({@link ParsedMaterial.title}), else its file name without
 * the folder it was picked from or its extension (`第3章/注意力.md` is `注意力`).
 */
export function materialTitle(fileName: string, parsed: ParsedMaterial): string {
  if (parsed.title !== undefined) return parsed.title
  const base = fileName.split(/[\\/]/u).pop() ?? fileName
  const stem = cleanTitle(base.replace(/\.[A-Za-z0-9]{1,8}$/u, ''))
  return stem === '' ? cleanTitle(fileName) || fileName : stem
}

/**
 * Whether a font in the file is encoded with one of Adobe's predefined CJK CMaps (`UniGB-UCS2-H`, `GBK-EUC-H`, …).
 *
 * The extractor reads such text with the CMap data it is given, so this is asked only when a file still came out
 * nearly empty: a CMap the data lacks, or codes the CMap does not map. That file is not a scan and is told so. Read
 * from the raw bytes, so a font dictionary inside a compressed object stream is missed and that file keeps the
 * general refusal.
 */
function usesPredefinedCjkCMap(bytes: Uint8Array): boolean {
  const raw = new TextDecoder('latin1').decode(bytes)
  return /\/Encoding\s*\/(?:Uni(?:GB|CNS|JIS|KS)|GBK|GBpc|GBT|GB-EUC|B5|ETen|HKscs|CNS\d|90ms|90pv|83pv|KSC)[\w-]*-[HV]\b/.test(
    raw,
  )
}

/** Reads an uploaded file into text with its page spans, or refuses it with a reason. */
export async function parseMaterial(fileName: string, bytes: Uint8Array): Promise<ParsedMaterial> {
  const extension = fileName.includes('.') ? (fileName.split('.').pop() ?? '').toLowerCase() : ''
  const kind = KINDS[extension]
  if (kind === undefined) {
    throw new MaterialRefusal('unsupported_type', '目前只支持 .txt、.md 和文本 PDF。')
  }
  if (bytes.length > MAX_MATERIAL_BYTES) {
    throw new MaterialRefusal('too_large', '文件超过 20 MB。请拆分后再上传。')
  }
  if (kind === 'pdf') return readPdf(bytes)
  const { text: decoded, encoding, replaced } = decode(bytes)
  const read = {
    ...(encoding === undefined ? {} : { encoding }),
    ...(replaced === undefined ? {} : { replaced }),
  }
  if (kind === 'text') {
    if (decoded.trim() === '') throw new MaterialRefusal('empty', '这个文件没有内容。')
    return { kind, text: decoded, ...read }
  }
  const { text, links } = readObsidianNote(decoded)
  if (text.trim() === '') throw new MaterialRefusal('empty', '这个文件没有内容。')
  const title = noteTitle(decoded, text)
  return {
    kind,
    text,
    ...(links.length > 0 ? { links } : {}),
    ...(title === undefined ? {} : { title }),
    ...read,
  }
}

/** Files an embed shows as a picture, a player or a viewer: in text they are nothing to read. */
const EMBEDDED_FILE =
  /\.(?:png|jpe?g|gif|svg|webp|bmp|avif|tiff?|pdf|mp3|wav|m4a|ogg|flac|webm|mp4|mov|mkv|canvas|excalidraw)$/iu
const FENCE = /^ {0,3}(`{3,}|~{3,})/u
/** A code span, an Obsidian comment, or a wikilink or embed, in that order, so code is matched and kept first. */
const INLINE = /(`+)[^`]*?\1|%%[\s\S]*?%%|(!?)\[\[([^[\]\n]+?)\]\]/gu

/** What Obsidian shows for `[[target]]`, `[[target|alias]]`, `[[note#heading]]` and `[[note#^block]]`. */
function shownLink(inner: string): string {
  const bar = inner.indexOf('|')
  if (bar >= 0) return inner.slice(bar + 1).trim()
  const [note = '', ...rest] = inner.replace(/#\^[^#]*$/u, '').split('#')
  return [note, ...rest]
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .join(' > ')
}

/** A block id (`^b1`, `^def-2`) at a line's end, or alone on its line under a list or a table: Obsidian hides it. */
const BLOCK_ID = /(?:^|[ \t]+)\^(?![0-9]+[ \t]*$)[A-Za-z0-9-]+[ \t]*$/gmu

/** Private-use marks around a link's shown words while the note is cleaned; they leave the text at the end. */
const OPEN = '\uE000'
const CLOSE = '\uE001'

/** The note and heading a wikilink names: `note#h1#h2` names `h2`; a block (`#^b1`) names no heading. */
function linkTarget(inner: string): Omit<NoteLink, 'start' | 'end'> | undefined {
  const [note = '', ...rest] = (inner.split('|')[0] ?? '').split('#')
  const heading = rest
    .map((part) => part.trim())
    .filter((part) => part !== '' && !part.startsWith('^'))
    .at(-1)
  const name = note.trim()
  if (name === '' && heading === undefined) return undefined
  return { note: name, ...(heading === undefined ? {} : { heading }) }
}

function cleanProse(prose: string, targets: Omit<NoteLink, 'start' | 'end'>[] | undefined): string {
  return prose
    .replace(INLINE, (whole, code: string | undefined, bang: string, inner: string | undefined) => {
      if (code !== undefined) return whole
      if (inner === undefined) return ''
      const target = inner.split('|')[0]?.split('#')[0]?.trim() ?? ''
      if (bang === '!' && EMBEDDED_FILE.test(target)) return ''
      const shown = shownLink(inner)
      const linked = targets === undefined || shown === '' ? undefined : linkTarget(inner)
      if (linked === undefined) return shown
      targets?.push(linked)
      return `${OPEN}${shown}${CLOSE}`
    })
    .replace(BLOCK_ID, '')
    .replace(/^[ \t]+$/gmu, '')
    .replace(/\n{3,}/gu, '\n\n')
}

/** A front matter list: `key: a`, `key: a, b`, `key: [a, b]`, or `- a` lines under `key:`. Quotes come off. */
function frontMatterList(lines: readonly string[], keys: readonly string[]): string[] {
  const values: string[] = []
  for (const [index, line] of lines.entries()) {
    const entry = /^([A-Za-z]+)[ \t]*:[ \t]*(.*)$/u.exec(line)
    if (entry === null || !keys.includes(entry[1]?.toLowerCase() ?? '')) continue
    const inline = (entry[2] ?? '').trim()
    const items =
      inline === ''
        ? lines
            .slice(index + 1)
            .map((next) => /^[ \t]*-[ \t]+(.*)$/u.exec(next)?.[1])
            .filter((_, at, all) => all.slice(0, at + 1).every((item) => item !== undefined))
        : inline.replace(/^\[|\]$/gu, '').split(/,/u)
    for (const item of items) {
      const value = (item ?? '')
        .trim()
        .replace(/^(['"])(.*)\1$/u, '$2')
        .trim()
      if (value !== '' && !values.includes(value)) values.push(value)
    }
  }
  return values
}

/**
 * The aliases and tags of a note's front matter as one line the note reads and is searched by
 * (`别名：tokenization；标签：#nlp #基础`), or nothing when it names neither.
 */
function propertiesLine(frontMatter: string): string | undefined {
  const lines = frontMatter.split('\n')
  const aliases = frontMatterList(lines, ['aliases', 'alias'])
  const tags = frontMatterList(lines, ['tags', 'tag']).flatMap((tag) =>
    tag.split(/[ \t]+/u).filter((part) => part.replace(/^#/u, '') !== ''),
  )
  const parts = [
    ...(aliases.length > 0 ? [`别名：${aliases.join('、')}`] : []),
    ...(tags.length > 0
      ? [`标签：${tags.map((tag) => `#${tag.replace(/^#/u, '')}`).join(' ')}`]
      : []),
  ]
  return parts.length > 0 ? parts.join('；') : undefined
}

/**
 * The text of an Obsidian note as the note reads: YAML front matter as a line of its aliases and tags (or nothing), a
 * wikilink as the words it shows, an embedded picture or PDF as nothing, comments (`%%…%%`) and block ids (`^b1`)
 * gone. Fenced code and code spans stay exactly as written; tags, callouts and highlights stay for the page to show.
 *
 * Material keeps this text, so every chunk and every quoted citation points at what the person reads in it.
 */
export function cleanObsidianMarkdown(markdown: string): string {
  return readObsidianNote(markdown).text
}

/**
 * {@link cleanObsidianMarkdown}'s text, with each wikilink's target kept beside it as a span of the shown words. A
 * note that already holds the private-use marks the cleaning borrows keeps its text and no links.
 */
export function readObsidianNote(markdown: string): { text: string; links: readonly NoteLink[] } {
  const targets: Omit<NoteLink, 'start' | 'end'>[] | undefined =
    markdown.includes(OPEN) || markdown.includes(CLOSE) ? undefined : []
  let body = markdown
  const frontMatter = /^---[ \t]*\n(?:[\s\S]*?\n)?(?:---|\.\.\.)[ \t]*(?:\n|$)/u.exec(body)
  if (frontMatter !== null) {
    body = body.slice(frontMatter[0].length).replace(/^\n+/u, '')
    // Under the note's first heading when it opens with one, so its first passage still cites that heading.
    const properties = propertiesLine(frontMatter[0])
    if (properties !== undefined) {
      const heading = /^#{1,6}[ \t][^\n]*(?:\n+|$)/u.exec(body)?.[0] ?? ''
      body = `${heading.trimEnd()}${heading === '' ? '' : '\n\n'}${properties}\n\n${body.slice(heading.length)}`
    }
  }
  const segments: { code: boolean; lines: string[] }[] = []
  let fence: string | undefined
  for (const line of body.split('\n')) {
    const marker = FENCE.exec(line)?.[1]
    const code = fence !== undefined || marker !== undefined
    const last = segments.at(-1)
    if (last?.code === code && !(fence === undefined && marker !== undefined)) last.lines.push(line)
    else segments.push({ code, lines: [line] })
    if (fence === undefined) fence = marker
    else if (
      marker !== undefined &&
      marker[0] === fence[0] &&
      marker.length >= fence.length &&
      line.trim() === marker
    ) {
      fence = undefined
    }
  }
  const marked = segments
    .map(({ code, lines }) => (code ? lines.join('\n') : cleanProse(lines.join('\n'), targets)))
    .join('\n')
  if (targets === undefined) return { text: marked, links: [] }
  const links: NoteLink[] = []
  const [lead = '', ...linked] = marked.split(OPEN)
  let text = lead
  for (const [index, piece] of linked.entries()) {
    const close = piece.indexOf(CLOSE)
    const start = text.length
    text += piece.slice(0, close)
    const target = targets[index]
    if (target !== undefined) links.push({ start, end: text.length, ...target })
    text += piece.slice(close + 1)
  }
  return { text, links }
}
