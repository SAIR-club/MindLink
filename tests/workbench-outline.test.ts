import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Turn } from '@episteme/application'
import { startService, type EpistemeService } from '@episteme/service'
import {
  planOutline,
  workbenchProfile,
  type ModelClient,
  type OrganizerTopic,
  type Space,
} from '@mindlink/workbench'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { rest as restOf } from './rest.js'

let directory: string
let graph: string
let service: EpistemeService

const start = async (model: ModelClient): Promise<void> => {
  service = await startService({ graph, port: 0, profile: workbenchProfile({ model }) })
}

const call = <T = Record<string, unknown>>(path: string, body?: unknown) =>
  restOf<T & { readonly code?: string; readonly error?: string }>(
    service.apiUrl,
    path,
    body,
    service.humanToken,
  )

const scene = '/scene/workbench'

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
  directory = await mkdtemp(join(tmpdir(), 'mindlink-outline-'))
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

const topic = (id: string, text: string): OrganizerTopic => ({
  id,
  title: '位置编码',
  gist: '位置编码让模型知道顺序',
  points: [{ text, turn: 't1' }],
})

describe('incremental outline planning', () => {
  it('sends only turns after the checkpoint together with the held topics', () => {
    const turns = [
      { id: 't1', thread: 'thr', seq: 1, speaker: 'learner' as const, text: 'a', by: 'p', at: 1 },
      { id: 't2', thread: 'thr', seq: 2, speaker: 'agent' as const, text: 'b', by: 'm', at: 2 },
      { id: 't3', thread: 'thr', seq: 3, speaker: 'learner' as const, text: 'c', by: 'p', at: 3 },
      { id: 't4', thread: 'thr', seq: 4, speaker: 'agent' as const, text: 'd', by: 'm', at: 4 },
    ]
    const held = [topic('topic-a', 'old')]
    const plan = planOutline(turns, { topics: held, upTo: 't2' })
    expect(plan.mode).toBe('incremental')
    expect(plan.mode === 'incremental' && plan.turns.map((turn) => turn.id)).toEqual(['t3', 't4'])
    expect(plan.base).toEqual(held)
  })

  it('rebuilds when the checkpoint is gone, as after a rewind', () => {
    const turns = [
      { id: 't1', thread: 'thr', seq: 1, speaker: 'learner' as const, text: 'a', by: 'p', at: 1 },
      { id: 't4', thread: 'thr', seq: 2, speaker: 'agent' as const, text: 'd', by: 'm', at: 2 },
    ]
    const plan = planOutline(turns, { topics: [topic('topic-a', 'old')], upTo: 't3' })
    expect(plan.mode).toBe('full')
    expect(plan.base).toEqual([])
  })

  it('does nothing when the checkpoint is the latest turn', () => {
    const turns = [
      { id: 't1', thread: 'thr', seq: 1, speaker: 'learner' as const, text: 'a', by: 'p', at: 1 },
      { id: 't2', thread: 'thr', seq: 2, speaker: 'agent' as const, text: 'b', by: 'm', at: 2 },
    ]
    const plan = planOutline(turns, { topics: [topic('topic-a', 'old')], upTo: 't2' })
    expect(plan.mode).toBe('none')
  })

  it('rebuilds rather than sending a very large backlog', () => {
    const turns = Array.from(
      { length: 80 },
      (_, index): Turn => ({
        id: `t${index + 1}`,
        thread: 'thr',
        seq: index + 1,
        speaker: index % 2 === 0 ? 'learner' : 'agent',
        text: `turn ${index}`,
        by: 'p',
        at: index,
      }),
    )
    const plan = planOutline(turns, { topics: [topic('topic-a', 'old')], upTo: 't1' })
    expect(plan.mode).toBe('full')
    expect(plan.mode === 'full' && plan.turns).toHaveLength(60)
  })
})

describe('the conversation outline', () => {
  it('sends new turns only and keeps topic ids stable', async () => {
    const prompts: string[] = []
    let outlineCalls = 0
    const model: ModelClient = {
      name: 'outline-script',
      simulated: false,
      complete(messages) {
        const system = messages.find((message) => message.role === 'system')?.content ?? ''
        const user = messages.find((message) => message.role === 'user')?.content ?? ''
        if (system.includes('判断学习者的新问题')) {
          return Promise.resolve({ text: '{"branch":false,"confidence":0.9}' })
        }
        if (system.includes('学习对话的组织者')) return Promise.resolve({ text: '{}' })
        if (system.includes('把一段学习对话概括成可以扫读的大纲')) {
          prompts.push(user)
          outlineCalls += 1
          const turns = [...user.matchAll(/<turn id="([^"]+)"/g)].map((match) => match[1] ?? '')
          const first = turns[0] ?? ''
          const second = turns[1] ?? first
          if (outlineCalls === 1) {
            return Promise.resolve({
              text: JSON.stringify({
                topics: [
                  {
                    id: 'topic-a',
                    title: '位置编码',
                    gist: '模型需要位置信息',
                    points: [{ text: '位置编码补上了顺序', turn: first }],
                  },
                ],
              }),
            })
          }
          const existing = /<existing topics>([\s\S]*?)<\/existing topics>/.exec(user)?.[1]
          const heldId = (JSON.parse(existing ?? '[]') as readonly { id?: string }[])[0]?.id
          return Promise.resolve({
            text: JSON.stringify({
              topics: [
                {
                  id: heldId ?? 'new',
                  title: '位置编码',
                  gist: '模型需要位置信息',
                  points: [
                    { text: '位置编码补上了顺序', turn: first },
                    { text: '不同频率编码不同距离', turn: second },
                  ],
                },
              ],
            }),
          })
        }
        return Promise.resolve({ text: '编造的答案[推断]' })
      },
    }
    await start(model)
    const space = await newSpace()
    const thread = await ask(space.id, '位置编码有什么用')
    await ask(space.id, '为什么需要它', thread)
    await ask(space.id, '具体怎么算', thread)
    const firstOutline = await call<{ topics: readonly OrganizerTopic[] }>(`${scene}/outline`, {
      space: space.id,
      thread,
    })
    const firstId = firstOutline.body.topics[0]?.id
    expect(firstId).toMatch(/^topic-/)
    expect(prompts[0]).toContain('<conversation>')

    await ask(space.id, '不同频率有什么作用', thread)
    const secondOutline = await call<{ topics: readonly OrganizerTopic[] }>(`${scene}/outline`, {
      space: space.id,
      thread,
    })
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('<existing topics>')
    expect(prompts[1]).toContain(firstId ?? '')
    expect(prompts[1]).toContain('不同频率有什么作用')
    expect(prompts[1]).not.toContain('位置编码有什么用')
    expect(secondOutline.body.topics[0]?.id).toBe(firstId)

    const before = outlineCalls
    await call(`${scene}/outline`, { space: space.id, thread })
    expect(outlineCalls).toBe(before)
  })
})
