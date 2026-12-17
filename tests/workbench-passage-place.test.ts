import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startService, type EpistemeService } from '@episteme/service'
import { ModelSettings, workbenchProfile, type Space } from '@mindlink/workbench'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Citation, QuizResult, QuizRound } from '../apps/workbench/web/src/api.js'
import { locationOf, placeOf, sectionName } from '../apps/workbench/web/src/passagePlace.js'
import { pageBody } from './rest.js'

/**
 * “回去看” names where the sentence it shows is, not where its passage starts. A d2l passage that starts at the end of
 * one section's code and holds the sentence under the next heading named the first section and its first line.
 */

const passage = (quote: string, more: Partial<Citation> = {}): Citation => ({
  n: 1,
  materialId: 'mat_1',
  title: 'adam.md',
  materialVersion: 1,
  start: 0,
  end: quote.length,
  line: 284,
  section: 'Yogi',
  quote,
  ...more,
})

describe('the place of a sentence in a passage', () => {
  const quote =
    '+ eps)\n    # 每个参数一步\n    p.grad.zero_()\n```\n\n## 小结\n\n* Adam算法将许多优化算法的功能结合到了相当强大的更新规则中。\n* 在估计动量和二次矩时，Adam算法使用偏差校正来调整缓慢的启动速度。\n'
  const at = quote.indexOf('在估计')

  it('is the line and heading over the sentence, not the start of the passage', () => {
    expect(placeOf(passage(quote), at)).toEqual({ line: 284 + 8, section: '小结' })
  })

  it('reads a code comment as code, also in a passage that starts inside the code', () => {
    const comment = quote.indexOf('p.grad')
    expect(placeOf(passage(quote), comment)).toEqual({ line: 286, section: 'Yogi' })
    const opened = '```python\n# 不是标题\nx = 1\n```\n\n计算到这里结束。'
    expect(placeOf(passage(opened), opened.indexOf('计算'))).toEqual({ line: 289, section: 'Yogi' })
  })

  it('is the passage’s own place without a sentence, and the page for a PDF', () => {
    expect(placeOf(passage(quote))).toEqual({ line: 284, section: 'Yogi' })
    expect(placeOf(passage(quote, { page: 12 }), at)).toEqual({
      line: 284,
      page: 12,
      section: 'Yogi',
    })
  })

  it('names a section by its words, with no link brackets, emphasis or anchor', () => {
    expect(sectionName('[**缩放点积注意力**]')).toBe('缩放点积注意力')
    expect(sectionName('*加性*注意力 {#sec-additive}')).toBe('加性注意力')
    expect(placeOf(passage('正文。', { section: '[**位置编码**]' }))).toEqual({
      line: 284,
      section: '位置编码',
    })
  })
})

describe('a wrong answer read back through the API', () => {
  const scene = '/scene/workbench'
  let directory: string
  let service: EpistemeService
  const call = <T>(path: string, body?: unknown) => pageBody<T>(service, path, body)

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'mindlink-place-'))
    const settings = await ModelSettings.open(join(directory, 'model.json'))
    service = await startService({
      graph: join(directory, 'graph.db'),
      port: 0,
      profile: workbenchProfile({ model: settings, modelSettings: settings }),
    })
  })

  afterEach(async () => {
    await service.close()
    await rm(directory, { recursive: true, force: true, maxRetries: 5 })
  })

  it('points at the line and heading of the sentence the blank was cut from', async () => {
    const notes =
      '# 优化\n\n## Yogi\n\n```python\n# 更新\ntheta = theta - lr * m_hat\n```\n\n## 小结\n\n' +
      '在估计动量和二次矩时，Adam算法使用偏差校正来调整缓慢的启动速度。\n'
    const { space } = await call<{ space: Space }>(`${scene}/spaces`, { name: '期末复习' })
    await call(`${scene}/materials`, {
      space: space.id,
      fileName: '优化.md',
      contentBase64: Buffer.from(notes).toString('base64'),
    })
    await call('/nodes', {
      label: 'Adam 用偏差校正抵消开头的偏向',
      kind: 'claim',
      scope: `workbench:${space.id}`,
    })
    const round = await call<QuizRound>(`${scene}/quiz/start`, {
      space: space.id,
      kinds: ['cloze'],
    })
    const [question] = round.questions
    if (question === undefined) throw new Error(JSON.stringify(round))
    const result = await call<QuizResult>(`${scene}/quiz/answer`, {
      attempt: question.attempt,
      response: '完全不对',
    })
    expect(result.correct).toBe(false)
    expect(result.source).toBeDefined()
    const line = notes.split('\n').findIndex((text) => text.startsWith('在估计')) + 1
    expect(placeOf(result.source!, result.focus?.start)).toEqual({ line, section: '小结' })
  })
})

describe('the place a citation names', () => {
  it('is a line of a text, a page of a PDF, and a page of slides with its title', () => {
    expect(locationOf({ line: 318 })).toBe('第 318 行')
    expect(locationOf({ line: 4, page: 520 })).toBe('第 520 页')
    expect(locationOf({ line: 4, page: 29, slide: '困惑度（**Perplexity**）' })).toBe(
      '第 29 页 · 困惑度（Perplexity）',
    )
  })
})
