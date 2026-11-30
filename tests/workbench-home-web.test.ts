import { SimulatedModel } from './simulated-model.js'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startService, type EpistemeService } from '@episteme/service'
import { workbenchProfile, type AgentEnvironment, type Space } from '@mindlink/workbench'
import { type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { installedBrowser } from './browser.js'
import { pageRest } from './rest.js'
import { builtWorkbenchPage } from './workbench-page.js'

/**
 * Verifies the cross-space Home overview at `#/`: today's aggregated stats, prioritized next-step
 * recommendations across spaces, space cards, and returning to `#/` via the sidebar 首页 link.
 */

const browser = await installedBrowser('the home overview journey')
const HOOK_TIMEOUT = 60_000
const scene = '/scene/workbench'

const NOTES = `# 位置编码

位置编码把序列的顺序告诉模型。没有它，注意力机制看不出词的先后。

# 自注意力

注意力机制让词元根据查询和键的相似度加权。
`

describe.skipIf(browser === undefined)('cross-space home overview at #/', () => {
  let built: string
  let directory: string
  let service: EpistemeService
  let page: Page
  const errors: string[] = []
  const badResponses: string[] = []

  beforeAll(async () => {
    built = await builtWorkbenchPage()
  }, 180_000)

  afterAll(async () => {
    await browser?.close()
    await rm(built, { recursive: true, force: true, maxRetries: 5 })
  })

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'episteme-home-overview-'))
    errors.length = 0
    badResponses.length = 0
    const home = join(directory, 'home')
    await mkdir(home, { recursive: true })
    const agentEnvironment: AgentEnvironment = {
      home,
      platform: process.platform,
      appData: join(home, 'AppData'),
      env: {},
      run: () => Promise.resolve({ ok: false, output: '' }),
      bridge: { command: 'node', args: ['bridge.js'] },
    }
    service = await startService({
      graph: join(directory, 'graph.db'),
      port: 0,
      profile: workbenchProfile({ model: new SimulatedModel(), agentEnvironment }),
      workspace: built,
    })
    const context = await browser!.newContext({ viewport: { width: 1280, height: 900 } })
    page = await context.newPage()
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('response', (response) => {
      if (response.status() >= 400) badResponses.push(`${response.status()} ${response.url()}`)
    })
  }, HOOK_TIMEOUT)

  afterEach(async () => {
    await page.context().close()
    await service.close()
    await rm(directory, { recursive: true, force: true, maxRetries: 5 })
    expect(errors).toEqual([])
    expect(badResponses).toEqual([])
  }, HOOK_TIMEOUT)

  it('aggregates stats and next steps across spaces, and navigates back via sidebar 首页', async () => {
    const firstSpace = (
      await pageRest<{ space: Space }>(service, `${scene}/spaces`, { name: '机器学习' })
    ).body.space
    await pageRest(service, `${scene}/materials`, {
      space: firstSpace.id,
      fileName: '笔记.md',
      contentBase64: Buffer.from(NOTES).toString('base64'),
    })
    const firstAsk = await pageRest<{ thread: string; reply: string }>(service, `${scene}/ask`, {
      space: firstSpace.id,
      question: '位置编码有什么用',
    })
    const firstCand = await pageRest<{ suggestions: readonly { id: string }[] }>(
      service,
      `${scene}/candidates`,
      { space: firstSpace.id, thread: firstAsk.body.thread, reply: firstAsk.body.reply },
    )
    await pageRest(service, '/suggestions/decide', {
      id: firstCand.body.suggestions[0]?.id,
      action: 'accept',
    })
    const secondAsk = await pageRest<{ thread: string; reply: string }>(service, `${scene}/ask`, {
      space: firstSpace.id,
      question: '自注意力如何工作',
    })
    await pageRest(service, `${scene}/candidates`, {
      space: firstSpace.id,
      thread: secondAsk.body.thread,
      reply: secondAsk.body.reply,
    })
    await pageRest(service, `${scene}/plans`, {
      space: firstSpace.id,
      topic: '注意力速览',
      minutes: 20,
      workflow: 'speedrun',
    })

    const secondSpace = (
      await pageRest<{ space: Space }>(service, `${scene}/spaces`, { name: '线性代数' })
    ).body.space

    await page.goto(`${service.workspaceUrl ?? ''}#/`)
    await page.getByRole('heading', { name: '所有空间概览' }).waitFor()
    await expect.poll(() => page.locator('[data-stat="home-materials"]').textContent()).toBe('1')
    await expect.poll(() => page.locator('[data-stat="home-nodes"]').textContent()).toBe('1')
    await expect
      .poll(async () => Number(await page.locator('[data-stat="home-pending"]').textContent()))
      .toBeGreaterThan(0)

    await page.getByRole('button', { name: /审阅「机器学习」的 \d+ 条待确认理解/ }).waitFor()
    await page.getByRole('button', { name: /继续「注意力速览」（机器学习）/ }).waitFor()
    await page.getByRole('button', { name: /为「线性代数」上传学习材料/ }).click()

    await page.waitForURL(new RegExp(`#/spaces/${secondSpace.id}/materials`))
    await page.getByRole('heading', { name: '材料' }).waitFor()

    await page.getByRole('button', { name: '首页', exact: true }).click()
    await page.getByRole('heading', { name: '所有空间概览' }).waitFor()
  }, 120_000)
})
