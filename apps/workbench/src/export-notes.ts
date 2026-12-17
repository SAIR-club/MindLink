import { EDGE } from '@episteme/domain-learn'
import type { Citation } from './answer.js'
import { pageName, plainMarkup } from './excerpt.js'
import { sectionKind } from './sections.js'
import type { HeldNode, Topic } from './understanding.js'

export type NotesExport = {
  readonly fileName: string
  readonly files: readonly { readonly path: string; readonly text: string }[]
}

interface ExportInput {
  readonly spaceName: string
  readonly exportedAt: number
  readonly actor: string
  readonly nodes: readonly HeldNode[]
  /** When each own item was confirmed, or `true` for one confirmed at a time nothing recorded. */
  readonly confirmedAt: ReadonlyMap<string, number | true>
  /** The passage an own item that quotes nothing is practised from, found as the quiz finds it, cut to what to show. */
  readonly grounds?: ReadonlyMap<string, Citation>
  readonly threadTitle: (thread: string) => string | undefined
  readonly authorName: (author: string) => string | undefined
}

const iso = (at: number): string => new Date(at).toISOString()
const day = (at: number): string => iso(at).slice(0, 10)
const topicTitle = (topic: Topic): string => topic.section ?? topic.title

/** The extensions a material is imported with (see `parse.ts`). */
const MATERIAL_EXTENSION = /\.(?:md|markdown|txt|text|pdf)$/iu

/**
 * A topic hub's file name. A whole material is named by its path in the imported folder (`d2l/注意力.md`): its
 * extension goes, and its folders stay readable as `d2l-注意力` instead of running together. No `.` or `..` survives.
 */
function hubLabel(topic: Topic): string {
  if (topic.section !== undefined) return topic.section
  return topic.title
    .split(/[\\/]+/u)
    .map((part) => part.trim())
    .filter((part) => part !== '' && part !== '.' && part !== '..')
    .join('-')
    .replace(MATERIAL_EXTENSION, '')
}

/** Headings every chapter repeats. As topics they say nothing, so what is under them goes to the material's topic. */
const boilerplate = (section: string): boolean => sectionKind(section) !== undefined

/**
 * A topic as the export names it: the heading's words without the source's markup (`[**缩放点积注意力**]`, an
 * `{#anchor}`), and a boilerplate section folded into its material, so no item under it is lost.
 */
function cleanTopic(topic: Topic): Topic {
  const title = plainMarkup(topic.title) || topic.title
  const section =
    topic.section === undefined
      ? ''
      : plainMarkup(topic.section.replace(/\s*\{#[^}]*\}\s*$/u, '')).replace(/[：:]$/u, '')
  return section === '' || boilerplate(section)
    ? { materialId: topic.materialId, title }
    : { materialId: topic.materialId, title, section }
}

/** A note's topics, cleaned, each once. An item learned from no answer takes the part its passage is in. */
function topicsOf(node: HeldNode, ground?: Citation): Topic[] {
  const seen = new Set<string>()
  const topics =
    node.topics.length > 0 || ground === undefined
      ? node.topics
      : [
          {
            materialId: ground.materialId,
            title: ground.title,
            ...(ground.section === undefined ? {} : { section: ground.section }),
          },
        ]
  return topics.map(cleanTopic).filter((topic) => {
    const key = JSON.stringify([topic.materialId, topic.section ?? null])
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
const nameKey = (name: string): string => name.normalize('NFC').toLowerCase()

/** Truncate by Unicode code point, and keep filenames that Windows can extract. */
export function fileStem(label: string, fallback: string, limit = 40): string {
  const clean = label.replace(/[<>:"/\\|?*\p{Cc}]/gu, '').trim()
  const short = [...clean]
    .slice(0, limit)
    .join('')
    .replace(/[ .]+$/u, '')
  if (short === '') return fallback
  return /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])\s*(?:\.|$)/iu.test(short)
    ? `_${short}`
    : short
}

function uniqueTitle(label: string, used: Set<string>, fallback: string): string {
  // Obsidian treats these delimiters as link syntax and hides dotfiles.
  const base = fileStem(
    label
      .replace(/[#[\]]/gu, '')
      .trimStart()
      .replace(/^\.+/u, ''),
    fallback,
  )
  let title = base
  for (let n = 2; used.has(nameKey(title)); n += 1) title = `${base} (${n})`
  used.add(nameKey(title))
  return title
}

/** Keep user text literal in Markdown, including things that could otherwise create links or embeds in the vault. */
const literal = (text: string): string => text.replace(/[\\`*_~[\]<>]/gu, '\\$&')
const paragraph = (text: string): string =>
  literal(text.replace(/\s*[\r\n]+\s*/gu, ' ').trim())
    .replace(/^([#+-])/u, '\\$1')
    .replace(/^(\d{1,9})([.)])(?=\s)/u, '$1\\$2')

function relationWord({ type, direction }: HeldNode['relations'][number]): string | undefined {
  if (type === EDGE.supports) return direction === 'out' ? '支持' : '得到支持'
  if (type === EDGE.contradicts) return '矛盾'
  if (type === EDGE.evolvesTo) return direction === 'in' ? '修正自' : '修正为'
  return undefined
}

/** An earlier wording stays addressable in the vault. Walk only revision edges whose ends are both exported. */
function earlierWordings(node: HeldNode, byId: ReadonlyMap<string, HeldNode>): HeldNode[] {
  const visited = new Set([node.nodeId])
  const earlier: HeldNode[] = []
  for (const id of visited) {
    for (const relation of byId.get(id)?.relations ?? []) {
      if (relation.type !== EDGE.evolvesTo || relation.direction !== 'in') continue
      const previous = byId.get(relation.nodeId)
      if (previous === undefined || visited.has(previous.nodeId)) continue
      visited.add(previous.nodeId)
      earlier.push(previous)
    }
  }
  return earlier
}

/**
 * The vault and its links come from the same list of confirmed items. Make all titles first so every wiki link uses
 * the final filename, including after truncation and deduplication. Section names can repeat in different materials,
 * so topic hubs are keyed by the material and section as on the understanding page.
 */
export function buildExportNotes(input: ExportInput): NotesExport {
  const { actor, spaceName, nodes, exportedAt, confirmedAt, threadTitle, authorName } = input
  const grounds = input.grounds ?? new Map<string, Citation>()
  const included = nodes.filter((node) => node.author === actor || node.adoptedFrom !== undefined)
  const byId = new Map(included.map((node) => [node.nodeId, node]))
  const noteTitles = new Set<string>()
  const notes = included.map((node) => ({
    node,
    title: uniqueTitle(node.label, noteTitles, '理解'),
  }))
  const titles = new Map(notes.map(({ node, title }) => [node.nodeId, title]))
  const topicTitles = new Set<string>()
  const topics = new Map<string, { topic: Topic; title: string; notes: Set<string> }>()
  for (const { node, title } of notes) {
    if (node.author !== actor) continue
    for (const topic of topicsOf(node, grounds.get(node.nodeId))) {
      const key = JSON.stringify([topic.materialId, topic.section ?? null])
      let hub = topics.get(key)
      if (hub === undefined) {
        hub = {
          topic,
          title: uniqueTitle(hubLabel(topic), topicTitles, '主题'),
          notes: new Set(),
        }
        topics.set(key, hub)
      }
      hub.notes.add(title)
    }
  }

  const wikiLink = (title: string): string => {
    // Obsidian can use a bare title unless a topic or the root README has the same basename.
    const key = nameKey(title)
    return key === 'readme' || topicTitles.has(key) ? `[[理解/${title}]]` : `[[${title}]]`
  }
  const confirmed = (node: HeldNode): number | true | undefined =>
    node.author === actor ? confirmedAt.get(node.nodeId) : node.adoptedFrom?.at
  const confirmation = (node: HeldNode): number | undefined => {
    const at = confirmed(node)
    return at === true ? undefined : at
  }

  const files: { path: string; text: string }[] = [
    {
      path: 'README.md',
      text: [
        `# ${paragraph(spaceName)}`,
        `导出日期：${day(exportedAt)}`,
        `理解 ${included.length} 条，主题 ${topics.size} 个。`,
        '这些是你已确认的理解，由 Episteme 导出。',
        '',
      ].join('\n\n'),
    },
  ]
  for (const { node, title } of notes) {
    const at = confirmed(node)
    const own = node.author === actor
    const ground = own ? grounds.get(node.nodeId) : undefined
    const noteTopics = own ? topicsOf(node, ground) : []
    const source = [...new Set(noteTopics.map((topic) => topic.title))]
    const frontmatter = [
      '---',
      `id: ${JSON.stringify(node.nodeId)}`,
      // A field that is not known is left out, never written as null.
      ...(at === undefined ? [] : [`confirmed: ${at === true ? 'true' : iso(at)}`]),
      `topics: ${JSON.stringify([...new Set(noteTopics.map(topicTitle))])}`,
      ...(source.length === 0 ? [] : [`source: ${JSON.stringify(source)}`]),
      ...(node.conflict ? ['conflict: true'] : []),
      ...(own ? [] : [`from: ${JSON.stringify(authorName(node.author) ?? '另一位用户')}`]),
      '---',
    ].join('\n')
    const sections = [frontmatter, paragraph(node.label)]

    const conversation =
      own && node.origin?.thread !== undefined ? threadTitle(node.origin.thread) : undefined
    const origins = [
      ...(conversation === undefined ? [] : [`对话《${paragraph(conversation)}》`]),
      ...source.map((name) => {
        const picked = node.origin?.passage ?? ground
        const where =
          picked?.title !== name
            ? ''
            : picked.page === undefined
              ? `第 ${picked.line} 行`
              : // A slide's title is the PDF's own text: kept literal, like every other name here.
                paragraph(pageName(picked.page, picked.slide))
        return `材料《${paragraph(name)}》${where}`
      }),
    ]
    // A citation carries the published wording. Its author's underlying quote and conversation stay with the author.
    // Words about a passage the person picked quote that passage: the words themselves are the note above.
    // An item that quotes nothing shows the passage its quiz question is cut from.
    const quote = own ? (node.origin?.passage?.quote ?? node.excerpt ?? ground?.quote) : undefined
    if (origins.length > 0 || quote !== undefined) {
      sections.push('## 来源')
      if (quote !== undefined)
        sections.push(
          quote
            .split(/\r?\n/u)
            .map((line) => `> ${literal(line)}`)
            .join('\n'),
        )
      if (origins.length > 0) sections.push(origins.join('、'))
    }

    const relations = node.relations.flatMap((relation) => {
      const other = titles.get(relation.nodeId)
      const word = relationWord(relation)
      return other === undefined || word === undefined ? [] : [`- ${word} ${wikiLink(other)}`]
    })
    if (relations.length > 0) sections.push('## 关系', relations.join('\n'))

    const earlier = earlierWordings(node, byId).sort(
      (left, right) => (confirmation(right) ?? 0) - (confirmation(left) ?? 0),
    )
    if (earlier.length > 0) {
      sections.push(
        '## 修改记录',
        earlier
          .map((previous) => {
            const date = confirmation(previous)
            return `- ${date === undefined ? '' : `${day(date)} `}${paragraph(previous.label)}`
          })
          .join('\n'),
      )
    }
    files.push({ path: `理解/${title}.md`, text: `${sections.join('\n\n')}\n` })
  }

  for (const { topic, title, notes } of topics.values()) {
    const links = [...notes].map((note) => `- ${wikiLink(note)}`)
    files.push({
      path: `主题/${title}.md`,
      text: `# ${paragraph(topicTitle(topic))}\n\n${links.join('\n')}\n`,
    })
  }
  return { fileName: `${fileStem(spaceName, '空间', 80)}-我的理解.zip`, files }
}
