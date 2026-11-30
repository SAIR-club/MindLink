import { SimulatedModel } from './simulated-model.js'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startService, type EpistemeService } from '@episteme/service'
import { Agents, workbenchProfile, type AgentEnvironment, type Space } from '@mindlink/workbench'
import { type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { installedBrowser } from './browser.js'
import { pageRest } from './rest.js'
import { builtWorkbenchPage } from './workbench-page.js'

/**
 * Verifies that removed Vision hash addresses redirect cleanly to their classic workbench counterparts
 * without console errors or failing network requests.
 */

const browser = await installedBrowser('the vision redirect journey')
const HOOK_TIMEOUT = 60_000
const scene = '/scene/workbench'

describe.skipIf(browser === undefined)('legacy Vision route redirects', () => {
  let built: string
  let directory: string
  let service: EpistemeService
  let page: Page
  let mcpUrl = ''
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
    directory = await mkdtemp(join(tmpdir(), 'episteme-vision-redirects-'))
    errors.length = 0
    badResponses.length = 0
    mcpUrl = ''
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
    const agents = await Agents.open(join(directory, 'agents.json'), agentEnvironment, () => mcpUrl)
    service = await startService({
      graph: join(directory, 'graph.db'),
      port: 0,
      profile: workbenchProfile({ model: new SimulatedModel(), agents, agentEnvironment }),
      workspace: built,
    })
    mcpUrl = service.mcpUrl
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

  it('redirects every legacy Vision route to the matching classic workbench page', async () => {
    const space = (
      await pageRest<{ space: Space }>(service, `${scene}/spaces`, { name: '机器学习基础' })
    ).body.space
    await pageRest(service, `${scene}/materials`, {
      space: space.id,
      fileName: '编码笔记.md',
      contentBase64: Buffer.from('# 位置编码\n\n位置编码把序列的顺序告诉模型。').toString('base64'),
    })
    const createdNode = await pageRest<{ node: { nodeId: string } }>(service, '/nodes', {
      label: '位置编码表示词元顺序',
      kind: 'claim',
      scope: `workbench:${space.id}`,
    })
    const planned = await pageRest<{ plan: { id: string } }>(service, `${scene}/plans`, {
      space: space.id,
      topic: '位置编码速览',
      minutes: 15,
      workflow: 'speedrun',
    })
    const base = service.workspaceUrl ?? ''

    await page.goto(`${base}#/desk`)
    await page.waitForURL(/#\/$/)
    await page.getByRole('heading', { name: '所有空间概览' }).waitFor()

    await page.goto(`${base}#/desk/${space.id}`)
    await page.waitForURL(new RegExp(`#/spaces/${space.id}$`))
    await page.getByRole('heading', { name: '机器学习基础' }).waitFor()

    await page.goto(`${base}#/learning-spaces/${space.id}`)
    await page.waitForURL(new RegExp(`#/spaces/${space.id}$`))

    await page.goto(`${base}#/network/${space.id}/${createdNode.body.node.nodeId}`)
    await page.waitForURL(
      new RegExp(`#/spaces/${space.id}/understanding/${createdNode.body.node.nodeId}$`),
    )
    await page.getByRole('heading', { name: '我的理解' }).waitFor()

    await page.goto(`${base}#/review-center/${space.id}`)
    await page.waitForURL(new RegExp(`#/spaces/${space.id}/review$`))
    await page.getByRole('heading', { name: '待确认' }).waitFor()

    await page.goto(`${base}#/learning-flow/${space.id}/${planned.body.plan.id}`)
    await page.waitForURL(new RegExp(`#/spaces/${space.id}/plans/${planned.body.plan.id}$`))
    await page.getByRole('heading', { name: '步骤进度' }).waitFor()

    await page.goto(`${base}#/my-materials`)
    await page.waitForURL(/#\/materials$/)
    await page.getByRole('heading', { name: '所有材料' }).waitFor()

    await page.goto(`${base}#/my-materials/${space.id}`)
    await page.waitForURL(new RegExp(`#/spaces/${space.id}/materials$`))
    await page.getByRole('heading', { name: '材料' }).waitFor()

    await page.goto(`${base}#/client`)
    await page.waitForURL(/#\/connect$/)
    await page.getByRole('heading', { name: '接入 Agent' }).waitFor()
  }, 120_000)
})
