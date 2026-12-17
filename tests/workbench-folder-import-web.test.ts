import { SimulatedModel } from './simulated-model.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startService, type EpistemeService } from '@episteme/service'
import { workbenchProfile, type Space } from '@mindlink/workbench'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { installedBrowser } from './browser.js'
import { pageRest } from './rest.js'
import { builtWorkbenchPage } from './workbench-page.js'

/** Several files picked at once go in one by one, a dot each; a refused file does not stop the rest. */

const browser = await installedBrowser('the several-files upload journey')

describe.skipIf(browser === undefined)('picking several files at once', () => {
  let built: string
  let directory: string
  let service: EpistemeService

  beforeAll(async () => {
    built = await builtWorkbenchPage()
    directory = await mkdtemp(join(tmpdir(), 'mindlink-several-'))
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

  it('uploads each file in turn, marks the duplicate quietly, and names the refused ones', async () => {
    const space = (
      await pageRest<{ space: Space }>(service, '/scene/workbench/spaces', { name: '复习' })
    ).body.space
    const page = await (await browser!.newContext()).newPage()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(`${service.workspaceUrl ?? ''}#/spaces/${space.id}/materials`)
    const note = (name: string, text: string) => ({
      name,
      mimeType: 'text/markdown',
      buffer: Buffer.from(text),
    })
    await page
      .locator('.upload input')
      .setInputFiles([
        note('分词.md', '# 分词\n\n分词器把一句话切成词元，见 [[词表|词表的大小]]。'),
        note('注意力.md', '# 注意力\n\n注意力让每个词元看见其他词元。'),
        note('注意力副本.md', '# 注意力\n\n注意力让每个词元看见其他词元。'),
        { name: '扫描.pdf', mimeType: 'application/pdf', buffer: Buffer.from('not a pdf') },
        { name: '图.png', mimeType: 'image/png', buffer: Buffer.from('png') },
      ])
    const steps = page.getByRole('list', { name: '上传进度' }).getByRole('listitem')
    await page.locator('.upload-refusals').getByText('图.png').waitFor()
    await page.locator('.upload-refusals').getByText('扫描.pdf').waitFor()
    expect(await steps.count()).toBe(5)
    expect(await page.locator('.upload-steps li[data-state="duplicate"]').count()).toBe(1)
    await page
      .locator('.material-list')
      .getByRole('button', { name: '分词.md', exact: true })
      .click()
    await page.locator('.side').getByText('见 词表的大小。').waitFor()
    expect(errors).toEqual([])
    await page.context().close()
  }, 120_000)
  it('shows one line of counts instead of a dot per file for many files', async () => {
    const space = (
      await pageRest<{ space: Space }>(service, '/scene/workbench/spaces', { name: '整门课' })
    ).body.space
    const page = await (await browser!.newContext()).newPage()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(`${service.workspaceUrl ?? ''}#/spaces/${space.id}/materials`)
    await page.locator('.upload input').setInputFiles(
      Array.from({ length: 30 }, (_, index) => ({
        name: `第${index + 1}讲.md`,
        mimeType: 'text/markdown',
        // The 20th and the 30th repeat the 10th word for word.
        buffer: Buffer.from(`第${index === 19 || index === 29 ? 10 : index + 1}讲的内容。`),
      })),
    )
    const line = page.getByRole('status', { name: '上传进度' })
    await line.getByText('已加入 28 / 30，重复 2').waitFor()
    expect(await page.locator('.upload-steps').count()).toBe(0)
    await page
      .locator('.material-list')
      .getByRole('button', { name: '第1讲.md', exact: true })
      .waitFor()
    expect(errors).toEqual([])
    await page.context().close()
  }, 120_000)
})
