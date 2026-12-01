import { SimulatedModel } from './simulated-model.js'
import { createServer, type Server } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startService, type EpistemeService } from '@episteme/service'
import { workbenchProfile, type ModelClient } from '@mindlink/workbench'
import { answerFrom } from '../apps/workbench/src/answer.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  agentTools,
  enabledSkills,
  rewindPoint,
  saveRewind,
  saveSkills,
} from '../apps/workbench/src/agent-runtime.js'
import type { SceneLog } from '@episteme/application'
import { rest } from './rest.js'

function fakeLog(): SceneLog {
  const lines: string[] = []
  return {
    read: () => Promise.resolve([...lines]),
    append: (body) => {
      lines.push(body)
      return Promise.resolve()
    },
    replace: (bodies) => {
      lines.splice(0, lines.length, ...bodies)
      return Promise.resolve()
    },
  }
}

describe('the agent runtime', () => {
  it('keeps one rewind point per thread and can clear it', async () => {
    const log = fakeLog()
    await saveRewind(log, 'thread-a', 'turn-2', ['turn-3', 'turn-4'])
    await saveRewind(log, 'thread-b', 'turn-1', ['turn-2'])
    expect(await rewindPoint(log, 'thread-a')).toEqual({
      turn: 'turn-2',
      hidden: ['turn-3', 'turn-4'],
    })
    await saveRewind(log, 'thread-a', 'turn-1', ['turn-2', 'turn-3', 'turn-4'])
    expect((await rewindPoint(log, 'thread-a'))?.turn).toBe('turn-1')
    expect((await rewindPoint(log, 'thread-b'))?.turn).toBe('turn-1')
  })

  it('hands enabled tools to the model', async () => {
    let seen = -1
    const spy: ModelClient = {
      name: 'spy',
      simulated: false,
      complete(_messages, options) {
        seen = options?.tools?.length ?? 0
        return Promise.resolve({ text: 'ok' })
      },
    }
    const tool = {
      name: 'echo',
      label: 'Echo',
      description: 'Repeat',
      parameters: { type: 'object', properties: {} },
      execute: () =>
        Promise.resolve({ content: [{ type: 'text' as const, text: 'ok' }], details: {} }),
    }
    await answerFrom({ question: 'hi', hits: [], history: [], model: spy, tools: [tool] as never })
    expect(seen).toBe(1)
  })

  it('saves one set of enabled skills', async () => {
    const log = fakeLog()
    await saveSkills(log, ['overview', 'explain', 'overview'])
    expect(await enabledSkills(log)).toEqual(['overview', 'explain'])
    await saveSkills(log, [])
    expect(await enabledSkills(log)).toEqual([])
  })

  it('lists and calls tools on an HTTP MCP server', async () => {
    const calls: string[] = []
    const server: Server = createServer((request, response) => {
      let body = ''
      request.on('data', (chunk) => {
        body += String(chunk)
      })
      request.on('end', () => {
        const message = JSON.parse(body) as { method: string; id?: number; params?: unknown }
        const reply =
          message.method === 'initialize'
            ? {
                jsonrpc: '2.0',
                id: message.id,
                result: {
                  protocolVersion: '2025-06-18',
                  capabilities: { tools: {} },
                  serverInfo: { name: 'test-server', version: '1.0.0' },
                },
              }
            : message.method === 'tools/list'
              ? {
                  jsonrpc: '2.0',
                  id: message.id,
                  result: {
                    tools: [
                      {
                        name: 'echo',
                        description: 'Repeat the text',
                        inputSchema: {
                          type: 'object',
                          properties: { text: { type: 'string' } },
                          required: ['text'],
                        },
                      },
                    ],
                  },
                }
              : message.method === 'tools/call'
                ? {
                    jsonrpc: '2.0',
                    id: message.id,
                    result: {
                      content: [
                        {
                          type: 'text',
                          text: String(
                            (message.params as { arguments: { text: string } }).arguments.text,
                          ),
                        },
                      ],
                    },
                  }
                : undefined
        response.setHeader('content-type', 'application/json')
        response.end(JSON.stringify(reply ?? {}))
        calls.push(message.method)
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('no test port')
    const url = `http://127.0.0.1:${address.port}/mcp`
    try {
      const built = await agentTools([{ id: 'local', url, enabled: true }])
      expect(built.listed).toMatchObject([{ server: 'local', name: 'echo' }])
      expect(built.tools).toHaveLength(1)
      const result = await built.tools[0]!.execute('call-1', { text: 'hello' })
      expect(result.content).toEqual([{ type: 'text', text: 'hello' }])
      expect(calls).toContain('tools/call')
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error === undefined ? resolve() : reject(error))),
      )
    }
  })
})

let directory: string
let service: EpistemeService | undefined

const call = (path: string, body?: unknown) =>
  rest(service!.url, `/api/v1/scene/workbench${path}`, body, service!.humanToken)

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'mindlink-agent-'))
  service = await startService({
    graph: join(directory, 'graph.db'),
    port: 0,
    profile: workbenchProfile({ model: new SimulatedModel() }),
  })
})

afterEach(async () => {
  await service?.close()
  service = undefined
  await rm(directory, { recursive: true, force: true, maxRetries: 5 })
})

describe('rewind in the workbench', () => {
  it('hides the turns after the chosen one and can restore them', async () => {
    const space = ((await call('/spaces', { name: '课程' })).body['space'] as { id: string }).id
    const first = await call('/ask', { space, question: '第一个问题' })
    const thread = first.body['thread'] as string
    const firstTurn = first.body['turn'] as string
    await call('/ask', { space, thread, question: '第二个问题' })

    const shown = await call(`/session?thread=${thread}`)
    expect((shown.body['turns'] as unknown[]).length).toBeGreaterThan(2)

    const rewound = await call('/rewind', { space, thread, turn: firstTurn })
    expect(rewound.status).toBe(200)
    const after = await call(`/session?thread=${thread}`)
    expect(after.body['rewound']).toBe(firstTurn)
    expect(after.body['turns']).toHaveLength(1)

    const restored = await call('/rewind/clear', { space, thread })
    expect(restored.status).toBe(200)
    const full = await call(`/session?thread=${thread}`)
    expect(full.body['rewound']).toBeUndefined()
    expect((full.body['turns'] as unknown[]).length).toBeGreaterThan(2)
  })
})

describe('agent setup in the workbench', () => {
  it('reads and saves enabled skills', async () => {
    const before = await call('/agent')
    expect(before.status).toBe(200)
    const first = (before.body['skills'] as { id: string }[])[0]!.id
    const saved = await call('/agent/skills', { ids: [first] })
    expect(saved.status).toBe(200)
    const skills = saved.body['skills'] as { id: string; enabled: boolean }[]
    expect(skills.find((skill) => skill.id === first)).toMatchObject({ enabled: true })
    expect(skills.filter((skill) => skill.enabled)).toHaveLength(1)
  })
})
