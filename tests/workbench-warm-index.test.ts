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
 * After a restart each space's index is built in the background, so the first question need not wait for it. These
 * hold a warmed index to what a search building it on the spot answers, and the warming to staying out of the way.
 */

const TOPICS = ['位置编码', '注意力', '梯度下降', '残差连接', 'dropout', 'embedding', 'softmax']
const note = (index: number): string =>
  Array.from({ length: 8 }, (_, paragraph) => {
    const topic = TOPICS[(index + paragraph) % TOPICS.length] ?? ''
    const other = TOPICS[(index * 3 + paragraph) % TOPICS.length] ?? ''
    return `## ${topic} ${paragraph}\n\n第 ${index} 篇讲${topic}和${other}：${topic}让模型更稳定，${other}影响训练。`.repeat(
      3,
    )
  }).join('\n\n')
const QUESTIONS = [
  '位置编码有什么用',
  '注意力和softmax的关系',
  'dropout 是什么',
  'gradient 梯度下降',
]

const shown = (hits: readonly SearchHit[]) =>
  hits.map((hit) => [hit.material.id, hit.chunk.index, hit.score, hit.coverage])
const answers = (store: MaterialStore, owner: string, space: string) =>
  QUESTIONS.map((question) => shown(store.search(owner, space, question)))
const turn = () => new Promise((resolve) => setImmediate(resolve))

async function filled(): Promise<SceneLog> {
  const session = await CognitiveSession.open({ scene: workbenchScene })
  const log = session.sceneLog('materials')
  const store = await MaterialStore.open(log)
  let at = 0
  for (const [owner, space, count] of [
    ['a', 's', 40],
    ['a', 't', 10],
    ['b', 's', 5],
  ] as const) {
    for (let index = 0; index < count; index += 1) {
      at += 1
      await store.add({
        owner,
        space,
        title: `${space}-${index}.md`,
        parsed: { kind: 'markdown', text: note(index) },
        at,
      })
    }
  }
  return log
}

describe('warming the search index', () => {
  it('answers from a warmed index exactly as from one a search builds', async () => {
    const log = await filled()
    const warmed = await MaterialStore.open(log)
    await warmed.warm('a', ['s', 't'])
    expect(warmed.builds).toBe(2)
    const lazy = await MaterialStore.open(log)
    for (const space of ['s', 't'])
      expect(answers(warmed, 'a', space)).toEqual(answers(lazy, 'a', space))
    expect(warmed.builds).toBe(2)
    // Only the person's own spaces, and only the ones named: another person's stays unbuilt until they search.
    expect(warmed.search('b', 's', '位置编码').every((hit) => hit.material.owner === 'b')).toBe(
      true,
    )
    expect(warmed.builds).toBe(3)
  })

  it('finishes the build under way when a search or an upload of its space arrives, and builds it once', async () => {
    const log = await filled()
    const store = await MaterialStore.open(log, { sliceMs: 0 })
    const warming = store.warm('a', ['s'])
    for (let index = 0; index < 5; index += 1) await turn()
    expect(store.warming).toBe(true)
    expect(store.builds).toBe(1)
    await store.add({
      owner: 'a',
      space: 's',
      title: 'late.md',
      parsed: { kind: 'markdown', text: '后来加的一篇：位置编码和旋转位置编码。' },
      at: 1000,
    })
    const during = answers(store, 'a', 's')
    expect(store.builds).toBe(1)
    await warming
    expect(store.warming).toBe(false)
    expect(store.builds).toBe(1)
    const fresh = await MaterialStore.open(log)
    expect(during).toEqual(answers(fresh, 'a', 's'))
    expect(answers(store, 'a', 's')).toEqual(answers(fresh, 'a', 's'))
  })

  it('leaves a space past the passage budget for its first search', async () => {
    const log = await filled()
    const store = await MaterialStore.open(log, { passages: 60 })
    await store.warm('a', ['s', 't'])
    // `t` (newest, small) fits; `s` would go past the budget.
    expect(store.builds).toBe(1)
    const fresh = await MaterialStore.open(log)
    expect(answers(store, 'a', 's')).toEqual(answers(fresh, 'a', 's'))
  })

  it('is ready before any warming finishes, and answers the same after the restart', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'mindlink-warm-'))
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
        name: '课',
      })
      for (let index = 0; index < 30; index += 1) {
        await call('/scene/workbench/materials', {
          space: space.id,
          fileName: `${index}.md`,
          contentBase64: Buffer.from(note(index)).toString('base64'),
        })
      }
      const ask = () =>
        call<{ answer: { citations: unknown[] } }>('/scene/workbench/ask', {
          space: space.id,
          question: QUESTIONS[0],
        })
      const before = (await ask()).answer.citations
      expect(before.length).toBeGreaterThan(0)
      await service.close()
      service = undefined

      service = await open()
      // The service is up and answering; the index is still to come, and asking for it does not wait for it.
      expect(await call('/scene/workbench/materials/warm')).toMatchObject({ warming: true })
      while ((await call<{ warming: boolean }>('/scene/workbench/materials/warm')).warming)
        await turn()
      expect(await call('/scene/workbench/materials/warm')).toMatchObject({ warming: false })
      expect((await ask()).answer.citations).toEqual(before)
    } finally {
      await service?.close()
      await removeDir(directory)
    }
  })
})
