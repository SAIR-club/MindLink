import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startService, type EpistemeService } from '@episteme/service'
import {
  ModelSettings,
  NoModelFailure,
  workbenchProfile,
  type FoundPassage,
  type Space,
} from '@mindlink/workbench'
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
  readonly passages?: readonly FoundPassage[]
}

const scene = '/scene/workbench'
/** Five sections, each a passage of its own, that say something of positional encoding among sentences that do not. */
const POSITIONS = ['为什么', '用法', '正弦', '相对位置', '可学习']
  .map(
    (title, index) =>
      `# ${title}\n\n这一节先回顾第${index + 1}章的符号约定和本节要用到的记号。位置编码在第${index + 1}种用法里把序列的顺序告诉模型。${'本节的代码沿用前面的数据集和训练函数，读者可以直接运行并观察输出的形状。'.repeat(20)}\n`,
  )
  .join('\n')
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
  expect(asked.passages![0]!.focus?.text).toBe(
    '在估计动量和二次矩时，Adam算法使用偏差校正来调整缓慢的启动速度。',
  )
})

it('returns the passages nearest first, each with the sentences that bear on the question', async () => {
  await call(`${scene}/materials`, {
    space: space.id,
    fileName: '位置编码.md',
    contentBase64: Buffer.from(POSITIONS).toString('base64'),
  })
  const asked = await call<Asked>(`${scene}/ask`, {
    space: space.id,
    question: '位置编码有什么用',
  })
  const passages = asked.passages ?? []
  expect(passages).toHaveLength(5)
  expect(passages.map((passage) => passage.n)).toEqual(passages.map((_, index) => index + 1))
  expect(passages[0]!.title).toBe('位置编码.md')
  for (const passage of passages) {
    // The material's own sentences, shorter than the passage they come from.
    expect(passage.focus?.text).toContain('位置编码')
    expect(passage.focus!.text.length).toBeLessThan(passage.quote.length)
    expect(passage.focus?.text).not.toContain('读者可以直接运行')
  }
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

it('says the same plain words wherever else a step needs a model', async () => {
  const plain = (message: string | undefined) => {
    expect(message).toContain('还没有设置模型，所以这一步没有做。')
    for (const works of ['导入和阅读材料', '填空题', 'Markdown 笔记', 'Anki 卡片', '“模型”页']) {
      expect(message).toContain(works)
    }
  }
  const asked = await call<Asked & { thread: string; turn: string }>(`${scene}/ask`, {
    space: space.id,
    question: '偏差校正调整缓慢的启动速度',
  })
  // Picking understandings out of a conversation.
  const picked = await call<{ failure?: { message: string } }>(`${scene}/candidates/thread`, {
    space: space.id,
    thread: asked.thread,
  })
  plain(picked.failure?.message)
  // A plan's step that explains from the material.
  const { plan, notice } = await call<{ plan: { id: string }; notice?: string }>(`${scene}/plans`, {
    space: space.id,
    topic: '优化',
    minutes: 15,
    workflow: 'speedrun',
  })
  expect(notice).toBe('还没有设置模型，所以计划先按材料目录生成。你可以修改。')
  const begun = await call<{ failure?: { message: string } }>(`${scene}/plans/act`, {
    plan: plan.id,
    action: 'begin',
  })
  plain(begun.failure?.message)
})

it('on a shared service, says who sets the model instead of pointing to the page', async () => {
  const shared = await ModelSettings.open(join(directory, 'shared-model.json'), undefined, true)
  const failure: unknown = await shared
    .complete([{ role: 'user', content: '你好' }])
    .catch((error: unknown) => error)
  expect(failure).toBeInstanceOf(NoModelFailure)
  const { message } = failure as NoModelFailure
  expect(message).toContain('不用模型也能用')
  expect(message).toContain('这个服务的模型要由运行它的人来设置。')
  expect(message).not.toContain('“模型”页')
})
