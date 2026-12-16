import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startService, type EpistemeService } from '@episteme/service'
import { ModelSettings, workbenchProfile } from '@mindlink/workbench'
import { type Page } from 'playwright-core'
import { installedBrowser } from './browser.js'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { builtWorkbenchPage } from './workbench-page.js'

/**
 * Asking with no model set, in a browser: the question is kept, the note is calm rather than an alarm, it leads to
 * the model page, and the passages found are shown as the material's words, not as an answer, each one to open.
 *
 * Like the other journeys, it drives an installed Edge or Chrome: skipped locally without one, a failure in CI.
 */

const browser = await installedBrowser('the no-model journey')
const HOOK_TIMEOUT = 60_000
const NOTES =
  '# 位置编码\n\n位置编码把序列的顺序告诉模型。\n\n# 注意力\n\n注意力机制让词元彼此关联。\n'

describe.skipIf(browser === undefined)('asking without a model in a browser', () => {
  let built: string
  let directory: string
  let service: EpistemeService
  let page: Page
  const errors: string[] = []

  beforeAll(async () => {
    built = await builtWorkbenchPage()
  }, 180_000)

  afterAll(async () => {
    await browser?.close()
    await rm(built, { recursive: true, force: true, maxRetries: 5 })
  })

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'mindlink-no-model-web-'))
    errors.length = 0
    const settings = await ModelSettings.open(join(directory, 'model.json'))
    service = await startService({
      graph: join(directory, 'graph.db'),
      port: 0,
      profile: workbenchProfile({ model: settings, modelSettings: settings }),
      workspace: built,
    })
    page = await (await browser!.newContext()).newPage()
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(service.workspaceUrl ?? '')
  }, HOOK_TIMEOUT)

  afterEach(async () => {
    await page.context().close()
    await service.close()
    await rm(directory, { recursive: true, force: true, maxRetries: 5 })
    expect(errors).toEqual([])
  }, HOOK_TIMEOUT)

  it('keeps the question, shows the passages as not an answer, and leads to the model page', async () => {
    await page.getByLabel('新空间的名字').fill('机器学习')
    await page.getByRole('button', { name: '新建', exact: true }).click()
    await page.getByRole('heading', { name: '机器学习' }).waitFor()
    await page.getByRole('button', { name: /^材料 / }).click()
    await page.locator('.upload input').setInputFiles({
      name: '编码笔记.md',
      mimeType: 'text/plain',
      buffer: Buffer.from(NOTES),
    })
    await page
      .locator('.material-list')
      .getByRole('button', { name: '编码笔记.md', exact: true })
      .waitFor()
    await page.getByRole('button', { name: '学习', exact: true }).click()
    await page.getByLabel('你的问题').fill('位置编码有什么用')
    await page.getByRole('button', { name: '提问' }).click()

    // Expected, so it reads as a note, not an alert.
    const main = page.getByRole('main')
    const note = main.getByRole('status').filter({ hasText: '还没有设置模型，所以这次没有回答' })
    await note.getByText('你的问题已保留。', { exact: false }).waitFor()
    expect(await main.locator('.failed[role="alert"]').count()).toBe(0)
    await note.getByRole('button', { name: '重试', exact: true }).waitFor()

    // The passages are the material's words, labelled as not an answer, and each opens in the source column.
    const passages = main.getByRole('list', { name: '材料里相关的原文（不是回答）', exact: true })
    await passages.getByText('《编码笔记.md》', { exact: false }).first().waitFor()
    await passages.getByRole('button', { name: '打开原文', exact: true }).first().click()
    await page
      .getByRole('complementary', { name: '原文', exact: true })
      .locator('mark', { hasText: '位置编码把序列的顺序' })
      .first()
      .waitFor()
    expect(await main.locator('.answer-block').count()).toBe(0)

    await note.getByRole('button', { name: '设置模型', exact: true }).click()
    await page.waitForURL(/#\/model$/)
    await main.getByRole('heading', { name: '模型', exact: true }).waitFor()
  }, 60_000)
})
