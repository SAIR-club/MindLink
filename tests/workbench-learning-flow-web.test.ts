import { SimulatedModel } from './simulated-model.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startService, type EpistemeService } from '@episteme/service'
import { workbenchProfile, type Space } from '@mindlink/workbench'
import { type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { installedBrowser } from './browser.js'
import { pageRest } from './rest.js'
import { builtWorkbenchPage } from './workbench-page.js'

/**
 * Verifies the learning flow panel inside classic PlanView: progress bar, current focus,
 * key concepts, quick reference materials, output preview, and saving a reusable understanding node.
 */

const browser = await installedBrowser('the learning flow panel journey')
const HOOK_TIMEOUT = 60_000
const scene = '/scene/workbench'
const NOTES = `# 位置编码

位置编码把序列的顺序告诉模型。没有它，注意力机制看不出词的先后。

# 自注意力

注意力机制让词元根据查询和键的相似度加权。
`

describe.skipIf(browser === undefined)('learning flow panel in classic PlanView', () => {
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
    directory = await mkdtemp(join(tmpdir(), 'episteme-flow-panel-'))
    errors.length = 0
    badResponses.length = 0
    service = await startService({
      graph: join(directory, 'graph.db'),
      port: 0,
      profile: workbenchProfile({ model: new SimulatedModel() }),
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

  it('shows progress, key concepts, quick materials, live preview, and saves understanding', async () => {
    const { body } = await pageRest<{ space: Space }>(service, `${scene}/spaces`, {
      name: '机器学习基础',
    })
    const space = body.space
    await pageRest(service, `${scene}/materials`, {
      space: space.id,
      fileName: '编码笔记.md',
      contentBase64: Buffer.from(NOTES).toString('base64'),
    })
    await pageRest(service, '/nodes', {
      label: '位置编码告诉模型词的顺序',
      kind: 'claim',
      scope: `workbench:${space.id}`,
    })
    const planned = await pageRest<{ plan: { id: string } }>(service, `${scene}/plans`, {
      space: space.id,
      topic: '注意力机制速览',
      minutes: 20,
      workflow: 'speedrun',
    })

    await page.goto(
      `${service.workspaceUrl ?? ''}#/spaces/${space.id}/plans/${planned.body.plan.id}`,
    )
    await page.getByRole('heading', { name: '步骤进度' }).waitFor()
    await page.getByRole('progressbar', { name: '学习进度' }).waitFor()
    await page.getByRole('heading', { name: '本轮目标' }).waitFor()
    await page.getByRole('heading', { name: '关键概念' }).waitFor()
    await page.locator('.flow-chips').getByText('位置编码告诉模型词的顺序').waitFor()
    await page.getByRole('heading', { name: '快速参考资料' }).waitFor()
    await page
      .locator('.flow-materials')
      .getByRole('button', { name: '编码笔记', exact: true })
      .click()
    await page.locator('.side').getByText('位置编码把序列的顺序告诉模型').waitFor()

    const answer = '注意力机制按查询和键的相似度加权每个词元'
    await page.getByLabel('记下你的理解').fill(answer)
    await page.getByText(`最终输出预览：${answer}`).waitFor()
    await page.getByRole('button', { name: '保存为可复用的理解节点' }).click()
    await page.getByText(`已保存为可复用节点：${answer}`).waitFor()

    const held = await pageRest<{ nodes: readonly { label: string }[] }>(
      service,
      `${scene}/understanding?space=${space.id}`,
    )
    expect(held.body.nodes.some((node) => node.label === answer)).toBe(true)

    await page.reload()
    await page.getByRole('heading', { name: '步骤进度' }).waitFor()
    await page.locator('.flow-chips').getByText(answer).waitFor()
  }, 120_000)
})
