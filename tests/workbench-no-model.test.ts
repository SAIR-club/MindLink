import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startService, type EpistemeService } from '@episteme/service'
import { ModelSettings, workbenchProfile, type Citation, type Space } from '@mindlink/workbench'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { pageBody } from './rest.js'

/**
 * Asking with no model set: the question is kept, the failure says what still works and how to set a model, and the
 * passages found for the question come back to read, never as an answer.
 */

interface Asked {
  readonly reply?: string
  readonly answer?: unknown
  readonly failure?: {
    readonly code: string
    readonly message: string
    readonly retryable: boolean
  }
  readonly passages?: readonly Citation[]
}

const scene = '/scene/workbench'
let directory: string
let service: EpistemeService
let space: Space

const call = <T>(path: string, body?: unknown) => pageBody<T>(service, path, body)

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'mindlink-no-model-'))
  const settings = await ModelSettings.open(join(directory, 'model.json'))
  service = await startService({
    graph: join(directory, 'graph.db'),
    port: 0,
    profile: workbenchProfile({ model: settings, modelSettings: settings }),
  })
  space = (await call<{ space: Space }>(`${scene}/spaces`, { name: '期末复习' })).space
  await call(`${scene}/materials`, {
    space: space.id,
    fileName: '笔记.md',
    contentBase64: Buffer.from(
      '# 优化\n\n在估计动量和二次矩时，Adam算法使用偏差校正来调整缓慢的启动速度。\n',
    ).toString('base64'),
  })
})

afterEach(async () => {
  await service.close()
  await rm(directory, { recursive: true, force: true, maxRetries: 5 })
})

it('says what works without a model, and returns the passages found for the question', async () => {
  const asked = await call<Asked>(`${scene}/ask`, {
    space: space.id,
    question: 'Adam算法为什么要用偏差校正？',
  })
  expect(asked.reply).toBeUndefined()
  expect(asked.answer).toBeUndefined()
  expect(asked.failure).toMatchObject({ code: 'no_model', retryable: true })
  const message = asked.failure!.message
  expect(message).toContain('还没有设置模型')
  expect(message).toContain('不是回答')
  for (const works of ['导入和阅读材料', '填空题', 'Markdown 笔记', 'Anki 卡片', '“模型”页']) {
    expect(message).toContain(works)
  }
  expect(asked.passages).toHaveLength(1)
  expect(asked.passages![0]!.title).toBe('笔记.md')
  expect(asked.passages![0]!.quote).toContain('偏差校正')
})

it('returns no passages when the material says nothing on the question', async () => {
  const asked = await call<Asked>(`${scene}/ask`, {
    space: space.id,
    question: '光合作用发生在叶绿体的哪个部分？',
  })
  expect(asked.failure?.code).toBe('no_model')
  expect(asked.failure!.message).not.toContain('原文段落')
  expect(asked.failure!.message).toContain('填空题')
  expect(asked.passages).toBeUndefined()
})
