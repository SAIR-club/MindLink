import { useEffect, useSyncExternalStore } from 'react'
import type { Components, Options } from 'react-markdown'
import { plainText } from './plainText.js'

type Plugins = NonNullable<Options['rehypePlugins']>

/**
 * Formulas render with KaTeX, which with its fonts outweighs the rest of the page. It loads the first time some
 * text holds a formula; until then a formula shows as its plain words, as `λ ≤ 1`, so nothing jumps or spins.
 */
let loaded: Plugins | undefined
let loading = false
const waiting = new Set<() => void>()
const NONE: Plugins = []

function load(): void {
  if (loading) return
  loading = true
  import('./katex.js').then(
    (katex) => {
      loaded = [katex.default]
      for (const notify of waiting) notify()
    },
    () => {
      // Offline before the file was ever kept: formulas stay as words, and the next one tries again.
      loading = false
    },
  )
}

const subscribe = (notify: () => void): (() => void) => {
  waiting.add(notify)
  return () => waiting.delete(notify)
}
const current = (): Plugins | undefined => loaded

const isMath = (className: unknown): boolean =>
  (Array.isArray(className)
    ? className
    : typeof className === 'string'
      ? className.split(' ')
      : []
  ).includes('language-math')

/** Until KaTeX is here, remark-math's formulas show as their plain words instead of as TeX in code type. */
const pendingMath: Components = {
  code: ({ node: _node, className, children, ...rest }) =>
    isMath(className) ? (
      <span>{plainText(`$${typeof children === 'string' ? children : ''}$`)}</span>
    ) : (
      <code className={className} {...rest}>
        {children}
      </code>
    ),
  pre: ({ node, children, ...rest }) => {
    const first = node?.children[0]
    return first?.type === 'element' && isMath(first.properties['className']) ? (
      <p>{children}</p>
    ) : (
      <pre {...rest}>{children}</pre>
    )
  },
}

/**
 * What react-markdown needs for formulas in `text`: KaTeX once it is here, and until then the plain words, with a
 * request for KaTeX when `text` holds a formula.
 */
export function useMath(text: string): {
  readonly rehypePlugins: Plugins
  readonly pending: Components | undefined
} {
  const plugins = useSyncExternalStore(subscribe, current, current)
  const needed = plugins === undefined && text.includes('$')
  useEffect(() => {
    if (needed) load()
  }, [needed])
  return plugins === undefined
    ? { rehypePlugins: NONE, pending: pendingMath }
    : { rehypePlugins: plugins, pending: undefined }
}
