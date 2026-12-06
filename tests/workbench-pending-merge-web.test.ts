import { SimulatedModel } from './simulated-model.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startService, type EpistemeService } from '@episteme/service'
import { workbenchProfile, type Space } from '@mindlink/workbench'
import { type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { installedBrowser } from './browser.js'
import { mcpWire } from './mcp-wire.js'
import { pageRest } from './rest.js'
import { builtWorkbenchPage } from './workbench-page.js'

/**
 * Verifies impact preview and merge-to-existing-node in the classic Pending review page,
 * plus state-candidate impact preview and agree/disagree rules.
 */

const browser = await installedBrowser('the pending merge journey')
const HOOK_TIMEOUT = 60_000
const scene = '/scene/workbench'
const NOTES = `# 位置编码

位置编码把序列的顺序告诉模型。没有它，注意力机制看不出词的先后。

# 自注意力

注意力机制让词元根据查询和键的相似度加权。
`
const HELD_DOUBT = '校验和不对时必须停止恢复'

interface State {
  readonly nodes: readonly {
    readonly nodeId: string
    readonly label: string
    readonly understanding: readonly { readonly id: string; readonly level: string }[]
  }[]
  readonly pending: readonly {
    readonly id: string
    readonly proposal: { readonly label?: string }
  }[]
}

const stateOf = (service: EpistemeService, space: string): Promise<State> =>
  pageRest<State>(service, `${scene}/understanding?space=${space}`).then((reply) => reply.body)

async function seedPending(
  service: EpistemeService,
): Promise<{ readonly space: Space; readonly pendingLabel: string }> {
  const created = await pageRest<{ space: Space }>(service, `${scene}/spaces`, {
    name: '机器学习基础',
  })
  const space = created.body.space
  await pageRest(service, `${scene}/materials`, {
    space: space.id,
    fileName: '编码笔记.md',
    contentBase64: Buffer.from(NOTES).toString('base64'),
  })
  const asked = await pageRest<{ thread: string; reply: string }>(service, `${scene}/ask`, {
    space: space.id,
    question: '位置编码有什么用',
  })
  const offered = await pageRest<{ suggestions: readonly { id: string }[] }>(
    service,
    `${scene}/candidates`,
    { space: space.id, thread: asked.body.thread, reply: asked.body.reply },
  )
  const id = offered.body.suggestions[0]?.id ?? ''
  const pending = await stateOf(service, space.id)
  const pendingLabel = pending.pending.find((item) => item.id === id)?.proposal.label ?? ''
  return { space, pendingLabel }
}

async function seedDoubt(
  service: EpistemeService,
): Promise<{ readonly space: { readonly id: string }; readonly held: string }> {
  const host = mcpWire(() => service.mcpUrl, { name: 'Claude Code', version: '1' })
  let n = 0
  const made = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
    const result = await host.call(name, { submission: `s-${++n}`, ...args })
    if (result.isError === true) throw new Error(`${name}: ${JSON.stringify(result)}`)
    return result.structuredContent as T
  }
  const plain = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
    const result = await host.call(name, args)
    if (result.isError === true) throw new Error(`${name}: ${JSON.stringify(result)}`)
    return result.structuredContent as T
  }
  const { space } = await made<{ space: { id: string; scope: string } }>('learn_space_open', {
    name: '冲突回归',
  })
  const { thread } = await plain<{ thread: { id: string } }>('thread_open', {
    title: '第一天',
    scope: space.scope,
  })
  const started = await made<{
    plan: { id: string; version: number; steps: readonly { id: string }[] }
  }>('learn_plan_start', {
    space: space.id,
    topic: '崩溃恢复',
    thread: thread.id,
    steps: [{ activity: 'retell', label: '校验失败时怎么办' }],
  })
  const { plan } = await made<{
    plan: { id: string; version: number; steps: readonly { objective: string }[] }
  }>('learn_step', {
    plan: started.plan.id,
    planVersion: started.plan.version,
    step: started.plan.steps[0]?.id,
    action: 'enter',
  })
  const objective = plan.steps[0]?.objective ?? ''
  const { suggestion } = await plain<{ suggestion: { id: string } }>('propose', {
    kind: 'claim',
    label: HELD_DOUBT,
    rationale: '本人这样说',
    scope: space.scope,
  })
  await made('learn_observe', {
    plan: plan.id,
    planVersion: plan.version,
    objective,
    kind: 'candidate',
    suggestion: suggestion.id,
  })
  await pageRest(service, '/suggestions/decide', { id: suggestion.id, action: 'accept' })
  const { turn } = await plain<{ turn: { id: string } }>('thread_append', {
    thread: thread.id,
    speaker: 'learner',
    text: '校验和不对时跳过这条',
  })
  await made('learn_observe', {
    plan: plan.id,
    planVersion: plan.version,
    objective,
    kind: 'move',
    activity: 'retell',
    reason: '先让他自己说',
  })
  await made('learn_observe', {
    plan: plan.id,
    planVersion: plan.version,
    objective,
    kind: 'attempt',
    thread: thread.id,
    turn: turn.id,
    quote: '校验和不对时跳过这条',
    verdict: 'contradicts',
    reason: '依据协议第三节',
    diagnosis: '把校验失败当成可跳过',
  })
  return { space: { id: space.id }, held: HELD_DOUBT }
}

describe.skipIf(browser === undefined)(
  'pending impact preview and merge in classic workbench',
  () => {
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
      directory = await mkdtemp(join(tmpdir(), 'episteme-pending-merge-'))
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

    it.each([180, 400])(
      'preserves candidate words when merging into a %i-character node',
      async (length) => {
        const { space, pendingLabel } = await seedPending(service)
        const label = '原'.repeat(length)
        const created = await pageRest<{ node: { nodeId: string } }>(service, '/nodes', {
          label,
          kind: 'claim',
          scope: `workbench:${space.id}`,
        })
        const before = await stateOf(service, space.id)

        await page.goto(`${service.workspaceUrl ?? ''}#/spaces/${space.id}/review`)
        await page.getByText(/影响预览：接受后会把这条理解写入「机器学习基础」的理解网络/).waitFor()
        await page.getByRole('button', { name: '合并到已有节点', exact: true }).click()
        await page.getByLabel('选择已有节点').selectOption(created.body.node.nodeId)
        const combined = `${label}；${pendingLabel}`
        expect(await page.getByLabel('合并后的理解').textContent()).toBe(combined)

        if (length === 400) {
          const refused = page.waitForResponse((response) =>
            response.url().endsWith('/understanding/revise'),
          )
          await page.getByRole('button', { name: '确认合并', exact: true }).click()
          const response = await refused
          expect(response.ok()).toBe(false)
          await page.getByRole('alert').waitFor()
          expect(await page.getByRole('alert').textContent()).toContain('这条候选还在')
          await page.getByRole('button', { name: '合并到已有节点', exact: true }).waitFor()
          expect(await stateOf(service, space.id)).toEqual(before)
          badResponses.splice(0, 1)
        } else {
          await page.getByRole('button', { name: '确认合并', exact: true }).click()
          await page.getByText('没有待确认的内容').waitFor()
          const after = await stateOf(service, space.id)
          expect(after.nodes.some((node) => node.label === combined)).toBe(true)
          expect(after.pending).toHaveLength(0)
        }
      },
      120_000,
    )

    it('strips a trailing period before joining when merging into an existing node', async () => {
      const { space, pendingLabel } = await seedPending(service)
      const existingLabel = 'TD 用自举更新估计值。'
      const created = await pageRest<{ node: { nodeId: string } }>(service, '/nodes', {
        label: existingLabel,
        kind: 'claim',
        scope: `workbench:${space.id}`,
      })

      await page.goto(`${service.workspaceUrl ?? ''}#/spaces/${space.id}/review`)
      await page.getByText(/影响预览：接受后会把这条理解写入「机器学习基础」的理解网络/).waitFor()
      await page.getByRole('button', { name: '合并到已有节点', exact: true }).click()
      await page.getByLabel('选择已有节点').selectOption(created.body.node.nodeId)

      const expectedCombined = `TD 用自举更新估计值；${pendingLabel}`
      const shownCombined = await page.getByLabel('合并后的理解').textContent()
      expect(shownCombined).toBe(expectedCombined)
      expect(shownCombined).not.toContain('。；')

      await page.getByRole('button', { name: '确认合并', exact: true }).click()
      await page.getByText('没有待确认的内容').waitFor()
      const after = await stateOf(service, space.id)
      expect(after.nodes.some((node) => node.label === expectedCombined)).toBe(true)
      expect(after.pending).toHaveLength(0)
    }, 120_000)

    it('shows state-candidate impact preview and only offers agree or disagree', async () => {
      const { space, held } = await seedDoubt(service)
      const before = await stateOf(service, space.id)
      expect(before.pending).toHaveLength(1)

      await page.goto(`${service.workspaceUrl ?? ''}#/spaces/${space.id}/review`)
      await page.getByText(`影响预览：同意后会改变「${held}」这条已有理解的状态`).waitFor()
      await page.getByRole('button', { name: '同意，记下来', exact: true }).waitFor()
      await page.getByRole('button', { name: '不同意', exact: true }).waitFor()
      expect(await page.getByRole('button', { name: '改一改', exact: true }).count()).toBe(0)
      expect(await page.getByRole('button', { name: '合并到已有节点', exact: true }).count()).toBe(
        0,
      )

      await page.getByRole('button', { name: '同意，记下来', exact: true }).click()
      await page.getByText('没有待确认的内容').waitFor()
      const after = await stateOf(service, space.id)
      expect(after.nodes.length).toBe(before.nodes.length)
      expect(after.pending).toHaveLength(0)
      expect(
        after.nodes
          .find((node) => node.label === held)
          ?.understanding.find((entry) => entry.id === 'conflict')?.level,
      ).toBe('suspected')
    }, 120_000)
  },
)
