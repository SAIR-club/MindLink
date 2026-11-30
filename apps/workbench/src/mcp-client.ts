/**
 * A small client for HTTP MCP servers. The workbench's own MCP endpoint already speaks this protocol; this side of
 * the connection lets the answering agent use tools from servers the person adds in the page.
 *
 * Only streamable HTTP is supported. A person adds the address explicitly, so the workbench never starts a process
 * or opens a socket on its own.
 */

export interface McpServerConfig {
  readonly id: string
  readonly url: string
  readonly enabled: boolean
}

export interface McpToolDescription {
  readonly name: string
  readonly description?: string
  readonly inputSchema?: object
}

interface RpcResponse {
  readonly id?: number
  readonly result?: unknown
  readonly error?: { readonly code?: number; readonly message?: string }
}

const PROTOCOL = '2025-06-18'

/** A server keeps its MCP session per address for the lifetime of the service. */
const sessions = new Map<string, string>()

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Reads a JSON-RPC answer from either a JSON body or a stream of `data:` events. */
function messagesOf(body: string, contentType: string): RpcResponse[] {
  if (!contentType.includes('text/event-stream')) {
    const parsed: unknown = JSON.parse(body)
    return Array.isArray(parsed) ? (parsed as RpcResponse[]) : [parsed as RpcResponse]
  }
  const found: RpcResponse[] = []
  for (const event of body.split(/\r?\n\r?\n/)) {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n')
    if (data === '') continue
    const parsed: unknown = JSON.parse(data)
    for (const item of Array.isArray(parsed) ? parsed : [parsed]) found.push(item as RpcResponse)
  }
  return found
}

async function send(address: string, message: object): Promise<RpcResponse | undefined> {
  const session = sessions.get(address)
  const response = await fetch(address, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(session === undefined ? {} : { 'mcp-session-id': session }),
    },
    body: JSON.stringify(message),
    signal: AbortSignal.timeout(60_000),
  })
  const kept = response.headers.get('mcp-session-id')
  if (kept !== null) sessions.set(address, kept)
  const body = await response.text()
  if (body.trim() === '') {
    if (!response.ok) throw new Error(`MCP 服务返回 HTTP ${response.status}`)
    return undefined
  }
  const answers = messagesOf(body, response.headers.get('content-type') ?? '')
  const answer = answers.find((item) => 'result' in item || 'error' in item)
  if (answer?.error !== undefined) {
    throw new Error(answer.error.message ?? `MCP 服务返回错误 ${answer.error.code ?? ''}`)
  }
  return answer
}

/** Opens the session once, so later tool calls need no handshake. */
async function ensureSession(address: string): Promise<void> {
  if (sessions.has(address)) return
  const answer = await send(address, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: PROTOCOL,
      capabilities: {},
      clientInfo: { name: 'mindlink-workbench', version: '1.0.0' },
    },
  })
  if (answer === undefined) throw new Error('MCP 服务没有回应初始化请求。')
  await send(address, { jsonrpc: '2.0', method: 'notifications/initialized' })
}

export async function listTools(address: string): Promise<readonly McpToolDescription[]> {
  await ensureSession(address)
  const tools: McpToolDescription[] = []
  let cursor: string | undefined
  for (let page = 0; page < 20; page += 1) {
    const answer = await send(address, {
      jsonrpc: '2.0',
      id: 2 + page,
      method: 'tools/list',
      params: cursor === undefined ? {} : { cursor },
    })
    const result = answer?.result
    if (!isRecord(result) || !Array.isArray(result['tools'])) break
    for (const item of result['tools']) {
      if (!isRecord(item) || typeof item['name'] !== 'string') continue
      tools.push({
        name: item['name'],
        ...(typeof item['description'] === 'string' ? { description: item['description'] } : {}),
        ...(isRecord(item['inputSchema']) ? { inputSchema: item['inputSchema'] } : {}),
      })
    }
    cursor = typeof result['nextCursor'] === 'string' ? result['nextCursor'] : undefined
    if (cursor === undefined) break
  }
  return tools
}

export async function callTool(
  address: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ readonly text: string; readonly isError: boolean }> {
  await ensureSession(address)
  const answer = await send(address, {
    jsonrpc: '2.0',
    id: Date.now(),
    method: 'tools/call',
    params: { name, arguments: args },
  })
  const result = answer?.result
  if (!isRecord(result)) return { text: '工具没有返回结果。', isError: true }
  const parts = Array.isArray(result['content']) ? result['content'] : []
  const text = parts
    .filter(isRecord)
    .filter((part) => part['type'] === 'text' && typeof part['text'] === 'string')
    .map((part) => String(part['text']))
    .join('\n')
  return {
    text: text === '' ? JSON.stringify(result) : text,
    isError: result['isError'] === true,
  }
}

/** Addresses come from the page. Keep the same shape the workbench's own MCP routes enforce. */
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
