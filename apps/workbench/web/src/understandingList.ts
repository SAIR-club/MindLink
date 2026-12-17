import type { HeldNode } from './api.js'

/**
 * Narrowing a long list of what the person holds, as during a review before an exam: by the material an item was
 * learned from, to the items the latest practice went wrong on, and by the person's own words. Nothing is scored or
 * suggested; the list only gets shorter, and the counts say plainly how much is shown.
 */

/** The group of items that rest on no material: ones kept from a conversation alone, or with nothing recorded. */
export const NO_SOURCE = ''

/** How many rows are drawn at once. Each is Markdown, and formulas too; the rest wait for the person to ask. */
export const PAGE = 50

export interface MaterialGroup {
  /** The material's id, or `NO_SOURCE`. */
  readonly key: string
  readonly title: string
  readonly count: number
}

export interface ListFilter {
  /** A material's id, `NO_SOURCE`, or undefined for every item. */
  readonly material?: string | undefined
  readonly shakyOnly: boolean
  readonly text: string
}

export const NO_FILTER: ListFilter = { shakyOnly: false, text: '' }

/** The materials an item was learned from: the parts its answer cited, and the passage it was kept from. */
export function materialsOfNode(node: HeldNode): readonly string[] {
  const ids = new Set(node.topics.map((topic) => topic.materialId))
  const passage = node.origin?.passage?.materialId
  if (passage !== undefined) ids.add(passage)
  return [...ids]
}

/**
 * Each material the items were learned from, with how many of them it holds, most first; then the items resting on
 * none, as their own group. An item learned from two materials counts in both.
 */
export function materialGroups(nodes: readonly HeldNode[]): readonly MaterialGroup[] {
  const counted = new Map<string, { title: string; count: number; first: number }>()
  let none = 0
  nodes.forEach((node, index) => {
    const ids = materialsOfNode(node)
    if (ids.length === 0) none += 1
    for (const id of ids) {
      const title =
        node.topics.find((topic) => topic.materialId === id)?.title ??
        node.origin?.passage?.title ??
        id
      const held = counted.get(id)
      counted.set(id, { title, count: (held?.count ?? 0) + 1, first: held?.first ?? index })
    }
  })
  const groups = [...counted.entries()]
    .sort(([, a], [, b]) => b.count - a.count || a.first - b.first)
    .map(([key, { title, count }]) => ({ key, title, count }))
  return none === 0 ? groups : [...groups, { key: NO_SOURCE, title: '无出处', count: none }]
}

const terms = (text: string): readonly string[] =>
  text
    .toLocaleLowerCase()
    .split(/\s+/u)
    .filter((term) => term !== '')

/** Whether an item is in the material group `key`. */
export const inMaterial = (node: HeldNode, key: string): boolean => {
  const ids = materialsOfNode(node)
  return key === NO_SOURCE ? ids.length === 0 : ids.includes(key)
}

/** The items the filter keeps, in the order they came. Every word typed has to be in the item's own words. */
export function filterNodes(
  nodes: readonly HeldNode[],
  filter: ListFilter,
  shaky: ReadonlySet<string>,
): readonly HeldNode[] {
  const words = terms(filter.text)
  const { material } = filter
  return nodes.filter((node) => {
    if (material !== undefined && !inMaterial(node, material)) return false
    if (filter.shakyOnly && !shaky.has(node.nodeId)) return false
    if (words.length === 0) return true
    const label = node.label.toLocaleLowerCase()
    return words.every((word) => label.includes(word))
  })
}

/** Whether anything narrows the list. */
export const isFiltered = (filter: ListFilter): boolean =>
  filter.material !== undefined || filter.shakyOnly || terms(filter.text).length > 0

/** The counts, said plainly: how many are held and shaky, and how many of them the filter shows. */
export function countLine(total: number, shaky: number, shown: number, filtered: boolean): string {
  const whole = shaky > 0 ? `共 ${total} 条，不稳 ${shaky} 条` : `共 ${total} 条`
  return filtered ? `筛出 ${shown} 条（${whole}）` : whole
}
