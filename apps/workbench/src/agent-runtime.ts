/**
 * What the answering agent is allowed to use, and where the page's choices are kept.
 *
 * The workbench keeps its own graph append-only. A rewind is therefore a marker beside the graph: turns after the
 * chosen one stay in the record but are no longer shown or read, just as a closed chapter stays in a book.
 */

import type { AgentTool } from '@earendil-works/pi-agent-core'
import { createMcpToolName } from '@earendil-works/pi-mcp'
import type { SceneLog } from '@episteme/application'
import type { Library } from './blocks.js'
import { callTool, listTools, parseServer, type McpServerConfig } from './mcp-client.js'

export const MCP_LOG = 'agent-mcp-servers'
export const SKILL_LOG = 'agent-skills'
export const REWIND_LOG = 'agent-rewinds'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

async function lines(log: SceneLog): Promise<readonly string[]> {
  return log.read()
}

async function writeLines(log: SceneLog, bodies: readonly string[]): Promise<void> {
  await log.replace(bodies)
}

export async function mcpServers(log: SceneLog): Promise<readonly McpServerConfig[]> {
  const found: McpServerConfig[] = []
  for (const body of await lines(log)) {
    try {
      const parsed: unknown = JSON.parse(body)
      if (isRecord(parsed) && typeof parsed['url'] === 'string') {
        found.push(parseServer(parsed))
      }
    } catch {
      // A damaged line is skipped rather than hiding the servers that still work.
    }
  }
  return found
}

export async function saveMcpServers(
  log: SceneLog,
  input: readonly unknown[],
): Promise<readonly McpServerConfig[]> {
  const parsed = input.map(parseServer)
  const seen = new Set<string>()
  const unique = parsed.filter((server) => {
    if (seen.has(server.id)) return false
    seen.add(server.id)
    return true
  })
  await writeLines(
    log,
    unique.map((server) => JSON.stringify(server)),
  )
  return unique
}

export async function enabledSkills(log: SceneLog): Promise<readonly string[]> {
  const found = new Set<string>()
  for (const body of await lines(log)) {
    try {
      const parsed: unknown = JSON.parse(body)
      if (Array.isArray(parsed)) {
        for (const id of parsed) if (typeof id === 'string') found.add(id)
      } else if (isRecord(parsed)) {
        const ids = parsed['ids']
        if (Array.isArray(ids)) {
          for (const id of ids) if (typeof id === 'string') found.add(id)
        }
      }
    } catch {
      // A damaged line is skipped.
    }
  }
  return [...found]
}

export async function saveSkills(
  log: SceneLog,
  ids: readonly unknown[],
): Promise<readonly string[]> {
  const kept = ids.filter((id): id is string => typeof id === 'string' && id.length <= 80)
  await writeLines(log, [JSON.stringify([...new Set(kept)])])
  return [...new Set(kept)]
}

export interface RewindPoint {
  /** The turn the person chose to return to. */
  readonly turn: string
  /** The turns after it, hidden from the page and from later answers. */
  readonly hidden: readonly string[]
}

export async function rewindPoint(log: SceneLog, thread: string): Promise<RewindPoint | undefined> {
  let found: RewindPoint | undefined
  for (const body of await lines(log)) {
    try {
      const parsed: unknown = JSON.parse(body)
      if (isRecord(parsed) && parsed['thread'] === thread && typeof parsed['turn'] === 'string') {
        found = {
          turn: parsed['turn'],
          hidden: Array.isArray(parsed['hidden'])
            ? parsed['hidden'].filter((id): id is string => typeof id === 'string')
            : [],
        }
      }
    } catch {
      // A damaged line is skipped.
    }
  }
  return found
}

export async function saveRewind(
  log: SceneLog,
  thread: string,
  turn: string,
  hidden: readonly string[],
): Promise<RewindPoint> {
  const kept: string[] = []
  for (const body of await lines(log)) {
    try {
      const parsed: unknown = JSON.parse(body)
      if (isRecord(parsed) && parsed['thread'] === thread && typeof parsed['turn'] === 'string')
        continue
      kept.push(body)
    } catch {
      kept.push(body)
    }
  }
  const point = { thread, turn, hidden: [...hidden] }
  kept.push(JSON.stringify(point))
  await writeLines(log, kept.slice(-200))
  return point
}

export async function clearRewind(log: SceneLog, thread: string): Promise<void> {
  const kept: string[] = []
  for (const body of await lines(log)) {
    try {
      const parsed: unknown = JSON.parse(body)
      if (isRecord(parsed) && parsed['thread'] === thread && typeof parsed['turn'] === 'string')
        continue
      kept.push(body)
    } catch {
      kept.push(body)
    }
  }
  await writeLines(log, kept.slice(-200))
}

export interface SkillView {
  readonly id: string
  readonly title: string
  readonly instruction?: string
  readonly enabled: boolean
}

export const skillsOf = (library: Library, enabled: readonly string[]): readonly SkillView[] => {
  const chosen = new Set(enabled)
  return library.blocks.map((block) => ({
    id: block.id,
    title: block.title,
    ...(block.instruction === undefined ? {} : { instruction: block.instruction }),
    enabled: chosen.has(block.id),
  }))
}

/** pi reads skills from a named section of the system message. */
export function skillsSection(library: Library, enabled: readonly string[]): string | undefined {
  const chosen = skillsOf(library, enabled).filter((skill) => skill.enabled && skill.instruction)
  if (chosen.length === 0) return undefined
  return `<skills>\n${chosen
    .map((skill) => `- ${skill.title}（${skill.id}）：${skill.instruction}`)
    .join('\n')}\n</skills>`
}

export interface ToolView {
  readonly server: string
  readonly name: string
  readonly title?: string
  readonly description?: string
}

/** Loads each enabled server's tools and turns them into tools pi can call. */
export async function agentTools(
  servers: readonly McpServerConfig[],
): Promise<{ readonly tools: readonly AgentTool[]; readonly listed: readonly ToolView[] }> {
  const tools: AgentTool[] = []
  const listed: ToolView[] = []
  const used = new Set<string>()
  for (const server of servers.filter((item) => item.enabled)) {
    let available
    try {
      available = await listTools(server.url)
    } catch {
      continue
    }
    for (const tool of available) {
      listed.push({
        server: server.id,
        name: tool.name,
        ...(tool.title === undefined ? {} : { title: tool.title }),
        ...(tool.description === undefined ? {} : { description: tool.description }),
      })
      const name = createMcpToolName(server.id, tool.name, (candidate) => used.has(candidate))
      used.add(name)
      tools.push({
        name,
        label: `${server.id} · ${tool.name}`,
        description: tool.description ?? `${server.id} 上的 ${tool.name}`,
        parameters: tool.inputSchema,
        execute: async (_id, params, signal, onUpdate) => {
          try {
            const result = await callTool(
              server.url,
              tool.name,
              params as Record<string, unknown>,
              {
                ...(signal === undefined ? {} : { signal }),
                onProgress: (progress) => {
                  const text =
                    progress.message ??
                    `${progress.progress}${progress.total === undefined ? '' : `/${progress.total}`}`
                  onUpdate?.({
                    content: [{ type: 'text' as const, text }],
                    details: undefined,
                  })
                },
              },
            )
            return {
              content: result.content,
              details: undefined,
              isError: result.isError,
            }
          } catch (error) {
            return {
              content: [{ type: 'text' as const, text: (error as Error).message }],
              details: undefined,
              isError: true,
            }
          }
        },
      } as AgentTool)
    }
  }
  return { tools, listed }
}
