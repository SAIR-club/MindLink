import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CognitiveSession, type SceneLog } from '@episteme/application'
import { MaterialStore, workbenchScene, type SearchHit } from '@mindlink/workbench'
import { afterEach, describe, expect, it } from 'vitest'
import { removeDir } from './fs.js'

/**
 * A large library is indexed once and read back after a restart. These hold an index read back, with or without
 * material added since, to what a fresh build answers, and a removed material to leaving no kept index behind.
 */

const TOPICS = ['位置编码', '注意力', '梯度下降', '残差连接', 'dropout', 'embedding', 'softmax']
const note = (index: number): string =>
  Array.from({ length: 6 }, (_, paragraph) => {
    const topic = TOPICS[(index + paragraph) % TOPICS.length] ?? ''
    const other = TOPICS[(index * 3 + paragraph) % TOPICS.length] ?? ''
    return `## ${topic} ${paragraph}\n\n第 ${index} 篇讲${topic}和${other}：${topic}让模型更稳定，${other}影响训练。`
  }).join('\n\n')
const QUESTIONS = [
  '位置编码有什么用',
  '注意力和softmax的关系',
  'dropout 是什么',
  'gradient 梯度下降',
]

const shown = (hits: readonly SearchHit[]) =>
  hits.map((hit) => [hit.material.id, hit.chunk.index, hit.score, hit.coverage])
const answers = (store: MaterialStore, space = 's') =>
  QUESTIONS.map((question) => shown(store.search('a', space, question)))
const add = (store: MaterialStore, index: number, space = 's') =>
  store.add({
    owner: 'a',
    space,
    title: `${space}-${index}.md`,
    parsed: { kind: 'markdown', text: note(index) },
    at: index,
  })

let directories: string[] = []
afterEach(async () => {
  await Promise.all(directories.map((path) => removeDir(path)))
  directories = []
})

async function setUp(): Promise<{ log: SceneLog; indexes: string }> {
  const directory = await mkdtemp(join(tmpdir(), 'mindlink-kept-'))
  directories.push(directory)
  const session = await CognitiveSession.open({ scene: workbenchScene })
  return { log: session.sceneLog('materials'), indexes: join(directory, 'graph.db.search') }
}

/** The files kept, once every write under way has finished. */
async function keptFiles(indexes: string, count: number): Promise<string[]> {
  for (let tries = 0; tries < 200; tries += 1) {
    const files = await readdir(indexes).catch(() => [])
    if (files.length === count && files.every((file) => file.endsWith('.json'))) return files
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return readdir(indexes).catch(() => [])
}

describe('keeping the search index between starts', () => {
  it('reads a kept index back and answers exactly as a fresh build', async () => {
    const { log, indexes } = await setUp()
    const store = await MaterialStore.open(log, { indexes, keepAfterMs: 0 })
    for (let index = 0; index < 12; index += 1) await add(store, index)
    await add(store, 0, 't')
    expect(await keptFiles(indexes, 2)).toHaveLength(2)

    const again = await MaterialStore.open(log, { indexes })
    const fresh = await MaterialStore.open(log)
    expect(answers(again)).toEqual(answers(fresh))
    expect(again.builds).toBe(0)
    expect(again.reads).toBe(1)
    expect(again.list('a', 's')).toEqual(fresh.list('a', 's'))
  })

  it('adds what arrived after the index was kept', async () => {
    const { log, indexes } = await setUp()
    const store = await MaterialStore.open(log, { indexes, keepAfterMs: 60_000 })
    for (let index = 0; index < 8; index += 1) await add(store, index)
    const kept = await MaterialStore.open(log, { indexes, keepAfterMs: 0 })
    kept.search('a', 's', '位置编码')
    await keptFiles(indexes, 1)
    // Two more arrive in a run that is stopped before it keeps the index again.
    await add(store, 8)
    await add(store, 9)

    const again = await MaterialStore.open(log, { indexes })
    const fresh = await MaterialStore.open(log)
    expect(answers(again)).toEqual(answers(fresh))
    expect(again.builds).toBe(0)
    expect(again.reads).toBe(1)
  })

  it('warms from a kept index', async () => {
    const { log, indexes } = await setUp()
    const store = await MaterialStore.open(log, { indexes, keepAfterMs: 0 })
    for (let index = 0; index < 8; index += 1) await add(store, index)
    await keptFiles(indexes, 1)
    const warmed = await MaterialStore.open(log, { indexes })
    await warmed.warm('a', ['s'])
    expect(warmed.reads).toBe(1)
    expect(warmed.builds).toBe(0)
    expect(answers(warmed)).toEqual(answers(await MaterialStore.open(log)))
  })

  it('deletes the kept index of a space whose material is removed or replaced', async () => {
    const { log, indexes } = await setUp()
    const store = await MaterialStore.open(log, { indexes, keepAfterMs: 0 })
    const ids: string[] = []
    for (let index = 0; index < 4; index += 1) ids.push((await add(store, index)).material.id)
    await keptFiles(indexes, 1)
    expect(await store.remove('a', ids[1] ?? '')).toBe(true)
    expect(await readdir(indexes)).toEqual([])
    expect(JSON.stringify(answers(store))).not.toContain(ids[1])

    store.search('a', 's', '位置编码')
    await keptFiles(indexes, 1)
    await store.replace('a', ids[2] ?? '', { kind: 'markdown', text: '换成了别的内容：注意力。' })
    expect(await readdir(indexes)).toEqual([])
    const again = await MaterialStore.open(log, { indexes })
    expect(answers(again)).toEqual(answers(await MaterialStore.open(log)))
    expect(again.builds).toBe(1)
  })

  it('writes an index still waiting to be kept when asked to before stopping', async () => {
    const { log, indexes } = await setUp()
    const store = await MaterialStore.open(log, { indexes, keepAfterMs: 60_000 })
    expect(await store.flush()).toBe(true)
    for (let index = 0; index < 8; index += 1) await add(store, index)
    store.search('a', 's', '位置编码')
    await add(store, 8)
    // Stopped long before the space went quiet: nothing was written yet.
    expect(await readdir(indexes).catch(() => [])).toEqual([])
    expect(await store.flush(2_000)).toBe(true)
    expect(await readdir(indexes)).toHaveLength(1)

    const again = await MaterialStore.open(log, { indexes })
    expect(answers(again)).toEqual(answers(await MaterialStore.open(log)))
    expect(again.builds).toBe(0)
    expect(again.reads).toBe(1)
  })

  it('builds again over a kept index it cannot use', async () => {
    const { log, indexes } = await setUp()
    const store = await MaterialStore.open(log, { indexes, keepAfterMs: 0 })
    for (let index = 0; index < 4; index += 1) await add(store, index)
    const [file] = await keptFiles(indexes, 1)
    const path = join(indexes, file ?? '')
    const body = await readFile(path, 'utf8')
    const header = JSON.parse(body.slice(0, body.indexOf('\n'))) as Record<string, unknown>
    await writeFile(
      path,
      `${JSON.stringify({ ...header, madeBy: 'another build' })}\n${body.slice(body.indexOf('\n') + 1)}`,
    )
    const other = await MaterialStore.open(log, { indexes })
    expect(answers(other)).toEqual(answers(await MaterialStore.open(log)))
    expect(other.builds).toBe(1)
    expect(other.reads).toBe(0)

    await writeFile(path, 'not an index')
    const broken = await MaterialStore.open(log, { indexes })
    expect(answers(broken)).toEqual(answers(await MaterialStore.open(log)))
    expect(broken.builds).toBe(1)
  })

  it('builds again, and keeps anew, over a kept index whose body loads but fails in use', async () => {
    const { log, indexes } = await setUp()
    const store = await MaterialStore.open(log, { indexes, keepAfterMs: 0 })
    for (let index = 0; index < 4; index += 1) await add(store, index)
    const [file] = await keptFiles(indexes, 1)
    const path = join(indexes, file ?? '')
    const body = await readFile(path, 'utf8')
    const header = body.slice(0, body.indexOf('\n'))
    const kept = JSON.parse(body.slice(body.indexOf('\n') + 1)) as Record<string, unknown>
    const fresh = answers(await MaterialStore.open(log))
    for (const damaged of [
      { ...kept, fieldLength: {} },
      { ...kept, averageFieldLength: null },
    ]) {
      // The header still matches; the body was edited past what it can tell.
      await writeFile(path, `${header}\n${JSON.stringify(damaged)}`)
      const again = await MaterialStore.open(log, { indexes, keepAfterMs: 0 })
      expect(answers(again)).toEqual(fresh)
      expect(again.reads).toBe(1)
      expect(again.builds).toBe(1)
      expect(again.rarity('a', 's')('位置编码')).toBe(
        (await MaterialStore.open(log)).rarity('a', 's')('位置编码'),
      )
      // The bad file went, and the rebuilt index was kept in its place.
      expect(await again.flush(2_000)).toBe(true)
      await keptFiles(indexes, 1)
      const next = await MaterialStore.open(log, { indexes })
      expect(answers(next)).toEqual(fresh)
      expect(next.builds).toBe(0)
      expect(next.reads).toBe(1)
    }
  })

  it('says a write it was asked to finish before stopping failed, rather than that it was written', async () => {
    const { log, indexes } = await setUp()
    // A file where the folder of indexes would be made: no index can be written under it.
    await writeFile(indexes, 'not a folder')
    const store = await MaterialStore.open(log, {
      indexes: join(indexes, 'inside'),
      keepAfterMs: 60_000,
    })
    for (let index = 0; index < 2; index += 1) await add(store, index)
    store.search('a', 's', '位置编码')
    expect(await store.flush(2_000)).toBe(false)
  })

  // Windows ignores the mode, and CI's Linux runners are what check it.
  it.skipIf(process.platform === 'win32')(
    'keeps an index only its owner can read, as the graph is',
    async () => {
      const { log, indexes } = await setUp()
      const store = await MaterialStore.open(log, { indexes, keepAfterMs: 0 })
      for (let index = 0; index < 4; index += 1) await add(store, index)
      const [file] = await keptFiles(indexes, 1)
      expect((await stat(indexes)).mode & 0o077).toBe(0)
      expect((await stat(join(indexes, file ?? ''))).mode & 0o077).toBe(0)
    },
  )

  it('finds nothing of another space through a kept index that names its passages', async () => {
    const { log, indexes } = await setUp()
    const store = await MaterialStore.open(log, { indexes, keepAfterMs: 0 })
    for (let index = 0; index < 3; index += 1) await add(store, index)
    const secret = await store.add({
      owner: 'b',
      space: 'x',
      title: 'secret.md',
      parsed: {
        kind: 'markdown',
        text: '## 量子纠缠\n\n量子纠缠是乙的私人笔记，只写在乙的空间里。',
      },
      at: 1,
    })
    store.search('b', 'x', '量子纠缠')
    await keptFiles(indexes, 2)
    const fileOf = (owner: string, space: string) =>
      join(
        indexes,
        `${createHash('sha256')
          .update(JSON.stringify([owner, space]), 'utf8')
          .digest('hex')
          .slice(0, 32)}.json`,
      )
    // The header of a's space, over the passages of b's.
    const own = await readFile(fileOf('a', 's'), 'utf8')
    const theirs = await readFile(fileOf('b', 'x'), 'utf8')
    await writeFile(
      fileOf('a', 's'),
      `${own.slice(0, own.indexOf('\n'))}\n${theirs.slice(theirs.indexOf('\n') + 1)}`,
    )
    const again = await MaterialStore.open(log, { indexes })
    const hits = again.search('a', 's', '量子纠缠是什么')
    expect(hits.map((hit) => hit.material.id)).not.toContain(secret.material.id)
    expect(JSON.stringify(hits.map((hit) => hit.chunk.text))).not.toContain('私人笔记')
  })
})
