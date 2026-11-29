import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startService, type EpistemeService } from '@episteme/service'
import {
  parseBlocks,
  SimulatedModel,
  workbenchProfile,
  type ModelClient,
  type Space,
} from '@mindlink/workbench'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { rest as restOf } from './rest.js'

let directory: string
let graph: string
let service: EpistemeService

const start = async (model: ModelClient = new SimulatedModel()): Promise<void> => {
  service = await startService({ graph, port: 0, profile: workbenchProfile({ model }) })
}

const call = <T = Record<string, unknown>>(
  path: string,
  body?: unknown,
  token = service.humanToken,
) =>
  restOf<T & { readonly code?: string; readonly error?: string }>(service.apiUrl, path, body, token)

const scene = '/scene/workbench'

function scripted(initial: string): ModelClient & { text: string; calls: number } {
  const model = {
    name: 'organizer-script',
    simulated: false,
    calls: 0,
    text: initial,
    complete(messages: readonly { readonly role: string; readonly content: string }[]) {
      model.calls += 1
      const system = messages.find((message) => message.role === 'system')?.content ?? ''
      return Promise.resolve({
        text: system.includes('学习对话的组织者') ? model.text : '编造的答案[推断]',
      })
    },
  }
  return model
}

async function newSpace(name = '机器学习'): Promise<Space> {
  return (await call<{ space: Space }>(`${scene}/spaces`, { name })).body.space
}

async function ask(space: string, question: string, thread?: string): Promise<string> {
  const answered = await call<{ thread: string }>(`${scene}/ask`, {
    space,
    question,
    ...(thread === undefined ? {} : { thread }),
  })
  expect(answered.status).toBe(200)
  return answered.body.thread
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'mindlink-organizer-'))
  graph = join(directory, 'graph.db')
})

afterEach(async () => {
  if (service !== undefined) {
    try {
      await service.close()
    } catch {
      // A test that never started a service leaves the previous, already closed one here.
    }
  }
  await rm(directory, { recursive: true, force: true, maxRetries: 5 })
})

function branchingModel(): ModelClient {
  return {
    name: 'branching-script',
    simulated: false,
    complete(messages) {
      const system = messages.find((message) => message.role === 'system')?.content ?? ''
      if (system.includes('判断学习者的新问题')) {
        return Promise.resolve({ text: '{"branch":true,"title":"注意力机制","confidence":0.95}' })
      }
      if (system.includes('学习对话的组织者')) return Promise.resolve({ text: '{}' })
      return Promise.resolve({ text: '编造的答案[推断]' })
    },
  }
}

describe('the conversation organizer', () => {
  it('writes a topic change on a new line before answering', async () => {
    await start(branchingModel())
    const space = await newSpace()
    const first = await ask(space.id, '位置编码有什么用')
    const second = await ask(space.id, '请解释注意力机制', first)
    expect(second).not.toBe(first)

    const threads = await call<{
      sessions: readonly { id: string; parent?: { thread: string; turn: string } }[]
    }>(`${scene}/sessions?space=${space.id}`)
    const branch = threads.body.sessions.find((session) => session.id === second)
    expect(branch?.parent?.thread).toBe(first)

    const original = await call<{ turns: readonly { text: string }[] }>(
      `${scene}/session?thread=${first}`,
    )
    expect(original.body.turns.map((turn) => turn.text)).not.toContain('请解释注意力机制')
  })

  it('keeps only renderable summary blocks', () => {
    const blocks = parseBlocks([
      {
        type: 'table',
        label: '对照',
        columns: ['端到端', 'ADARSI'],
        rows: [
          ['改什么', '策略', '流程'],
          ['反馈', '慢', '可测'],
        ],
      },
      {
        type: 'chart',
        label: '消融',
        rows: [{ label: '仅预训练', value: 4.6, pct: 33 }],
      },
      { type: 'unknown', rows: [] },
    ])
    expect(blocks).toMatchObject([
      { type: 'table', label: '对照', columns: ['端到端', 'ADARSI'] },
      { type: 'chart', label: '消融', rows: [{ label: '仅预训练', value: 4.6, pct: 33 }] },
    ])
  })

  it('opens a branch at a genuine topic change and keeps it idempotent', async () => {
    const model = scripted('{}')
    await start(model)
    const space = await newSpace()
    const questions = [
      '位置编码有什么用',
      '请解释注意力机制',
      '梯度消失怎么处理',
      '番茄炒蛋怎么做',
      '量子纠缠是什么',
      '今天天气如何',
    ]
    let thread = ''
    const turns: string[] = []
    for (const [index, question] of questions.entries()) {
      thread = await ask(space.id, question, index === 0 ? undefined : thread)
      const read = await call<{ turns: readonly { id: string; speaker: string }[] }>(
        `${scene}/session?thread=${thread}`,
      )
      turns.push(read.body.turns.at(-2)?.id ?? '')
    }
    const fork = turns[3]
    expect(fork).toBeTruthy()
    model.text = JSON.stringify({
      topics: [
        {
          title: '模型训练',
          gist: '从位置编码到梯度问题',
          points: [{ text: '梯度消失需要处理', turn: turns[2] }],
        },
      ],
      branches: [{ turn: fork, title: '烹饪', confidence: 0.95 }],
      merges: [],
    })

    const organized = await call<{
      branches: readonly { id: string; turn: string; title: string }[]
    }>(`${scene}/organize`, { space: space.id, thread })
    expect(organized.status).toBe(200)
    expect(organized.body.branches).toMatchObject([{ turn: fork, title: '烹饪' }])

    const sessions = await call<{
      sessions: readonly { id: string; parent?: { thread: string; turn: string } }[]
    }>(`${scene}/sessions?space=${space.id}`)
    const branch = sessions.body.sessions.find((session) => session.parent?.thread === thread)
    expect(branch?.parent).toEqual({ thread, turn: fork })

    const again = await call<{ branches: readonly unknown[] }>(`${scene}/organize`, {
      space: space.id,
      thread,
    })
    expect(again.body.branches).toHaveLength(1)
  })

  it('never forks from words a branch only inherited', async () => {
    const model = scripted('{}')
    await start(model)
    const space = await newSpace()
    const questions = [
      '位置编码有什么用',
      '请解释注意力机制',
      '梯度消失怎么处理',
      '番茄炒蛋怎么做',
      '量子纠缠是什么',
      '今天天气如何',
    ]
    let main = ''
    const turns: string[] = []
    for (const [index, question] of questions.entries()) {
      main = await ask(space.id, question, index === 0 ? undefined : main)
      const read = await call<{ turns: readonly { id: string }[] }>(
        `${scene}/session?thread=${main}`,
      )
      turns.push(read.body.turns.at(-2)?.id ?? '')
    }
    model.text = JSON.stringify({
      topics: [],
      branches: [{ turn: turns[3], title: '烹饪', confidence: 0.95 }],
      merges: [],
    })
    await call(`${scene}/organize`, { space: space.id, thread: main })
    const before = await call<{ sessions: readonly unknown[] }>(
      `${scene}/sessions?space=${space.id}`,
    )
    const branch = before.body.sessions.find(
      (session) => (session as { parent?: unknown }).parent !== undefined,
    ) as { id: string } | undefined
    expect(branch).toBeDefined()

    model.text = JSON.stringify({
      topics: [],
      branches: [{ turn: turns[3], title: '再来一次', confidence: 0.99 }],
      merges: [],
    })
    const onBranch = await call<{
      branches: readonly unknown[]
      topics: readonly unknown[]
    }>(`${scene}/organize`, { space: space.id, thread: branch?.id ?? '' })
    expect(onBranch.body.branches).toEqual([])
    expect(onBranch.body.topics).toEqual([])
    const after = await call<{ sessions: readonly unknown[] }>(
      `${scene}/sessions?space=${space.id}`,
    )
    expect(after.body.sessions).toHaveLength(before.body.sessions.length)
  })

  it('merges a useful branch conclusion back once', async () => {
    const model = scripted('{}')
    await start(model)
    const space = await newSpace()
    const main = await ask(space.id, '位置编码有什么用')
    const first = await call<{ turns: readonly { id: string }[] }>(
      `${scene}/session?thread=${main}`,
    )
    const mainTurn = first.body.turns.at(-2)?.id ?? ''
    for (let index = 0; index < 5; index += 1) {
      await ask(space.id, `追问 ${index}`, main)
    }
    model.text = JSON.stringify({
      topics: [],
      branches: [{ turn: mainTurn, title: '烹饪', confidence: 0.95 }],
      merges: [],
    })
    await call(`${scene}/organize`, { space: space.id, thread: main })
    const sessions = await call<{
      sessions: readonly { id: string; parent?: { thread: string } }[]
    }>(`${scene}/sessions?space=${space.id}`)
    const branch = sessions.body.sessions.find((session) => session.parent?.thread === main)
    expect(branch).toBeDefined()
    await ask(space.id, '鸡蛋怎么炒', branch?.id)
    await ask(space.id, '番茄什么时候下锅', branch?.id)

    model.text = JSON.stringify({
      topics: [],
      branches: [],
      merges: [{ branch: branch?.id, summary: '鸡蛋不要炒老，番茄出汁后回锅。', confidence: 0.95 }],
    })
    const merged = await call<{
      merges: readonly { branch: string; summary: string; turn: string }[]
    }>(`${scene}/organize`, { space: space.id, thread: main })
    expect(merged.body.merges).toMatchObject([
      { branch: branch?.id, summary: '鸡蛋不要炒老，番茄出汁后回锅。' },
    ])

    const parent = await call<{ turns: readonly { text: string }[] }>(
      `${scene}/session?thread=${main}`,
    )
    expect(parent.body.turns.filter((turn) => turn.text.includes('鸡蛋不要炒老'))).toHaveLength(1)

    const again = await call<{ merges: readonly unknown[] }>(`${scene}/organize`, {
      space: space.id,
      thread: main,
    })
    expect(again.body.merges).toHaveLength(1)
    const after = await call<{ turns: readonly { text: string }[] }>(
      `${scene}/session?thread=${main}`,
    )
    expect(after.body.turns.filter((turn) => turn.text.includes('鸡蛋不要炒老'))).toHaveLength(1)
  })

  it('leaves a simulated conversation untouched', async () => {
    await start()
    const space = await newSpace()
    const thread = await ask(space.id, '位置编码有什么用')
    const organized = await call<{
      branches: readonly unknown[]
      merges: readonly unknown[]
    }>(`${scene}/organize`, { space: space.id, thread })
    expect(organized.body.branches).toEqual([])
    expect(organized.body.merges).toEqual([])
  })
})
