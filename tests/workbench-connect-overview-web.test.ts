import { SimulatedModel } from './simulated-model.js'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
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
 * Verifies that the classic Connect page shows the unified global memory summary, local agent
 * status and session source counts, and quick links to the classic pages.
 */

const browser = await installedBrowser('the connect overview journey')
const HOOK_TIMEOUT = 60_000
const scene = '/scene/workbench'

const NOTES = `# 位置编码

位置编码把序列的顺序告诉模型。没有它，注意力机制看不出词的先后。

# 自注意力

注意力机制让词元根据查询和键的相似度加权。
`

const jsonl = (...lines: unknown[]): string =>
  `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`

const AGENT_TRANSCRIPT = jsonl(
  {
    type: 'user',
    message: { content: '为什么 Transformer 需要位置编码？' },
    cwd: 'D:\\work\\connect',
    timestamp: '2026-11-14T10:00:00Z',
  },
  {
    type: 'assistant',
    message: { content: [{ type: 'text', text: '因为自注意力本身不区分词的顺序。' }] },
    timestamp: '2026-11-14T10:00:05Z',
  },
)

describe.skipIf(browser === undefined)('global memory and agent status on Connect', () => {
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
    directory = await mkdtemp(join(tmpdir(), 'episteme-connect-overview-'))
    errors.length = 0
    badResponses.length = 0
    mcpUrl = ''
    const home = join(directory, 'home')
    const sessions = join(home, '.claude', 'projects', 'D--work-connect')
    await mkdir(sessions, { recursive: true })
    await writeFile(join(sessions, 'connect-session.jsonl'), AGENT_TRANSCRIPT)
    const environment: AgentEnvironment = {
      home,
      platform: process.platform,
      appData: join(home, 'AppData'),
      env: {},
      run: () => Promise.resolve({ ok: false, output: '' }),
      bridge: { command: 'node', args: ['bridge.js'] },
    }
    const agents = await Agents.open(join(directory, 'agents.json'), environment, () => mcpUrl)
    service = await startService({
      graph: join(directory, 'graph.db'),
      port: 0,
      profile: workbenchProfile({
        model: new SimulatedModel(),
        agents,
        agentEnvironment: environment,
      }),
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

  it('shows cross-space counts, local session source counts, and navigates to classic pages', async () => {
    const { body } = await pageRest<{ space: Space }>(service, `${scene}/spaces`, {
      name: '机器学习基础',
    })
    const space = body.space
    await pageRest(service, `${scene}/materials`, {
      space: space.id,
      fileName: '笔记.md',
      contentBase64: Buffer.from(NOTES).toString('base64'),
    })
    const first = await pageRest<{ thread: string; reply: string }>(service, `${scene}/ask`, {
      space: space.id,
      question: '位置编码有什么用',
    })
    const offeredFirst = await pageRest<{ suggestions: readonly { id: string }[] }>(
      service,
      `${scene}/candidates`,
      { space: space.id, thread: first.body.thread, reply: first.body.reply },
    )
    await pageRest(service, '/suggestions/decide', {
      id: offeredFirst.body.suggestions[0]?.id,
      action: 'accept',
    })

    const second = await pageRest<{ thread: string; reply: string }>(service, `${scene}/ask`, {
      space: space.id,
      question: '注意力机制如何计算',
    })
    await pageRest(service, `${scene}/candidates`, {
      space: space.id,
      thread: second.body.thread,
      reply: second.body.reply,
    })

    await page.goto(`${service.workspaceUrl ?? ''}#/connect`)
    await page.getByRole('heading', { name: '统一全局记忆' }).waitFor()
    await expect.poll(() => page.locator('[data-stat="connect-nodes"]').textContent()).toBe('1')
    await expect.poll(() => page.locator('[data-stat="connect-spaces"]').textContent()).toBe('1')
    await expect
      .poll(async () => Number(await page.locator('[data-stat="connect-pending"]').textContent()))
      .toBeGreaterThan(0)
    await page.getByText(/可识别 [1-9]\d* 个会话来源/).waitFor()

    await page.getByRole('button', { name: /浏览 Agent 会话记录（1）/ }).click()
    await page.waitForURL(/#\/agent-sessions/)
    await page.getByRole('heading', { name: 'Agent 会话记录' }).waitFor()

    await page.goto(`${service.workspaceUrl ?? ''}#/connect`)
    await page.getByRole('button', { name: '查看待确认' }).click()
    await page.waitForURL(new RegExp(`#/spaces/${space.id}/review`))
    await page.getByRole('heading', { name: '待确认' }).waitFor()
  }, 120_000)
})
