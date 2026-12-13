import { texDelimiters } from './texDelimiters.js'

/**
 * Words for places that only take plain text, such as an option in a list, a tooltip or a graph's label. No React
 * here, so it can be tested on its own.
 */

/**
 * Markdown marks and formula delimiters dropped, and the commonest TeX commands read as their characters, so
 * `$\lambda \le 1$` shows as `λ ≤ 1` rather than as markup.
 */
export function plainText(text: string): string {
  return texDelimiters(text)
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
