import { SimulatedModel } from './simulated-model.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startService, type EpistemeService } from '@episteme/service'
import { workbenchProfile } from '@mindlink/workbench'
import { type Page } from 'playwright-core'
import { installedBrowser } from './browser.js'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { builtWorkbenchPage } from './workbench-page.js'

/**
 * Reading a cited material in the source column: it reads as Markdown with the quote marked, and a passage the
 * person selects there becomes an understanding in their own words, which leads back to that passage.
 *
 * Like the other journeys, it drives an installed Edge or Chrome: skipped locally without one, a failure in CI.
 */

const browser = await installedBrowser('the own-words journey')
const HOOK_TIMEOUT = 60_000
const NOTES = `# 位置编码

位置编码把序列的顺序告诉模型。

# 注意力

注意力机制让词元彼此关联。

- **查询**和键决定权重
- 值向量按权重相加
`
const PICKED = '注意力机制让词元彼此关联。'
const WORDS = '注意力让每个词元按相关程度去看其他词元'

describe.skipIf(browser === undefined)('own words from the source column', () => {
  let built: string
  let directory: string
  let service: EpistemeService
  let page: Page
  const errors: string[] = []

  const side = () => page.getByRole('complementary', { name: '原文', exact: true })

  /** Selects `words` in the source column, the way a drag over the text would, inside one text node. */
  const select = async (words: string): Promise<void> => {
    await page.evaluate((target) => {
      const column = document.querySelector('aside[aria-label="原文"]')
      if (column === null) throw new Error('no source column')
      const walker = document.createTreeWalker(column, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const at = node.nodeValue?.indexOf(target) ?? -1
        if (at < 0) continue
        const range = document.createRange()
        range.setStart(node, at)
        range.setEnd(node, at + target.length)
        const selection = document.getSelection()
        selection?.removeAllRanges()
        selection?.addRange(range)
        document.dispatchEvent(new Event('selectionchange'))
        return
      }
      throw new Error(`no text “${target}” in the source column`)
    }, words)
  }

  /** Selects the passage until the column offers to write about it: its listener starts once the text is in. */
  const pick = async (words: string): Promise<void> => {
    const offer = side().getByRole('button', { name: '就这段写下我的理解', exact: true })
    await expect
      .poll(async () => {
        await select(words)
        return offer.count()
      })
      .toBe(1)
    await offer.click()
  }

  beforeAll(async () => {
    built = await builtWorkbenchPage()
  }, 180_000)

  afterAll(async () => {
    await browser?.close()
    await rm(built, { recursive: true, force: true, maxRetries: 5 })
  })

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'mindlink-own-words-web-'))
    errors.length = 0
    service = await startService({
      graph: join(directory, 'graph.db'),
      port: 0,
      profile: workbenchProfile({ model: new SimulatedModel() }),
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

  it('keeps words of their own about a selected passage, and leads back to it', async () => {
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
    await page.getByRole('button', { name: /查看引用 1：编码笔记\.md/ }).click()

    // The note reads as Markdown: headings, bold and a list, not the marks they are written with; the quote is marked.
    await side().getByRole('heading', { name: '注意力', exact: true }).waitFor()
    await side().locator('.markdown mark', { hasText: '位置编码把序列的顺序' }).first().waitFor()
    await side().locator('strong', { hasText: '查询' }).waitFor()
    await side().locator('li', { hasText: '值向量按权重相加' }).waitFor()
    expect(await side().textContent()).not.toContain('**')

    // Writing can be put off: nothing is kept.
    await pick(PICKED)
    await side().locator('.kept-quote', { hasText: PICKED }).waitFor()
    await side().getByRole('button', { name: '取消', exact: true }).click()
    await expect.poll(() => side().locator('textarea').count()).toBe(0)
    await page.getByRole('button', { name: '我的理解 0' }).waitFor()

    // A question is not an understanding yet; the person's own claim is kept, with no model involved.
    await pick(PICKED)
    const words = side().getByLabel('用你自己的话写下你怎么理解这段')
    await words.fill('注意力是做什么的？')
    await side().getByRole('button', { name: '记下这条理解', exact: true }).click()
    await side()
      .getByText(/这是一个问题/)
      .waitFor()
    await words.fill(WORDS)
    await side().getByRole('button', { name: '记下这条理解', exact: true }).click()
    await side().getByText('已记下。它在“我的理解”里，练习时会从这段原文出题。').waitFor()
    expect(await side().locator('mark', { hasText: PICKED }).count()).toBe(0)

    // It is held now, and it points back to the passage it rests on.
    await page.getByRole('button', { name: '我的理解 1' }).click()
    await page.locator('.node-row', { hasText: WORDS }).click()
    await page.locator('.node-label', { hasText: WORDS }).waitFor()
    await page.getByRole('button', { name: '回去看《编码笔记.md》里的这段', exact: true }).click()
    await side().locator('mark', { hasText: PICKED }).first().waitFor()
  }, 90_000)
})
