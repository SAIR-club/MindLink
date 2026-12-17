/**
 * How a material reads in the side column. A Markdown note renders as Markdown, cut into pieces at block boundaries
 * so a long note renders near the quote first; the quote is marked from the source offsets the parser keeps on each
 * node, so the marked words are exactly `text.slice(start, end)` wherever that can be told, and the block around
 * them is marked either way. Nothing here touches the page.
 */

/** A range of the material's text: `text.slice(start, end)`. */
export interface Span {
  readonly start: number
  readonly end: number
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/
const BLANK = /^[ \t]*$/

/**
 * The blocks of a Markdown text: runs of lines between blank lines, with a fenced code block or a `$$` formula kept
 * whole across its blank lines, and an indented run (a list item's second paragraph, say) kept with the block above,
 * so each block parses on its own as it would inside the whole note.
 */
export function splitBlocks(text: string): readonly Span[] {
  const blocks: Span[] = []
  let open: Span | undefined
  let fence: string | undefined
  let math = false
  let at = 0
  while (at < text.length) {
    const newline = text.indexOf('\n', at)
    const end = newline === -1 ? text.length : newline + 1
    const line = text.slice(at, newline === -1 ? text.length : newline)
    if (fence === undefined && !math && BLANK.test(line)) {
      if (open !== undefined) blocks.push(open)
      open = undefined
    } else {
      if (open === undefined) {
        const previous = blocks.at(-1)
        open = previous !== undefined && /^[ \t]/.test(line) ? blocks.pop() : undefined
        open ??= { start: at, end }
      }
      open = { start: open.start, end }
      const marker = FENCE.exec(line)?.[1]
      if (fence !== undefined) {
        if (marker !== undefined && marker[0] === fence[0] && marker.length >= fence.length) {
          if (line.trim() === marker) fence = undefined
        }
      } else if (math) {
        if (line.includes('$$')) math = false
      } else if (marker !== undefined) {
        fence = marker
      } else {
        const trimmed = line.trim()
        // `$$` alone, or `$$` opening a formula that does not close on the same line.
        if (
          trimmed.startsWith('$$') &&
          (trimmed.length === 2 || !trimmed.slice(2).includes('$$'))
        ) {
          math = true
        }
      }
    }
    at = end
  }
  if (open !== undefined) blocks.push(open)
  // A block ends at its last line's end; the blank lines after it go with it, so the blocks cover the text.
  return blocks.map((block, index) => ({
    start: index === 0 ? 0 : block.start,
    end: blocks[index + 1]?.start ?? text.length,
  }))
}

/**
 * The text cut into pieces of at least `size` characters at block boundaries, covering it end to end. Each piece is
 * rendered by itself, so a long note can show the pieces near the quote first.
 */
export function readingPieces(text: string, size = 4000): readonly Span[] {
  const pieces: Span[] = []
  let start = 0
  for (const block of splitBlocks(text)) {
    if (block.start - start >= size) {
      pieces.push({ start, end: block.start })
      start = block.start
    }
  }
  if (start < text.length || pieces.length === 0) pieces.push({ start, end: text.length })
  return pieces
}

/** The quote's range inside `piece`, relative to it, or undefined when the piece holds none of its words. */
export function quoteIn(text: string, piece: Span, quote: Span | undefined): Span | undefined {
  if (quote === undefined) return undefined
  const start = Math.max(quote.start, piece.start)
  const end = Math.min(quote.end, piece.end)
  if (end <= start || text.slice(start, end).trim() === '') return undefined
  return { start: start - piece.start, end: end - piece.start }
}

/**
 * A PDF's text cut at its page starts, each part with the page it begins, so a "第 N 页" line can stand before it.
 * Text before the first known page, or a material with one page or none, has no page.
 */
export function pageParts(
  length: number,
  pages:
    | readonly { readonly page: number; readonly start: number; readonly end: number }[]
    | undefined,
): readonly (Span & { readonly page?: number })[] {
  const known = (pages ?? []).filter((page) => page.start < length)
  if (known.length < 2) return [{ start: 0, end: length }]
  const parts: (Span & { page?: number })[] = []
  const lead = known[0]?.start ?? 0
  if (lead > 0) parts.push({ start: 0, end: lead })
  for (const [index, page] of known.entries()) {
    parts.push({
      start: Math.max(0, page.start),
      end: known[index + 1]?.start ?? length,
      page: page.page,
    })
  }
  return parts
}

/** The few parts of a hast node the marking reads and writes, so this file needs no syntax-tree types. */
interface Node {
  type: string
  value?: string
  tagName?: string
  properties?: Record<string, unknown>
  children?: Node[]
  position?: { start: { offset?: number }; end: { offset?: number } }
}

const offsets = (node: Node): Span | undefined => {
  const start = node.position?.start.offset
  const end = node.position?.end.offset
  return start === undefined || end === undefined ? undefined : { start, end }
}

const classes = (node: Node): readonly string[] => {
  const value = node.properties?.['className']
  return Array.isArray(value)
    ? value.map(String)
    : typeof value === 'string'
      ? value.split(' ')
      : []
}

const isMath = (node: Node): boolean =>
  classes(node).some((name) => name === 'language-math' || name.startsWith('math-'))

const overlaps = (a: Span, b: Span): boolean => a.start < b.end && b.start < a.end

const mark = (children: Node[]): Node => ({
  type: 'element',
  tagName: 'mark',
  properties: {},
  children,
})

const textNode = (value: string): Node => ({ type: 'text', value })

/**
 * A rehype plugin that marks `quote` (offsets into `source`, the Markdown the tree was parsed from): each top-level
 * block it touches gets the class `cited`, and the words themselves go inside `<mark>` where a text node's source
 * can be found. A text node whose source differs from its words (an escape, an entity) is marked whole. Formulas are
 * left for KaTeX: an inline one is marked whole, a display one only through its block.
 */
export function markQuote(source: string, quote: Span) {
  return () =>
    (tree: Node): void => {
      const blocks = (tree.children ?? []).filter((node) => node.type === 'element')
      let cited = false
      for (const block of blocks) {
        const span = offsets(block)
        if (span !== undefined && overlaps(span, quote)) {
          cite(block)
          cited = true
        }
      }
      // The quote lies between blocks' recorded ranges (it can, at a blank line): mark the nearest block, so it shows.
      if (!cited) {
        const next =
          blocks.find((block) => (offsets(block)?.end ?? 0) > quote.start) ?? blocks.at(-1)
        if (next !== undefined) cite(next)
      }
      walk(tree, undefined)
    }

  function cite(block: Node): void {
    block.properties = { ...block.properties, className: [...classes(block), 'cited'] }
  }

  function walk(parent: Node, within: Span | undefined): void {
    const children = parent.children
    if (children === undefined) return
    const here = offsets(parent) ?? within
    const next: Node[] = []
    for (const child of children) {
      if (child.type === 'element') {
        if (isMath(child)) {
          const span = offsets(child)
          const inline = child.tagName === 'code' && parent.tagName !== 'pre'
          next.push(inline && span !== undefined && overlaps(span, quote) ? mark([child]) : child)
        } else {
          walk(child, here)
          next.push(child)
        }
      } else if ((child.type === 'text' || child.type === 'raw') && child.value !== undefined) {
        next.push(...markText(child, here))
      } else {
        next.push(child)
      }
    }
    parent.children = next
  }

  function markText(node: Node, within: Span | undefined): Node[] {
    const value = node.value ?? ''
    if (value.trim() === '') return [node]
    const own = offsets(node)
    const range = own ?? within
    if (range === undefined) return [node]
    let base: number | undefined
    if (source.slice(range.start, range.end) === value) base = range.start
    else {
      const found = source.indexOf(value, range.start)
      if (found !== -1 && found + value.length <= range.end) base = found
    }
    if (base === undefined) {
      return own !== undefined && overlaps(own, quote) ? [mark([textNode(value)])] : [node]
    }
    const from = Math.max(quote.start, base) - base
    const to = Math.min(quote.end, base + value.length) - base
    if (to <= from) return [node]
    return [
      ...(from > 0 ? [textNode(value.slice(0, from))] : []),
      mark([textNode(value.slice(from, to))]),
      ...(to < value.length ? [textNode(value.slice(to))] : []),
    ]
  }
}

/**
 * A rehype plugin that writes each element's place in the material onto it, as `data-at` and `data-end`: offsets
 * into the whole text, where `base` is the offset the rendered piece starts at. A selection on the page is read back
 * to the text through these ({@link offsetOf}), so what the person picks is kept as the words they read.
 */
export function sourceOffsets(base: number) {
  return () =>
    (tree: Node): void => {
      const visit = (node: Node): void => {
        const span = node.type === 'element' ? offsets(node) : undefined
        if (span !== undefined) {
          node.properties = {
            ...node.properties,
            dataAt: base + span.start,
            dataEnd: base + span.end,
          }
        }
        for (const child of node.children ?? []) visit(child)
      }
      visit(tree)
    }
}

/** The parts of a page's node that {@link offsetOf} reads; a DOM node has them. */
export interface ReadingNode {
  readonly nodeType: number
  readonly nodeValue: string | null
  readonly childNodes: ArrayLike<ReadingNode>
  readonly parentNode: ReadingNode | null
  readonly getAttribute?: (name: string) => string | null
}

const TEXT_NODE = 3

const placeOf = (node: ReadingNode): Span | undefined => {
  if (typeof node.getAttribute !== 'function') return undefined
  const start = node.getAttribute('data-at')
  const end = node.getAttribute('data-end')
  if (start === null || end === null) return undefined
  return { start: Number(start), end: Number(end) }
}

const lengthOf = (node: ReadingNode): number =>
  node.nodeType === TEXT_NODE ? (node.nodeValue ?? '').length : node.childNodes.length

const holds = (ancestor: ReadingNode, node: ReadingNode): boolean => {
  for (let at: ReadingNode | null = node; at !== null; at = at.parentNode) {
    if (at === ancestor) return true
  }
  return false
}

/**
 * The offset into `source` (the material's whole text) of one end of a selection on the rendered page: `node` and
 * `offset` as a DOM range gives them. The nearest element that knows its place in the text bounds the search, and
 * its text is found in the source in order, so a word that appears twice in a paragraph is told apart. Where the
 * page shows words differently from the source (an escape, an entity, a formula KaTeX drew), the words on the near
 * side of the boundary place it, and failing that the nearest place known does.
 * Undefined outside the material.
 */
export function offsetOf(
  source: string,
  node: ReadingNode,
  offset: number,
  edge: 'start' | 'end',
): number | undefined {
  // A place between an element's children: the start of the child after it, or the end of the child before it.
  let target = node
  let within = offset
  while (target.nodeType !== TEXT_NODE && target.childNodes.length > 0) {
    const children = target.childNodes
    const after = edge === 'start' ? within < children.length : within === 0
    const child = children[after ? Math.min(within, children.length - 1) : Math.max(within - 1, 0)]
    if (child === undefined) break
    target = child
    within = after ? 0 : lengthOf(child)
  }
  let root: ReadingNode | null = target.nodeType === TEXT_NODE ? target.parentNode : target
  while (root !== null && placeOf(root) === undefined) root = root.parentNode
  if (root === null) return undefined
  return locate(source, root, target, within)
}

function locate(source: string, root: ReadingNode, target: ReadingNode, within: number): number {
  const span = placeOf(root) ?? { start: 0, end: source.length }
  if (root === target) return within === 0 ? span.start : span.end
  let cursor = span.start
  const find = (value: string): number | undefined => {
    const at = source.indexOf(value, cursor)
    return at === -1 || at + value.length > span.end ? undefined : at
  }
  const visit = (parent: ReadingNode): number | undefined => {
    for (let index = 0; index < parent.childNodes.length; index += 1) {
      const child = parent.childNodes[index]
      if (child === undefined) continue
      if (child.nodeType === TEXT_NODE) {
        const value = child.nodeValue ?? ''
        const at = value.trim() === '' ? undefined : find(value)
        if (child === target) {
          const place = Math.min(within, value.length)
          if (at !== undefined) return at + place
          // The words read differently somewhere in the node: what comes before the boundary, or after it, may not.
          const before = place === 0 ? undefined : find(value.slice(0, place))
          if (before !== undefined) return before + place
          const after = place === value.length ? undefined : find(value.slice(place))
          return after ?? cursor
        }
        if (at !== undefined) cursor = at + value.length
        continue
      }
      const place = placeOf(child)
      if (holds(child, target))
        return place === undefined ? visit(child) : locate(source, child, target, within)
      if (place !== undefined) cursor = Math.max(cursor, Math.min(place.end, span.end))
      else visit(child)
    }
    return undefined
  }
  return visit(root) ?? cursor
}

/** A place in the Markdown a piece was parsed from, as the parser records it. */
interface Point {
  line: number
  column: number
  offset?: number
}

/** The few parts of an mdast node the Obsidian plugin reads and writes. */
interface MdNode {
  type: string
  value?: string
  children?: MdNode[]
  position?: { start: Point; end: Point }
  data?: { hName?: string; hProperties?: Record<string, unknown> }
}

const CALLOUT = /^\[!([A-Za-z][\w-]*)\]([+-]?)[ \t]*/u
/** What a callout with no title of its own is headed, as Obsidian heads it by its type. */
const CALLOUT_TITLES: Readonly<Record<string, string>> = {
  note: '笔记',
  abstract: '摘要',
  summary: '摘要',
  tldr: '摘要',
  info: '信息',
  todo: '待办',
  tip: '提示',
  hint: '提示',
  important: '重要',
  success: '完成',
  check: '完成',
  done: '完成',
  question: '问题',
  help: '问题',
  faq: '问题',
  warning: '注意',
  caution: '注意',
  attention: '注意',
  failure: '失败',
  fail: '失败',
  missing: '缺失',
  danger: '危险',
  error: '错误',
  bug: '缺陷',
  example: '示例',
  quote: '引用',
  cite: '引用',
}
/** `#tag`, `#llm/attention`: not after a letter, digit or `&`, and not digits alone (`#1`). */
const TAG = /(?<![\p{L}\p{N}_&/#])#[\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*/gu
const HIGHLIGHT_MARK = /(?<!=)==(?!=)/gu

/**
 * A remark plugin for what an Obsidian note writes beyond Markdown: a callout (`> [!tip] 标题`, folded with `-` or
 * `+`) as a box headed by its title, a highlight (`==词==`) and a tag (`#attention`) as spans of their own. Words
 * keep the source offsets they were parsed at, so a quote is still marked, and a selection read back, exactly; the
 * marks themselves (`[!tip]`, `==`) show nowhere. Text whose source cannot be found word for word (an escape) is
 * left as it is.
 */
export function obsidianSyntax() {
  return (tree: MdNode, file: { toString(): string }): void => {
    const source = String(file)
    const starts = [0]
    for (let index = source.indexOf('\n'); index !== -1; index = source.indexOf('\n', index + 1))
      starts.push(index + 1)
    const pointAt = (offset: number): Point => {
      let low = 0
      let high = starts.length - 1
      while (low < high) {
        const middle = Math.ceil((low + high) / 2)
        if ((starts[middle] ?? 0) <= offset) low = middle
        else high = middle - 1
      }
      return { line: low + 1, column: offset - (starts[low] ?? 0) + 1, offset }
    }

    /** Where each place in a text node's words lies in the source, line by line, or undefined when it cannot. */
    const sourceIndex = (node: MdNode): ((at: number) => number) | undefined => {
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (start === undefined || end === undefined) return undefined
      const lines = (node.value ?? '').split('\n')
      const found: number[] = []
      let cursor = start
      for (const line of lines) {
        const at = line === '' ? cursor : source.indexOf(line, cursor)
        if (at === -1 || at + line.length > end) return undefined
        found.push(at)
        cursor = at + line.length
      }
      return (at) => {
        let rest = at
        for (const [index, line] of lines.entries()) {
          if (rest <= line.length) return (found[index] ?? 0) + rest
          rest -= line.length + 1
        }
        return end
      }
    }

    const cut = (node: MdNode, from: number, to: number): MdNode => {
      const value = (node.value ?? '').slice(from, to)
      const index = sourceIndex(node)
      return index === undefined
        ? { type: 'text', value }
        : {
            type: 'text',
            value,
            position: { start: pointAt(index(from)), end: pointAt(index(to)) },
          }
    }

    const span = (type: string, className: string, children: MdNode[]): MdNode => {
      const first = children[0]?.position?.start
      const last = children.at(-1)?.position?.end
      return {
        type,
        data: { hName: 'span', hProperties: { className: [className] } },
        children,
        ...(first === undefined || last === undefined
          ? {}
          : { position: { start: first, end: last } }),
      }
    }

    const callout = (quote: MdNode): void => {
      const paragraph = quote.children?.[0]
      const lead = paragraph?.type === 'paragraph' ? paragraph.children?.[0] : undefined
      const match = lead?.type === 'text' ? CALLOUT.exec(lead.value ?? '') : null
      if (paragraph === undefined || lead === undefined || match === null) return
      const type = (match[1] ?? 'note').toLowerCase()
      const fold = match[2] ?? ''
      const inline = [
        cut(lead, match[0].length, (lead.value ?? '').length),
        ...(paragraph.children ?? []).slice(1),
      ]
      // The title runs to the end of the marker's line; the rest of the paragraph is the callout's first words.
      const title: MdNode[] = []
      let body: MdNode[] = []
      for (const [index, node] of inline.entries()) {
        if (node.type === 'break') {
          body = inline.slice(index + 1)
          break
        }
        const newline = node.type === 'text' ? (node.value ?? '').indexOf('\n') : -1
        if (newline !== -1) {
          title.push(cut(node, 0, newline))
          body = [cut(node, newline + 1, (node.value ?? '').length), ...inline.slice(index + 1)]
          break
        }
        title.push(node)
      }
      const words = (nodes: MdNode[]): MdNode[] =>
        nodes.filter((node) => node.type !== 'text' || (node.value ?? '') !== '')
      const shown = words(title)
      const heading = shown.some((node) => node.type !== 'text' || (node.value ?? '').trim() !== '')
        ? shown
        : [{ type: 'text', value: CALLOUT_TITLES[type] ?? type }]
      const titleNode = span('calloutTitle', 'callout-title', heading)
      titleNode.data = {
        hName: fold === '' ? 'div' : 'summary',
        hProperties: { className: ['callout-title'] },
      }
      paragraph.children = words(body)
      const opens = paragraph.children[0]?.position?.start
      if (opens !== undefined && paragraph.position !== undefined)
        paragraph.position = { ...paragraph.position, start: opens }
      quote.children = [
        titleNode,
        ...(paragraph.children.length > 0 ? [paragraph] : []),
        ...(quote.children ?? []).slice(1),
      ]
      quote.data = {
        hName: fold === '' ? 'div' : 'details',
        hProperties: {
          className: ['callout', `callout-${type.replace(/[^a-z0-9-]/gu, '')}`],
          ...(fold === '+' ? { open: true } : {}),
        },
      }
    }

    const highlights = (parent: MdNode): void => {
      const kids = parent.children ?? []
      // `==` marks in order, each opening one followed by words and each closing one preceded by them.
      const marks: { kid: number; at: number }[] = []
      for (const [kid, node] of kids.entries()) {
        if (node.type !== 'text' || sourceIndex(node) === undefined) continue
        const value = node.value ?? ''
        for (const found of value.matchAll(HIGHLIGHT_MARK)) {
          const opening = marks.length % 2 === 0
          const beside = opening ? value.charAt(found.index + 2) : value.charAt(found.index - 1)
          if (!/\s/u.test(beside)) marks.push({ kid, at: found.index })
        }
      }
      if (marks.length % 2 === 1) marks.pop()
      if (marks.length === 0) return
      const out: MdNode[] = []
      let open: MdNode | undefined
      let next = 0
      for (const [kid, node] of kids.entries()) {
        let from = 0
        for (; marks[next]?.kid === kid; next += 1) {
          const at = marks[next]?.at ?? 0
          if (at > from) (open?.children ?? out).push(cut(node, from, at))
          if (open === undefined) {
            open = span('highlight', 'highlight', [])
            out.push(open)
          } else {
            const done = span('highlight', 'highlight', open.children ?? [])
            if (done.position !== undefined) open.position = done.position
            open = undefined
          }
          from = at + 2
        }
        if (from === 0) (open?.children ?? out).push(node)
        else if (from < (node.value ?? '').length)
          (open?.children ?? out).push(cut(node, from, (node.value ?? '').length))
      }
      parent.children = out
    }

    const tags = (node: MdNode): MdNode[] => {
      const value = node.value ?? ''
      const found = [...value.matchAll(TAG)]
      if (found.length === 0 || sourceIndex(node) === undefined) return [node]
      const out: MdNode[] = []
      let from = 0
      for (const tag of found) {
        if (tag.index > from) out.push(cut(node, from, tag.index))
        out.push(span('tag', 'tag', [cut(node, tag.index, tag.index + tag[0].length)]))
        from = tag.index + tag[0].length
      }
      if (from < value.length) out.push(cut(node, from, value.length))
      return out
    }

    const visit = (node: MdNode): void => {
      if (node.type === 'blockquote') callout(node)
      if (node.children === undefined) return
      highlights(node)
      if (node.type !== 'link' && node.type !== 'linkReference' && node.type !== 'tag')
        node.children = node.children.flatMap((kid) => (kid.type === 'text' ? tags(kid) : [kid]))
      for (const kid of node.children) visit(kid)
    }
    visit(tree)
  }
}

/** A wikilink of the note as kept beside its text: `text.slice(start, end)` is the words it shows. */
export interface NoteLink extends Span {
  readonly note: string
  readonly heading?: string
}

/**
 * A material a wikilink can lead to: one of the space's, by its file's name (a path inside the imported folder). One
 * kept before titles were read has no `fileName`; its title is that path.
 */
export interface LinkCandidate {
  readonly id: string
  readonly title: string
  readonly fileName?: string
}

/** A wikilink with what it leads to: a material of the space, or nothing there by that name. */
export interface ResolvedLink extends NoteLink {
  readonly materialId?: string
}

const notePath = (name: string): string =>
  name
    .trim()
    .replace(/\\/gu, '/')
    .replace(/^(?:\.?\/)+/u, '')
    .replace(/\.(?:md|markdown)$/iu, '')
    .toLowerCase()

/**
 * The material a wikilink names, as Obsidian finds it: by file name without `.md`, case aside; a name with a folder
 * (`基础/分词`) by the end of the path; the shortest path when several share the name. An empty name is the note
 * itself. Only the candidates given are looked at, so a link never leaves the space, and never becomes an address.
 */
export function resolveNote(
  note: string,
  candidates: readonly LinkCandidate[],
  self?: string,
): LinkCandidate | undefined {
  const wanted = notePath(note)
  if (wanted === '') return candidates.find((candidate) => candidate.id === self)
  const file = (candidate: LinkCandidate): string => candidate.fileName ?? candidate.title
  const depth = (candidate: LinkCandidate): number => file(candidate).split('/').length
  return candidates
    .filter((candidate) => {
      const path = notePath(file(candidate))
      return path === wanted || path.endsWith(`/${wanted}`)
    })
    .sort(
      (a, b) =>
        depth(a) - depth(b) || file(a).length - file(b).length || file(a).localeCompare(file(b)),
    )[0]
}

/** The materials a space's wikilinks can lead to, read once a session and again only after the materials changed. */
export interface LinkMaterials {
  /** The list already in hand for this space since the latest change, so a note opens with its links at once. */
  peek(space: string): readonly LinkCandidate[] | undefined
  /** The list, read only when none is in hand for this space since the latest change. A failed read is tried again. */
  read(space: string): Promise<readonly LinkCandidate[]>
}

/**
 * Holds what `fetch` gave per space, each with the count of changes to materials it was read at. `revision` gives the
 * count now (`materialsChange.ts`): a list read before the latest change is read again.
 */
export function linkMaterials(
  fetch: (space: string) => Promise<readonly LinkCandidate[]>,
  revision: () => number,
): LinkMaterials {
  interface Held {
    readonly revision: number
    readonly list: Promise<readonly LinkCandidate[]>
    done?: readonly LinkCandidate[]
  }
  const held = new Map<string, Held>()
  return {
    peek: (space) => {
      const kept = held.get(space)
      return kept?.revision === revision() ? kept.done : undefined
    },
    read: (space) => {
      const kept = held.get(space)
      if (kept?.revision === revision()) return kept.list
      const list = fetch(space)
      const entry: Held = { revision: revision(), list }
      held.set(space, entry)
      list.then(
        (done) => {
          entry.done = done
        },
        () => {
          if (held.get(space) === entry) held.delete(space)
        },
      )
      return list
    },
  }
}

/** Each link of a note with the material it leads to, if the space has one by that name. */
export function resolveLinks(
  links: readonly NoteLink[] | undefined,
  candidates: readonly LinkCandidate[],
  self?: string,
): readonly ResolvedLink[] {
  return (links ?? []).map((link) => {
    const found = resolveNote(link.note, candidates, self)
    return found === undefined ? link : { ...link, materialId: found.id }
  })
}

const headingWords = (words: string): string =>
  words
    .replace(/[ \t]+#+[ \t]*$/u, '')
    .replace(/\s+/gu, ' ')
    .trim()
    .toLowerCase()

/** Where the heading a link names starts in the note's text (its `#` line), or undefined when the note has none. */
export function headingAt(text: string, heading: string): number | undefined {
  const wanted = headingWords(heading)
  let fence: string | undefined
  let at = 0
  for (const line of text.split('\n')) {
    const marker = FENCE.exec(line)?.[1]
    if (fence !== undefined) {
      if (marker !== undefined && marker[0] === fence[0] && line.trim() === marker)
        fence = undefined
    } else if (marker !== undefined) fence = marker
    else {
      const found = /^ {0,3}#{1,6}[ \t]+(.*)$/u.exec(line)
      if (found !== null && headingWords(found[1] ?? '') === wanted) return at
    }
    at += line.length + 1
  }
  return undefined
}

/** What a pressed note link opens: read from the element the click landed in, or undefined for any other click. */
export function linkOf(
  target: {
    closest?: (selector: string) => { getAttribute(name: string): string | null } | null
  } | null,
): { readonly materialId: string; readonly heading?: string } | undefined {
  const button = target?.closest?.('button.note-link') ?? null
  const materialId = button?.getAttribute('data-note') ?? null
  if (button === null || materialId === null || materialId === '') return undefined
  const heading = button.getAttribute('data-heading')
  return { materialId, ...(heading === null || heading === '' ? {} : { heading }) }
}

const SKIPPED = new Set(['a', 'code', 'pre', 'button'])

/**
 * A rehype plugin that turns each wikilink's shown words into a button that opens the note it names, or, when the
 * space has no such note, into a quiet span that says so. `links` are offsets into the whole text, `base` the offset
 * the rendered piece starts at. Words keep their source offsets, so a quote is still marked and a selection read
 * back as before. Code, formulas and Markdown links are left alone.
 */
export function noteLinks(base: number, source: string, links: readonly ResolvedLink[]) {
  return () =>
    (tree: Node): void => {
      if (links.length === 0) return
      const local = links.map((link) => ({
        ...link,
        start: link.start - base,
        end: link.end - base,
      }))
      const wrap = (link: ResolvedLink, children: Node[], span: Span): Node => {
        const first = children[0]?.position?.start
        const last = children.at(-1)?.position?.end
        const position =
          first === undefined || last === undefined
            ? undefined
            : { start: { ...first, offset: span.start }, end: { ...last, offset: span.end } }
        return {
          type: 'element',
          tagName: link.materialId === undefined ? 'span' : 'button',
          properties:
            link.materialId === undefined
              ? { className: ['note-link-missing'], title: `这个空间里没有《${link.note}》` }
              : {
                  type: 'button',
                  className: ['note-link'],
                  dataNote: link.materialId,
                  ...(link.heading === undefined ? {} : { dataHeading: link.heading }),
                },
          children,
          ...(position === undefined ? {} : { position }),
        }
      }
      const split = (node: Node, within: Span | undefined): Node[] => {
        const value = node.value ?? ''
        const range = offsets(node) ?? within
        if (value.trim() === '' || range === undefined) return [node]
        let at: number | undefined
        if (source.slice(range.start, range.end) === value) at = range.start
        else {
          const found = source.indexOf(value, range.start)
          if (found !== -1 && found + value.length <= range.end) at = found
        }
        if (at === undefined) return [node]
        const from = at
        const touching = local.filter((link) => link.start < from + value.length && from < link.end)
        if (touching.length === 0) return [node]
        const piece = (start: number, end: number): Node => {
          const point = node.position?.start ?? { offset: 0 }
          return {
            type: 'text',
            value: value.slice(start - from, end - from),
            position: { start: { ...point, offset: start }, end: { ...point, offset: end } },
          }
        }
        const out: Node[] = []
        let cursor = from
        for (const link of touching) {
          const start = Math.max(link.start, cursor)
          const end = Math.min(link.end, from + value.length)
          if (end <= start) continue
          if (start > cursor) out.push(piece(cursor, start))
          out.push(wrap(link, [piece(start, end)], { start, end }))
          cursor = end
        }
        if (cursor < from + value.length) out.push(piece(cursor, from + value.length))
        return out
      }
      const walk = (parent: Node, within: Span | undefined): void => {
        const here = offsets(parent) ?? within
        parent.children = (parent.children ?? []).flatMap((child) => {
          if (child.type === 'text') return split(child, here)
          if (child.type === 'element' && !SKIPPED.has(child.tagName ?? '') && !isMath(child))
            walk(child, here)
          return [child]
        })
      }
      walk(tree, undefined)
    }
}
