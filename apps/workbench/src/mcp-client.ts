/**
 * A small wrapper around pi-mcp for the HTTP MCP servers a person adds in the page.
 *
 * The client keeps one session per address for the lifetime of the service, follows paginated tool lists, forwards
 * progress notifications, and turns a tool result into the content blocks pi-agent-core hands to a model. The
 * workbench never starts a process or opens a socket on its own; a server is reached only at the address the person
 * gave.
 */

import {
  McpClient,
  StreamableHttpTransport,
  normalizeMcpInputSchema,
  toLlmContent,
  type CallToolResult,
  type LlmContent,
  type ProgressNotification,
  type Tool,
} from '@earendil-works/pi-mcp'

export interface McpServerConfig {
  readonly id: string
  readonly url: string
  readonly enabled: boolean
}

export interface McpToolDescription {
  readonly name: string
  readonly title?: string
  readonly description?: string
  readonly inputSchema: Record<string, unknown>
}

export interface McpToolResult {
  readonly content: readonly LlmContent[]
  readonly structuredContent?: unknown
  readonly isError: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Reads one server from the page's stored shape. */
export function parseServer(input: unknown): McpServerConfig {
  if (!isRecord(input)) throw new Error('请填写 MCP 服务地址。')
  const url = typeof input['url'] === 'string' ? input['url'].trim() : ''
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('服务地址要以 http:// 或 https:// 开头。')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('服务地址要以 http:// 或 https:// 开头。')
  }
  const id =
    typeof input['id'] === 'string' && input['id'].trim() !== ''
      ? input['id'].trim().slice(0, 64)
      : `${parsed.hostname}-${parsed.port || (parsed.protocol === 'https:' ? '443' : '80')}`
  return { id, url: parsed.toString(), enabled: input['enabled'] !== false }
}

const clients = new Map<string, Promise<McpClient>>()

function open(address: string): Promise<McpClient> {
  const existing = clients.get(address)
  if (existing !== undefined) return existing
  const client = new McpClient({ name: 'mindlink-workbench', version: '1.0.0' })
  const connected = client
    .connect(
      new StreamableHttpTransport({
        url: address,
        // The workbench calls tools; it does not need the server's unsolicited notifications stream.
        openGetStream: false,
      }),
    )
    .then(() => {
      client.onClose(() => clients.delete(address))
      return client
    })
    .catch((error: unknown) => {
      clients.delete(address)
      throw error
    })
  clients.set(address, connected)
  return connected
}

async function clientFor(address: string): Promise<McpClient> {
  return open(address)
}

export async function listTools(address: string): Promise<readonly McpToolDescription[]> {
  const client = await clientFor(address)
  const tools: Tool[] = await client.listTools()
  return tools.map((tool) => ({
    name: tool.name,
    ...(tool.title === undefined ? {} : { title: tool.title }),
    ...(tool.description === undefined ? {} : { description: tool.description }),
    inputSchema: normalizeMcpInputSchema(tool.inputSchema),
  }))
}

export async function callTool(
  address: string,
  name: string,
  args: Record<string, unknown>,
  options?: {
    readonly signal?: AbortSignal
    readonly onProgress?: (progress: ProgressNotification) => void
  },
): Promise<McpToolResult> {
  const client = await clientFor(address)
  const result: CallToolResult = await client.callTool(name, args, {
    ...(options?.signal === undefined ? {} : { signal: options.signal }),
    ...(options?.onProgress === undefined ? {} : { onProgress: options.onProgress }),
  })
  return {
    content: toLlmContent(result),
    ...(result.structuredContent === undefined
      ? {}
      : { structuredContent: result.structuredContent }),
    isError: result.isError === true,
  }
}

/** Closes every open session. Called when the service stops, so no socket outlives it. */
export async function closeMcpClients(): Promise<void> {
  const open = [...clients.values()]
  clients.clear()
  await Promise.allSettled(open.map((client) => client.then((found) => found.close())))
}
