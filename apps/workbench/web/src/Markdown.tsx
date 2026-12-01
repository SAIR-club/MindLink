import { type ComponentProps, type ReactNode, useEffect, useMemo, useRef } from 'react'
import ReactMarkdown from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import { CLOSE, OPEN, withPassage } from './markdownText.js'

/**
 * Text written in Markdown with TeX formulas, as course notes and model answers are: `**bold**`, `` `code` ``,
 * tables, and `$…$` / `$$…$$`. Nothing in it can add HTML of its own: react-markdown builds elements from the syntax
 * tree and drops raw HTML, and KaTeX renders formulas without trusting their commands.
 */

const remarkPlugins: ComponentProps<typeof ReactMarkdown>['remarkPlugins'] = [remarkGfm, remarkMath]
const rehypePlugins: ComponentProps<typeof ReactMarkdown>['rehypePlugins'] = [
  [rehypeKatex, { throwOnError: false, strict: 'ignore', trust: false, output: 'htmlAndMathml' }],
]

/** Blocks a sentence must not open inside a line: they are unwrapped to their words. */
const BLOCKS = [
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'ul',
  'ol',
  'li',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'pre',
  'hr',
  'img',
]

/** Links in notes point into the person's vault or the web; on this page they stay words. */
const plainLink = ({ children }: { children?: ReactNode }) => <>{children}</>

/**
 * One line of Markdown, kept inline: an answer's sentence, a label, a quote. Block syntax that slipped into it reads
 * as its words, so the line never breaks the layout around it.
 */
export function InlineMarkdown({ text }: { text: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={remarkPlugins}
      rehypePlugins={rehypePlugins}
      disallowedElements={BLOCKS}
      unwrapDisallowed
      components={{ a: plainLink }}
    >
      {text}
    </ReactMarkdown>
  )
}

/** A whole passage, laid out as the notes are: headings, lists, tables, code and display formulas. */
export function MarkdownBlock({ text, className }: { text: string; className?: string }) {
  return (
    <div className={className === undefined ? 'md' : `md ${className}`}>
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        components={{ a: plainLink }}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
}

/** Just enough of the HTML syntax tree for the one step below. */
interface HastText {
  type: 'text'
  value: string
}
interface HastElement {
  type: 'element'
  tagName: string
  properties: Record<string, unknown>
  children: HastNode[]
}
type HastNode = HastText | HastElement | { type: string; children?: HastNode[] }

const isAtom = (node: HastElement): boolean => {
  const classes = node.properties['className']
  const names = Array.isArray(classes) ? classes.map(String) : []
  return (
    node.tagName === 'pre' ||
    node.tagName === 'code' ||
    names.some((name) => name.startsWith('math') || name === 'language-math')
  )
}

const textOf = (node: HastNode): string =>
  node.type === 'text'
    ? (node as HastText).value
    : ((node as { children?: HastNode[] }).children ?? []).map(textOf).join('')

const stripBounds = (node: HastNode): void => {
  if (node.type === 'text') {
    const text = node as HastText
    text.value = text.value.replaceAll(OPEN, '').replaceAll(CLOSE, '')
  }
  for (const child of (node as { children?: HastNode[] }).children ?? []) stripBounds(child)
}

const mark = (children: HastNode[]): HastElement => ({
  type: 'element',
  tagName: 'mark',
  properties: {},
  children,
})

/**
 * Turns the text between the two bounds into `<mark>`, across whatever elements it spans. A formula or code block
 * inside the passage is marked whole; the bounds themselves are taken out. Runs before KaTeX, which then renders the
 * formulas inside their marks.
 */
function rehypeMarkPassage() {
  return (tree: HastNode) => {
    let inside = false
    const walk = (parent: { children?: HastNode[] }): void => {
      const next: HastNode[] = []
      for (const node of parent.children ?? []) {
        if (node.type === 'text') {
          const value = (node as HastText).value
          if (!value.includes(OPEN) && !value.includes(CLOSE)) {
            next.push(inside && value !== '' ? mark([node]) : node)
            continue
          }
          let piece = ''
          const flush = () => {
            if (piece === '') return
            const text: HastText = { type: 'text', value: piece }
            next.push(inside ? mark([text]) : text)
            piece = ''
          }
          for (const char of value) {
            if (char === OPEN || char === CLOSE) {
              flush()
              inside = char === OPEN
            } else piece += char
          }
          flush()
        } else if (node.type === 'element' && isAtom(node as HastElement)) {
          const words = textOf(node)
          const opens = words.includes(OPEN)
          const closes = words.includes(CLOSE)
          stripBounds(node)
          next.push(inside || opens ? mark([node]) : node)
          if (opens && !closes) inside = true
          if (closes) inside = false
        } else {
          walk(node as { children?: HastNode[] })
          next.push(node)
        }
      }
      parent.children = next
    }
    walk(tree as { children?: HastNode[] })
  }
}

const passagePlugins: ComponentProps<typeof ReactMarkdown>['rehypePlugins'] = [
  rehypeMarkPassage,
  ...(rehypePlugins ?? []),
]

/**
 * A material as it reads, rendered as Markdown, with the passage a citation points at marked where it stands and
 * brought into view.
 */
export function RenderedMaterial({
  text,
  marked,
}: {
  text: string
  marked?: { readonly start: number; readonly end: number } | undefined
}) {
  const source = useMemo(
    () => (marked === undefined ? text : withPassage(text, marked.start, marked.end)),
    [text, marked],
  )
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (marked === undefined) return
    box.current?.querySelector('mark')?.scrollIntoView?.({ block: 'center' })
  }, [source, marked])
  return (
    <div className="source-text md" ref={box}>
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={marked === undefined ? rehypePlugins : passagePlugins}
        components={{ a: plainLink }}
      >
        {source}
      </ReactMarkdown>
    </div>
  )
}

export { plainText } from './markdownText.js'
