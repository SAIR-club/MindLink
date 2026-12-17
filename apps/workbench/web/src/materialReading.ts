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
