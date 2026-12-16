import { SimulatedModel } from './simulated-model.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startService, type EpistemeService } from '@episteme/service'
import { workbenchProfile, type Space } from '@mindlink/workbench'
import { type Page } from 'playwright-core'
import { installedBrowser } from './browser.js'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { rest as restOf } from './rest.js'
import { builtWorkbenchPage } from './workbench-page.js'

/**
 * Being quizzed on what one confirmed, in a browser: a wrong answer points back to the passage it came from, leaves a
 * quiet mark beside the item, and the next round can ask only the marked ones.
 *
 * Like the other journeys, it drives an installed Edge or Chrome: skipped locally without one, a failure in CI.
 */

const browser = await installedBrowser('the quiz journey')
const HOOK_TIMEOUT = 60_000
const NOTES = `# 大模型入门

## 注意力

注意力让每个位置按相关程度汇总其他位置的信息。查询和键的点积决定权重，权重再去加权求和值向量。
`
const LABEL = '注意力用查询和键的点积决定权重'

describe.skipIf(browser === undefined)('the quiz in a browser', () => {
  let built: string
  let directory: string
  let service: EpistemeService
  let page: Page
  const errors: string[] = []
  const scene = '/scene/workbench'

  const call = <T = Record<string, unknown>>(path: string, body?: unknown) =>
    restOf<T>(service.apiUrl, path, body, service.humanToken)

  beforeAll(async () => {
    built = await builtWorkbenchPage()
  }, 180_000)

  afterAll(async () => {
    await browser?.close()
    await rm(built, { recursive: true, force: true, maxRetries: 5 })
  })

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'mindlink-quiz-web-'))
    errors.length = 0
    service = await startService({
      graph: join(directory, 'graph.db'),
      port: 0,
      profile: workbenchProfile({ model: new SimulatedModel() }),
      workspace: built,
    })
    page = await (await browser!.newContext()).newPage()
    page.on('pageerror', (error) => errors.push(error.message))
  }, HOOK_TIMEOUT)

  afterEach(async () => {
    await page.context().close()
    await service.close()
    await rm(directory, { recursive: true, force: true, maxRetries: 5 })
    expect(errors).toEqual([])
  }, HOOK_TIMEOUT)

  /** One confirmed item from the notes, and the page that lists it. */
  const understandingWithOneItem = async () => {
    const { space } = (await call<{ space: Space }>(`${scene}/spaces`, { name: '期末复习' })).body
    await call(`${scene}/materials`, {
      space: space.id,
      fileName: '大模型入门.md',
      contentBase64: Buffer.from(NOTES).toString('base64'),
    })
    const asked = (
      await call<{ thread: string; turn: string }>(`${scene}/ask`, {
        space: space.id,
        question: LABEL,
      })
    ).body
    const submitted = await call<{ suggestions: readonly { id: string }[] }>(
      `${scene}/candidates/turn`,
      { space: space.id, thread: asked.thread, turn: asked.turn },
    )
    const [suggestion] = submitted.body.suggestions
    if (suggestion === undefined) throw new Error(JSON.stringify(submitted.body))
    await call('/suggestions/decide', { id: suggestion.id, action: 'accept' })

    await page.goto(service.workspaceUrl ?? '')
    const main = page.getByRole('main')
    await page.getByText('期末复习').first().waitFor()
    // Another address in the same page, without loading it again.
    await page.goto(`${page.url().replace(/#.*$/, '')}#/spaces/${space.id}/understanding`)
    await main.getByText(LABEL).first().waitFor()
    return main
  }

  it('marks an item answered wrong, and asks only the marked ones next', async () => {
    const main = await understandingWithOneItem()
    const mark = main.getByRole('img', { name: '练习时没答对' })
    expect(await mark.count()).toBe(0)

    await main.getByRole('button', { name: '考考我', exact: true }).click()
    await main.getByLabel('你的答案').fill('完全不对的词')
    await main.getByRole('button', { name: '提交答案', exact: true }).click()
    await main
      .getByText(/没答对/)
      .first()
      .waitFor()
    // What to read again: the material the question came from, and a way to open it at that passage.
    await main.getByText('回去看：《大模型入门.md》', { exact: false }).waitFor()
    await main.getByRole('button', { name: '打开原文', exact: true }).click()
    await page
      .getByRole('complementary', { name: '原文' })
      .getByText(/查询和键的点积决定权重/)
      .first()
      .waitFor()
    await main.getByRole('button', { name: '结束', exact: true }).click()
    // The round ends with what went wrong in it and where to read, and no score.
    const end = main.getByRole('region', { name: '这一轮' })
    await end.getByText('这一轮答了 1 题。答错或只对一部分的有 1 题：').waitFor()
    await end.getByText('回去看：《大模型入门.md》', { exact: false }).waitFor()

    await mark.waitFor()
    await main.getByRole('button', { name: '只考不稳的', exact: true }).click()
    await main.getByLabel('你的答案').waitFor()
  }, 60_000)

  it('names the line and heading of the sentence to read again, not where its passage starts', async () => {
    // The passage starts at the top of the file; the blank's sentence is under the second heading on line 12.
    const notes =
      '# 优化\n\n## Yogi\n\n```python\n# 更新\ntheta = theta - lr * m_hat\n```\n\n## [**小结**]\n\n' +
      '在估计动量和二次矩时，Adam算法使用偏差校正来调整缓慢的启动速度。\n'
    const { space } = (await call<{ space: Space }>(`${scene}/spaces`, { name: '期末复习' })).body
    await call(`${scene}/materials`, {
      space: space.id,
      fileName: '优化.md',
      contentBase64: Buffer.from(notes).toString('base64'),
    })
    const label = 'Adam 用偏差校正抵消开头的偏向'
    await call('/nodes', { label, kind: 'claim', scope: `workbench:${space.id}` })
    await page.goto(`${service.workspaceUrl ?? ''}#/spaces/${space.id}/understanding`)
    const main = page.getByRole('main')
    await main.getByText(label).first().waitFor()

    await main.getByRole('button', { name: '考考我', exact: true }).click()
    await main.getByLabel('你的答案').fill('完全不对的词')
    await main.getByRole('button', { name: '提交答案', exact: true }).click()
    await main.getByText('回去看：《优化.md》第 12 行 · 小结', { exact: true }).waitFor()
    expect(await main.getByText('[**小结**]', { exact: false }).count()).toBe(0)
  }, 60_000)

  it('ends a skipped round with nothing answered, and leaves a disputed question out', async () => {
    const main = await understandingWithOneItem()
    const end = main.getByRole('region', { name: '这一轮' })

    await main.getByRole('button', { name: '考考我', exact: true }).click()
    await main.getByLabel('你的答案').waitFor()
    await main.getByRole('button', { name: '跳过这题', exact: true }).click()
    await end.getByText('这一轮没有作答。', { exact: true }).waitFor()

    await main.getByRole('button', { name: '考考我', exact: true }).click()
    await main.getByLabel('你的答案').fill('完全不对的词')
    await main.getByRole('button', { name: '提交答案', exact: true }).click()
    await main.getByRole('button', { name: '这道题有问题', exact: true }).click()
    await main.getByText('你标记这道题有问题，不计入。', { exact: false }).waitFor()
    await main.getByRole('button', { name: '结束', exact: true }).click()
    // A disputed question is answered but not counted as missed: nothing to read again.
    await end
      .getByText('这一轮答了 1 题，1 题你标了有问题，不计入。没有答错或只对一部分的题。', {
        exact: true,
      })
      .waitFor()
    expect(await end.locator('li').count()).toBe(0)
  }, 60_000)

  it('answers and moves on from the keyboard alone', async () => {
    const main = await understandingWithOneItem()

    await main.getByRole('button', { name: '考考我', exact: true }).click()
    const answer = main.getByLabel('你的答案')
    // The cursor is already in the answer: typing and Enter send it, without a click.
    await expect.poll(() => answer.evaluate((field) => field === document.activeElement)).toBe(true)
    await page.keyboard.type('完全不对的词')
    await page.keyboard.press('Enter')
    await main
      .getByText(/没答对/)
      .first()
      .waitFor()
    const onward = main.getByRole('button', { name: '结束', exact: true })
    await expect
      .poll(() => onward.evaluate((button) => button === document.activeElement))
      .toBe(true)
    await page.keyboard.press('Enter')
    await main.getByRole('button', { name: '只考不稳的', exact: true }).waitFor()
  }, 60_000)
})
