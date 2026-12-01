/**
 * Plain-text helpers for Markdown with TeX: where a cited passage sits in a note, and the words to show where
 * only plain text fits. No React here, so they can be tested on their own.
 */

/**
 * Where a cited passage starts and ends, written into the Markdown as two characters no note uses (from Unicode's
 * private area), so the passage can still be marked after the text has become headings, lists and formulas.
 */
export const OPEN = String.fromCharCode(0xe000)
export const CLOSE = String.fromCharCode(0xe001)

/** Formulas and code are read whole: a mark never begins or ends inside one. */
function atoms(text: string): [number, number][] {
  const found: [number, number][] = []
  const pattern = /```[\s\S]*?```|~~~[\s\S]*?~~~|\$\$[\s\S]*?\$\$|\$[^$\n]+\$|`[^`\n]+`/g
  for (let m = pattern.exec(text); m !== null; m = pattern.exec(text)) {
    found.push([m.index, m.index + m[0].length])
  }
  return found
}

/** The material with the passage's bounds written in, each moved out of any formula or code it falls inside. */
export function withPassage(text: string, start: number, end: number): string {
  let from = Math.max(0, Math.min(start, text.length))
  let to = Math.max(from, Math.min(end, text.length))
  for (const [a, b] of atoms(text)) {
    if (from > a && from < b) from = a
    if (to > a && to < b) to = b
  }
  return `${text.slice(0, from)}${OPEN}${text.slice(from, to)}${CLOSE}${text.slice(to)}`
}

/**
 * Words for places that only take plain text, such as a graph's labels and tooltips: Markdown marks and formula
 * delimiters dropped, so `$\lambda$` reads as `\lambda` rather than as markup.
 */
export function plainText(text: string): string {
  return text
    .replace(/\$\$?([^$]+)\$\$?/g, (_, formula: string) => plainFormula(formula))
    .replace(/\*\*|__|`/g, '')
    .trim()
}

/** The commonest TeX commands as the characters they stand for; anything else keeps its letters. */
const SYMBOLS: Readonly<Record<string, string>> = {
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  epsilon: 'ε',
  varepsilon: 'ε',
  theta: 'θ',
  lambda: 'λ',
  mu: 'μ',
  pi: 'π',
  rho: 'ρ',
  sigma: 'σ',
  tau: 'τ',
  phi: 'φ',
  varphi: 'φ',
  omega: 'ω',
  Gamma: 'Γ',
  Delta: 'Δ',
  Lambda: 'Λ',
  Sigma: 'Σ',
  Phi: 'Φ',
  Omega: 'Ω',
  to: '→',
  rightarrow: '→',
  Rightarrow: '⇒',
  Leftrightarrow: '⇔',
  iff: '⇔',
  le: '≤',
  leq: '≤',
  ge: '≥',
  geq: '≥',
  neq: '≠',
  ne: '≠',
  approx: '≈',
  infty: '∞',
  cdot: '·',
  times: '×',
  in: '∈',
  notin: '∉',
  subset: '⊂',
  subseteq: '⊆',
  cup: '∪',
  cap: '∩',
  oplus: '⊕',
  sum: 'Σ',
  prod: 'Π',
  int: '∫',
  partial: '∂',
  nabla: '∇',
  forall: '∀',
  exists: '∃',
  mid: '|',
  ldots: '…',
  cdots: '⋯',
  sim: '~',
}

const SUPERSCRIPTS: Readonly<Record<string, string>> = { T: 'ᵀ', '2': '²', H: 'ᴴ', '*': '*' }

function plainFormula(formula: string): string {
  return formula
    .replace(/\\(?:text|mathrm|mathbf|mathbb|mathcal|operatorname)\{([^}]*)\}/g, '$1')
    .replace(/\^\{?-1\}?/g, '⁻¹')
    .replace(/\^\{?([T2H*])\}?/g, (_, mark: string) => SUPERSCRIPTS[mark] ?? mark)
    .replace(/\\([A-Za-z]+)/g, (_, name: string) => SYMBOLS[name] ?? name)
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}
