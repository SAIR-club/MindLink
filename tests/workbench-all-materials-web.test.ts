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
 * Verifies the cross-space All Materials page (`#/materials`): grouping by space, filtering by
 * space or search keyword, and jumping straight to a space's Materials page with the source open.
 */

const browser = await installedBrowser('the all materials journey')
const HOOK_TIMEOUT = 60_000
const scene = '/scene/workbench'

describe.skipIf(browser === undefined)('cross-space all materials in classic workbench', () => {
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
    directory = await mkdtemp(join(tmpdir(), 'episteme-all-materials-'))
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

  it('lists materials grouped by space, filters by space and search, and opens the source panel', async () => {
    const ml = (await pageRest<{ space: Space }>(service, `${scene}/spaces`, { name: '机器学习' }))
      .body.space
    const la = (await pageRest<{ space: Space }>(service, `${scene}/spaces`, { name: '线性代数' }))
      .body.space
    await pageRest(service, `${scene}/materials`, {
      space: ml.id,
      fileName: '编码笔记.md',
      contentBase64: Buffer.from('# 位置编码\n\n位置编码把序列的顺序告诉模型。').toString('base64'),
    })
    await pageRest(service, `${scene}/materials`, {
      space: la.id,
      fileName: '矩阵分解.md',
      contentBase64: Buffer.from('# 特征分解\n\n特征向量在变换后方向不变。').toString('base64'),
    })

    await page.goto(`${service.workspaceUrl ?? ''}#/`)
    await page.getByRole('button', { name: '所有材料', exact: true }).click()
    await page.waitForURL(/#\/materials/)
    await page.getByRole('heading', { name: '所有材料' }).waitFor()
    await page.getByRole('button', { name: '位置编码', exact: true }).waitFor()
    await page.getByRole('button', { name: '特征分解', exact: true }).waitFor()

    await page.getByLabel('按空间筛选').selectOption(la.id)
    expect(await page.getByRole('button', { name: '位置编码', exact: true }).count()).toBe(0)
    await page.getByRole('button', { name: '特征分解', exact: true }).waitFor()

    await page.getByLabel('按空间筛选').selectOption('')
    await page.getByLabel('按名称或空间搜索材料').fill('编码')
    expect(await page.getByRole('button', { name: '特征分解', exact: true }).count()).toBe(0)
    await page.getByRole('button', { name: '位置编码', exact: true }).click()

    await page.waitForURL(new RegExp(`#/spaces/${ml.id}/materials$`))
    expect(page.url()).toContain('material=')
    await page.locator('.side').getByText('位置编码把序列的顺序告诉模型').waitFor()
  }, 120_000)
})
