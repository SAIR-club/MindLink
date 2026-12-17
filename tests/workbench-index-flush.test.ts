import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startService, type EpistemeService } from '@episteme/service'
import { MaterialAccess, ModelSettings, workbenchProfile, type Space } from '@mindlink/workbench'
import { afterEach, expect, it } from 'vitest'
import { pageBody } from './rest.js'

/**
 * The search index is kept once a space has been quiet for a moment. A service stopped within that moment of an
 * import writes it as it stops, so the next start reads it back instead of indexing the library again.
 */

const scene = '/scene/workbench'
const NOTES = Array.from(
  { length: 12 },
  (_, index) => `## 第 ${index} 节\n\n位置编码让模型知道顺序，注意力在第 ${index} 节里出现。`,
).join('\n\n')

let directory: string | undefined
afterEach(async () => {
  if (directory !== undefined) await rm(directory, { recursive: true, force: true, maxRetries: 5 })
  directory = undefined
})

async function start(graph: string, materials: MaterialAccess): Promise<EpistemeService> {
  const settings = await ModelSettings.open(join(graph, '..', 'model.json'))
  return startService({
    graph,
    port: 0,
    profile: workbenchProfile({ model: settings, modelSettings: settings, materials }),
  })
}

it('writes the index of a just-imported space when the service stops at once, and reads it back', async () => {
  directory = await mkdtemp(join(tmpdir(), 'mindlink-index-flush-'))
  const graph = join(directory, 'graph.db')
  const indexes = `${graph}.search`
  const materials = new MaterialAccess({ indexes })
  const service = await start(graph, materials)
  const call = <T>(path: string, body?: unknown) => pageBody<T>(service, path, body)
  const space = (await call<{ space: Space }>(`${scene}/spaces`, { name: '注意力' })).space
  await call(`${scene}/materials`, {
    space: space.id,
    fileName: '笔记.md',
    contentBase64: Buffer.from(NOTES).toString('base64'),
  })
  await call(`${scene}/materials/warm`)
  // Stopping as the service does, well inside the quiet moment.
  const started = Date.now()
  expect(await materials.flush(2_000)).toBe(true)
  expect(Date.now() - started).toBeLessThan(2_500)
  await service.close()
  expect((await readdir(indexes)).filter((file) => file.endsWith('.json'))).toHaveLength(1)

  const reopened = new MaterialAccess({ indexes })
  const again = await start(graph, reopened)
  try {
    await pageBody(again, `${scene}/materials/warm`)
    const store = await reopened.opened()
    for (let tries = 0; tries < 200 && store?.warming === true; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    expect(store?.reads).toBe(1)
    expect(store?.builds).toBe(0)
  } finally {
    await again.close()
  }
})

it('gives up within the time it was given and never holds stopping up', async () => {
  const unopened = new MaterialAccess({ indexes: join(tmpdir(), 'never-opened.search') })
  expect(await unopened.flush(10)).toBe(true)
  const hanging = new MaterialAccess({ indexes: join(tmpdir(), 'never-read.search') })
  // A store whose material log never finishes reading: the flush still returns in time.
  const never = { read: () => new Promise<never>(() => undefined) }
  void hanging.of({ log: () => never } as unknown as Parameters<MaterialAccess['of']>[0])
  const started = Date.now()
  expect(await hanging.flush(50)).toBe(false)
  expect(Date.now() - started).toBeLessThan(1_000)
})
