import { SimulatedModel } from './simulated-model.js'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CognitiveSession, type SceneLog } from '@episteme/application'
import { startService } from '@episteme/service'
import {
  MaterialStore,
  workbenchProfile,
  workbenchScene,
  type SearchHit,
} from '@mindlink/workbench'
import { describe, expect, it } from 'vitest'
import { rest } from './rest.js'
import { removeDir } from './fs.js'

/**
 * A folder of a whole course arrives as hundreds of uploads in a row. The index is kept current as each one arrives
 * rather than built again, so these hold it to what a fresh build from the log would answer.
 */

const TOPICS = [
  '位置编码',
  '注意力',
  '梯度下降',
  '残差连接',
  '归一化',
  'dropout',
  'embedding',
  'softmax',
]

/** A note of a few paragraphs, its words drawn from the topics so searches meet many notes at once. */
const note = (index: number): string =>
  Array.from({ length: 6 }, (_, paragraph) => {
    const topic = TOPICS[(index + paragraph) % TOPICS.length] ?? ''
    const other = TOPICS[(index * 3 + paragraph) % TOPICS.length] ?? ''
    return `## ${topic} ${paragraph}\n\n第 ${index} 篇讲${topic}和${other}：${topic}让模型更稳定，${other}影响训练。`
  }).join('\n\n')

const QUESTIONS = [
  '位置编码有什么用',
  '注意力和softmax的关系',
  '梯度下降为什么不稳定',
  'dropout 是什么',
]

const shown = (hits: readonly SearchHit[]) =>
  hits.map((hit) => [hit.material.id, hit.chunk.index, hit.score, hit.coverage])

const answers = (store: MaterialStore, space: string) =>
  QUESTIONS.map((question) => shown(store.search('a', space, question)))

const add = (store: MaterialStore, space: string, title: string, text: string) =>
  store.add({ owner: 'a', space, title, parsed: { kind: 'markdown', text }, at: 1 })

describe('many materials in a row', () => {
  it('answers after each upload exactly as a store opened again from the log does', async () => {
    const session = await CognitiveSession.open({ scene: workbenchScene })
    const log = session.sceneLog('materials')
    const store = await MaterialStore.open(log)
    for (let index = 0; index < 80; index += 1) {
      const { duplicate } = await add(store, 's', `第${index}章.md`, note(index % 70))
      expect(duplicate).toBe(index >= 70)
      // Another space's uploads never reach this one's index.
      if (index % 10 === 0) await add(store, 't', `别处${index}.md`, `位置编码在别处 ${index}`)
      if (index % 16 === 0) {
        const fresh = await MaterialStore.open(log)
        expect(answers(store, 's')).toEqual(answers(fresh, 's'))
      }
    }
    const fresh = await MaterialStore.open(log)
    expect(store.list('a', 's')).toHaveLength(70)
    expect(store.list('a', 's')).toEqual(fresh.list('a', 's'))
    expect(answers(store, 's')).toEqual(answers(fresh, 's'))
    expect(answers(store, 's').every((hits) => hits.length > 0)).toBe(true)
    expect(store.search('a', 's', '别处').map((hit) => hit.material.space)).not.toContain('t')

    // Replacing and removing still answer as the log says.
    const [first, second] = store.list('a', 's')
    await store.replace('a', first!.id, {
      kind: 'markdown',
      text: '全新的内容：位置编码不再出现在这里。',
    })
    await store.remove('a', second!.id)
    const after = await MaterialStore.open(log)
    expect(answers(store, 's')).toEqual(answers(after, 's'))
    expect(store.search('a', 's', '第 1 篇').some((hit) => hit.material.id === second!.id)).toBe(
      false,
    )
  })

  it('keeps nothing of an upload whose write failed, and the next ones still answer as the log says', async () => {
    const session = await CognitiveSession.open({ scene: workbenchScene })
    const inner = session.sceneLog('materials')
    let failNext = false
    const log: SceneLog = {
      read: () => inner.read(),
      replace: (bodies) => inner.replace(bodies),
      append: (body) => {
        if (!failNext) return inner.append(body)
        failNext = false
        return Promise.reject(new Error('disk full'))
      },
    }
    const store = await MaterialStore.open(log)
    for (let index = 0; index < 20; index += 1) await add(store, 's', `${index}.md`, note(index))
    store.search('a', 's', '注意力')
    failNext = true
    await expect(add(store, 's', 'lost.md', '这一份只在丢失的笔记里：量子退火。')).rejects.toThrow(
      'disk full',
    )
    for (let index = 20; index < 30; index += 1) await add(store, 's', `${index}.md`, note(index))
    expect(store.list('a', 's').map((material) => material.title)).not.toContain('lost.md')
    expect(store.search('a', 's', '量子退火')).toEqual([])
    const fresh = await MaterialStore.open(log)
    expect(store.list('a', 's')).toEqual(fresh.list('a', 's'))
    expect(answers(store, 's')).toEqual(answers(fresh, 's'))
  })

  it('reads the same list and answers after the service restarts on the same file', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'mindlink-many-'))
    const graph = join(directory, 'graph.db')
    const open = () =>
      startService({ graph, port: 0, profile: workbenchProfile({ model: new SimulatedModel() }) })
    // Closed before its folder is removed, even when the test fails: Windows keeps an open graph's folder.
    let service: Awaited<ReturnType<typeof open>> | undefined
    try {
      service = await open()
      const call = async <R>(path: string, body?: unknown): Promise<R> => {
        const running = service!
        const reply = await rest<R>(running.apiUrl, path, body, running.humanToken)
        expect(reply.status).toBe(200)
        return reply.body
      }
      const { space } = await call<{ space: { id: string } }>('/scene/workbench/spaces', {
        name: '课程',
      })
      const titles = Array.from({ length: 40 }, (_, index) => `第${index + 1}讲.md`)
      for (const [index, title] of titles.entries()) {
        const reply = await call<{ duplicate: boolean; materials: readonly unknown[] }>(
          '/scene/workbench/materials',
          {
            space: space.id,
            fileName: title,
            contentBase64: Buffer.from(note(index)).toString('base64'),
          },
        )
        expect(reply.duplicate).toBe(false)
        expect(reply.materials).toHaveLength(index + 1)
      }
      const listed = async () =>
        (
          await call<{ materials: readonly { title: string; fileName?: string }[] }>(
            `/scene/workbench/materials?space=${space.id}`,
          )
        ).materials
      const before = await listed()
      expect(before.map((material) => material.fileName)).toEqual(titles)
      const asked = await call<Record<string, unknown>>('/scene/workbench/ask', {
        space: space.id,
        question: '位置编码有什么用',
      })
      await service.close()
      service = undefined
      service = await open()
      expect(await listed()).toEqual(before)
      const again = await call<Record<string, unknown>>('/scene/workbench/ask', {
        space: space.id,
        question: '位置编码有什么用',
      })
      const cited = (reply: Record<string, unknown>) =>
        JSON.stringify((reply['answer'] as { citations?: unknown } | undefined)?.citations)
      expect(cited(asked)).toContain('位置编码')
      expect(cited(again)).toEqual(cited(asked))
    } finally {
      await service?.close()
      await removeDir(directory)
    }
  })
})
