import { canonicalText } from '@episteme/distillation'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { extractText, getDocumentProxy } from 'unpdf'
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

function decode(bytes: Uint8Array): string {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new MaterialRefusal('not_utf8', '这个文件不是 UTF-8 编码的文本。请先转换编码再上传。')
  }
  if (text.includes('\0')) {
    throw new MaterialRefusal('not_text', '这个文件看起来是二进制文件，不是文本。')
  }
  return canonicalText(text)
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
  try {
    const document = await getDocumentProxy(new Uint8Array(bytes), {
      ...pdfDataDirectories(),
      cMapPacked: true,
      useSystemFonts: false,
    })
    const { text } = await extractText(document, { mergePages: false })
    pageTexts = text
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
  return { kind: 'pdf', text: text.trimEnd(), pages }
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
  const decoded = decode(bytes)
  if (kind === 'text') {
    if (decoded.trim() === '') throw new MaterialRefusal('empty', '这个文件没有内容。')
    return { kind, text: decoded }
  }
  const { text, links } = readObsidianNote(decoded)
  if (text.trim() === '') throw new MaterialRefusal('empty', '这个文件没有内容。')
  return { kind, text, ...(links.length > 0 ? { links } : {}) }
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
