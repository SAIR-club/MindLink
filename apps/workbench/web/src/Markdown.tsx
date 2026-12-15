import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import { useMath } from './math.js'
import { texDelimiters } from './texDelimiters.js'

export { plainText } from './plainText.js'

/**
 * Blocks a label must not open inside a line, such as a heading inside a button: each is unwrapped to its words.
 * Links are unwrapped too, because most labels sit inside a button already.
 */
const UNWRAPPED = [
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
  'a',
  'img',
]

/**
 * A short piece of Markdown kept on its line, such as an understanding's label or a quoted excerpt: `**bold**`,
 * `` `code` `` and formulas render, and nothing can add HTML of its own, because react-markdown builds elements
 * from the syntax tree and drops raw HTML.
 */
export function InlineMarkdown({ text }: { text: string }) {
  const markdown = texDelimiters(text)
  const math = useMath(markdown)
  return (
    <span className="inline-markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={math.rehypePlugins}
        components={math.pending}
        disallowedElements={UNWRAPPED}
        unwrapDisallowed
      >
        {markdown}
      </ReactMarkdown>
    </span>
  )
}
