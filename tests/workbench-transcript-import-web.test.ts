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
 * Verifies importing conversation transcripts into the classic workbench from both the Materials page
 * (local agent sessions and pasted text) and the Agent Sessions detail page.
 */

const browser = await installedBrowser('the transcript import journey')
const HOOK_TIMEOUT = 60_000
const scene = '/scene/workbench'

const jsonl = (...lines: unknown[]): string =>
  `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`

const AGENT_TRANSCRIPT = jsonl(
  {
    type: 'user',
    message: {
      content:
        '为什么 Transformer 需要位置编码？位置编码把序列的顺序告诉模型。注意力机制让词元根据查询和键的相似度加权。',
    },
    cwd: 'D:\\work\\preview',
    timestamp: '2026-11-14T10:00:00Z',
  },
  {
    type: 'assistant',
    message: {
      content: [
        {
          type: 'text',
          text: '因为自注意力本身不区分词的顺序。',
        },
      ],
    },
    timestamp: '2026-11-14T10:00:05Z',
  },
  {
    type: 'custom-title',
    customTitle: '位置编码与注意力',
    sessionId: 'classic-import',
  },
)

interface State {
  readonly nodes: readonly { readonly nodeId: string; readonly label: string }[]
  readonly pending: readonly { readonly id: string }[]
}

const stateOf = (service: EpistemeService, space: string): Promise<State> =>
  pageRest<State>(service, `${scene}/understanding?space=${space}`).then((reply) => reply.body)

describe.skipIf(browser === undefined)(
  'importing conversation transcripts in the classic workbench',
  () => {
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
      directory = await mkdtemp(join(tmpdir(), 'episteme-transcript-import-'))
      errors.length = 0
      badResponses.length = 0
      mcpUrl = ''
      const home = join(directory, 'home')
      const sessions = join(home, '.claude', 'projects', 'D--work-preview')
      await mkdir(sessions, { recursive: true })
      await writeFile(join(sessions, 'classic-import.jsonl'), AGENT_TRANSCRIPT)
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

    it('imports a local agent session from the Materials page and opens review', async () => {
      const { body } = await pageRest<{ space: Space }>(service, `${scene}/spaces`, {
        name: '机器学习基础',
      })
      const space = body.space

      await page.goto(`${service.workspaceUrl ?? ''}#/spaces/${space.id}/materials`)
      await page.getByRole('heading', { name: '导入对话历史' }).waitFor()
      await page.getByLabel('选择 Agent 会话').selectOption('0')
      await page.getByRole('button', { name: '导入为待确认理解' }).click()
      await page.getByText(/已导入 \d+ 条候选理解/).waitFor()

      const after = await stateOf(service, space.id)
      expect(after.pending.length).toBeGreaterThan(0)

      await page.getByRole('button', { name: '前往待确认' }).click()
      await page.getByRole('heading', { name: '待确认' }).waitFor()
      expect(await page.locator('.pending > li').count()).toBeGreaterThan(0)
    }, 120_000)

    it('imports pasted conversation text from the Materials page', async () => {
      const { body } = await pageRest<{ space: Space }>(service, `${scene}/spaces`, {
        name: '对话提炼',
      })
      const space = body.space

      await page.goto(`${service.workspaceUrl ?? ''}#/spaces/${space.id}/materials`)
      await page.getByRole('button', { name: '粘贴对话文本' }).click()
      await page.getByLabel('标题（可选）').fill('梯度下降笔记')
      await page
        .getByLabel('对话内容')
        .fill(
          '学习者：为什么梯度下降需要合适的学习率？\n\nAgent：因为学习率太大容易震荡，太小会导致收敛很慢。',
        )
      await page.getByRole('button', { name: '导入为待确认理解' }).click()
      await page.getByText(/已导入 \d+ 条候选理解/).waitFor()

      const after = await stateOf(service, space.id)
      expect(after.pending.length).toBeGreaterThan(0)
    }, 120_000)

    it('imports an opened session directly from Agent Sessions into the chosen space', async () => {
      const { body } = await pageRest<{ space: Space }>(service, `${scene}/spaces`, {
        name: 'Agent 会话导入',
      })
      const space = body.space

      await page.goto(`${service.workspaceUrl ?? ''}#/agent-sessions`)
      await page.getByRole('button', { name: '位置编码与注意力' }).click()
      await page.getByLabel('导入到空间').selectOption(space.id)
      await page.getByRole('button', { name: '导入为待确认理解' }).click()
      await page.getByText(/已导入 \d+ 条候选理解/).waitFor()

      const after = await stateOf(service, space.id)
      expect(after.pending.length).toBeGreaterThan(0)

      await page.getByRole('button', { name: '前往待确认' }).click()
      await page.getByRole('heading', { name: '待确认' }).waitFor()
      expect(await page.locator('.pending > li').count()).toBeGreaterThan(0)
    }, 120_000)

    it('disables transcript import when the space is archived', async () => {
      const { body } = await pageRest<{ space: Space }>(service, `${scene}/spaces`, {
        name: '已归档空间',
      })
      const space = body.space
      await pageRest(service, `${scene}/spaces/update`, { space: space.id, archived: true })

      await page.goto(`${service.workspaceUrl ?? ''}#/spaces/${space.id}/materials`)
      await page.getByText('这个空间已归档，不能导入对话历史。').waitFor()
      expect(await page.getByRole('button', { name: '导入为待确认理解' }).count()).toBe(0)
    }, 120_000)
  },
)
