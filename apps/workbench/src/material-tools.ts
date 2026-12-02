import type { AgentTool } from '@earendil-works/pi-agent-core'
import type { MaterialStore, SearchHit } from './materials.js'

/**
 * Material access as pi AgentTools.
 *
 * The agent searches the current space itself. Every excerpt a tool returns is appended to the answer's shared pool,
 * so the application can still verify each citation after the model writes it. The store stays the only reader of the
 * material log; the model never sees a file path or another space's material.
 */

export interface MaterialTools {
  readonly tools: readonly AgentTool[]
  readonly section: string
}

type SearchParams = { query: string; materialId?: string }

export function materialTools(
  store: MaterialStore,
  actor: string,
  space: string,
  hits: SearchHit[],
): MaterialTools {
  const listed = store.list(actor, space)
  const section = [
    '<materials>',
    ...listed.map(
      (material) =>
        `- id=${material.id} title=${material.title} kind=${material.kind} characters=${material.characters}`,
    ),
    '</materials>',
    '可以用 search_material 继续查这些材料。用户点名文件或摘录不足时，换关键词（包括英文关键词）再查；最多查 6 次。引用编号从 1 开始，不要用 0；不要因为一次检索没找到就说文件读不到。',
  ].join('\n')
  const known = (): Set<string> =>
    new Set(hits.map((hit) => `${hit.material.id}:${hit.chunk.index}`))
  const useful = (): readonly SearchHit[] => hits.filter((hit) => hit.coverage >= 0.2)

  const listTool = {
    name: 'list_materials',
    label: '列出材料',
    description: '列出当前学习空间里的材料，返回 id、标题、类型和字数。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    execute: () =>
      Promise.resolve({
        content: [
          {
            type: 'text' as const,
            text:
              listed.length === 0
                ? '这个空间还没有材料。'
                : listed
                    .map(
                      (material) =>
                        `${material.id}\t${material.title}\t${material.kind}\t${material.characters} 字`,
                    )
                    .join('\n'),
          },
        ],
        details: undefined,
      }),
  } as AgentTool

  const searchTool = {
    name: 'search_material',
    label: '查材料',
    description:
      '在当前空间的材料里搜索。返回带编号的原文摘录，编号可直接用于回答里的引用。materialId 可选，用来限定一份材料。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '要找的内容，可以是中文或英文关键词。' },
        materialId: { type: 'string', description: '只查这份材料；省略时查整个空间。' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    execute: (_id, raw) => {
      const params = raw as SearchParams
      const query = params.query.trim()
      if (query === '') {
        return Promise.resolve({
          content: [{ type: 'text' as const, text: '请给出要查的关键词。' }],
          details: undefined,
          isError: true,
        })
      }
      const found = store
        .search(actor, space, query, 8)
        .filter((hit) => params.materialId === undefined || hit.material.id === params.materialId)
      const seen = known()
      for (const hit of found) {
        const key = `${hit.material.id}:${hit.chunk.index}`
        if (seen.has(key)) continue
        seen.add(key)
        hits.push(hit)
      }
      const usefulHits = useful()
      const excerpts = found.map((hit) => {
        const n = usefulHits.indexOf(hit) + 1
        const where =
          hit.chunk.page === undefined ? `line ${hit.chunk.line}` : `page ${hit.chunk.page}`
        return `<excerpt n="${n}" title="${hit.material.title.replace(/["<>]/g, ' ')}" at="${where}">\n${hit.chunk.text}\n</excerpt>`
      })
      return Promise.resolve({
        content: [
          {
            type: 'text' as const,
            text:
              excerpts.length === 0
                ? `没有找到和“${query}”相关的摘录。换一个词再查。`
                : excerpts.join('\n'),
          },
        ],
        details: undefined,
      })
    },
  } as AgentTool

  return { tools: [listTool, searchTool], section }
}
