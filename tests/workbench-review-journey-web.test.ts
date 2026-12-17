import { SimulatedModel } from './simulated-model.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startService, type EpistemeService } from '@episteme/service'
import { workbenchProfile, type Space } from '@mindlink/workbench'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { installedBrowser } from './browser.js'
import { rest } from './rest.js'
import { builtWorkbenchPage } from './workbench-page.js'

/**
 * Finals review from start to end, in a browser: a whole Obsidian vault goes in through the folder picker, one
 * confirmed understanding is quizzed, a wrong answer leaves the red ring, and saying the question itself was wrong
 * takes the ring away again, along with the round that asks only the shaky ones.
 *
 * Like the other journeys, it drives an installed Edge or Chrome: skipped locally without one, a failure in CI.
 */

const browser = await installedBrowser('the review journey')
const VAULT = fileURLToPath(new URL('./obsidian-vault', import.meta.url))
const LABEL = '注意力用查询向量和键向量的点积决定权重'

describe.skipIf(browser === undefined)('reviewing for finals in a browser', () => {
  let built: string
  let directory: string
  let service: EpistemeService

  beforeAll(async () => {
    built = await builtWorkbenchPage()
    directory = await mkdtemp(join(tmpdir(), 'mindlink-review-'))
    service = await startService({
      graph: join(directory, 'graph.db'),
      port: 0,
      profile: workbenchProfile({ model: new SimulatedModel() }),
      workspace: built,
    })
  }, 180_000)

  afterAll(async () => {
    await browser?.close()
    await service?.close()
    await rm(built, { recursive: true, force: true, maxRetries: 5 })
    await rm(directory, { recursive: true, force: true, maxRetries: 5 })
  })

  it('imports a vault, quizzes what was confirmed, and lets a wrongly judged answer go', async () => {
    const scene = '/scene/workbench'
    const call = <T = Record<string, unknown>>(path: string, body?: unknown) =>
      rest<T>(service.apiUrl, path, body, service.humanToken)
    const { space } = (await call<{ space: Space }>(`${scene}/spaces`, { name: '期末复习' })).body
    const page = await (await browser!.newContext()).newPage()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))

    // The whole vault through the folder picker. A directory path fills each file's webkitRelativePath.
    await page.goto(`${service.workspaceUrl ?? ''}#/spaces/${space.id}/materials`)
    await page.locator('.folder-upload input').setInputFiles(VAULT)
    const materials = page.locator('.material-list')
    // The list reads again once the last file is in.
    await materials.getByRole('button', { name: '小型 GPT 的训练循环', exact: true }).waitFor()
    // The settings folder and the trash never become material; the copy of a note goes in as a duplicate.
    const steps = page.getByRole('list', { name: '上传进度' }).getByRole('listitem')
    expect(await steps.count()).toBe(4)
    expect(await page.locator('.upload-steps li[data-state="duplicate"]').count()).toBe(1)
    expect((await materials.locator('.material-title').allTextContents()).sort()).toEqual([
      '分词',
      '小型 GPT 的训练循环',
      '注意力',
    ])
    // Each note is titled by its heading, with the file it came from beside it.
    await materials.getByText('训练/小型GPT训练循环.md', { exact: false }).waitFor()

    // Obsidian's links read as their words; embeds and comments are gone.
    await materials.getByRole('button', { name: '注意力', exact: true }).click()
    const side = page.locator('.side')
    await side.getByText('见 缩放的理由 和 分词。').waitFor()
    for (const left of ['[[注意力', '![[', '%%']) {
      expect(await side.getByText(left).count()).toBe(0)
    }

    // One understanding confirmed from that material, the way a suggestion is accepted.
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

    await page.goto(`${page.url().replace(/#.*$/, '')}#/spaces/${space.id}/understanding`)
    await page.reload()
    const main = page.getByRole('main')
    await main.getByText(LABEL).first().waitFor()
    const ring = main.getByRole('img', { name: '练习时没答对' })
    expect(await ring.count()).toBe(0)
    // Nothing is shaky yet, so there is no round of shaky ones to ask for.
    const shakyOnly = main.getByRole('button', { name: '只考不稳的', exact: true })
    expect(await shakyOnly.count()).toBe(0)

    // A wrong answer: the red ring.
    await main.getByRole('button', { name: '考考我', exact: true }).click()
    await main.getByLabel('你的答案').fill('完全不对的词')
    await main.getByRole('button', { name: '提交答案', exact: true }).click()
    await main
      .locator('.quiz-result')
      .getByText(/没答对/)
      .waitFor()
    await ring.waitFor()

    // The question was the problem: the answer counts nowhere and the ring goes; taking it back brings it back.
    const dispute = main.getByRole('button', { name: '这道题有问题', exact: true })
    const undo = main.getByRole('button', { name: '撤回标记', exact: true })
    await dispute.click()
    await undo.waitFor()
    await main.getByText('你标记这道题有问题，不计入。').waitFor()
    await ring.waitFor({ state: 'detached' })
    await undo.click()
    await dispute.waitFor()
    await ring.waitFor()
    await dispute.click()
    await ring.waitFor({ state: 'detached' })

    // With nothing shaky left, a new round can only be the whole one.
    await main.getByRole('button', { name: '结束', exact: true }).click()
    await main.getByRole('button', { name: '考考我', exact: true }).waitFor()
    expect(await shakyOnly.count()).toBe(0)
    expect(await ring.count()).toBe(0)

    expect(errors).toEqual([])
    await page.context().close()
  }, 120_000)
})
