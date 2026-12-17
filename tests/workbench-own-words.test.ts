import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startService, type EpistemeService } from '@episteme/service'
import {
  ModelSettings,
  workbenchProfile,
  type AnkiExport,
  type Citation,
  type HeldNode,
  type NotesExport,
  type Space,
} from '@mindlink/workbench'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { pageBody, rest } from './rest.js'

/**
 * With no model set, a person reads a passage, writes what they make of it in their own words, and keeps that as an
 * understanding resting on the passage: it is practised from the passage, marked shaky after a wrong answer, points
 * back to the passage, and is exported with it.
 */

const scene = '/scene/workbench'
const NOTES = [
  '# 优化算法',
  '',
  '## 动量法',
  '',
  '动量法把过去的梯度累积起来，让更新方向更平稳。',
  '',
  '## Adam',
  '',
  'Adam算法使用指数加权移动平均值来估算梯度的动量和二次矩。',
  '在估计动量和二次矩时，Adam算法使用偏差校正来调整缓慢的启动速度。',
  '',
].join('\n')
const PICKED = '在估计动量和二次矩时，Adam算法使用偏差校正来调整缓慢的启动速度。'
const WORDS = '刚开始时动量估计偏向零，所以 Adam 要做偏差校正。'

let directory: string
let service: EpistemeService
let space: Space
let material: { id: string; version: number }

const call = <T>(path: string, body?: unknown) => pageBody<T>(service, path, body)
const raw = (path: string, body?: unknown) =>
  rest<{ code?: string; error?: string }>(service.apiUrl, path, body, service.humanToken)

interface Offered {
  readonly suggestions: readonly { readonly id: string }[]
  readonly message?: string
}

const write = (label: string, start: number, end: number, extra: Record<string, unknown> = {}) =>
  raw(`${scene}/candidates/passage`, {
    space: space.id,
    material: material.id,
    version: material.version,
    start,
    end,
    label,
    ...extra,
  })

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'mindlink-own-words-'))
  const settings = await ModelSettings.open(join(directory, 'model.json'))
  service = await startService({
    graph: join(directory, 'graph.db'),
    port: 0,
    profile: workbenchProfile({ model: settings, modelSettings: settings }),
  })
  space = (await call<{ space: Space }>(`${scene}/spaces`, { name: '优化' })).space
  const added = await call<{ id: string }>(`${scene}/materials`, {
    space: space.id,
    fileName: '优化.md',
    contentBase64: Buffer.from(NOTES).toString('base64'),
  })
  material = { id: added.id, version: 1 }
})

afterEach(async () => {
  await service.close()
  await rm(directory, { recursive: true, force: true, maxRetries: 5 })
})

it('says a round has only blanks because no model is set, in the words every step uses', async () => {
  const at = NOTES.indexOf(PICKED)
  const offered = await write(WORDS, at, at + PICKED.length)
  const { suggestions } = offered.body as unknown as Offered
  await call('/suggestions/decide', { id: suggestions[0]!.id, action: 'accept' })
  // Only through the API: the page asks for blanks only when no model is set.
  const round = await call<{ questions: { question: { kind: string } }[]; notice?: string }>(
    `${scene}/quiz/start`,
    { space: space.id, kinds: ['choice', 'short', 'cloze'] },
  )
  expect(round.questions.map((asked) => asked.question.kind)).toEqual(['cloze'])
  // Before: `模型暂时不可用，这一轮只出了填空题。`, as if a model had been set and failed.
  expect(round.notice).toMatch(/^还没有设置模型，所以这一轮只出了填空题。/u)
  expect(round.notice).not.toContain('暂时不可用')
  for (const works of ['填空题', 'Anki 卡片', '“模型”页']) expect(round.notice).toContain(works)
})

it('keeps words about a picked passage as the person’s own, resting on that passage, with no model', async () => {
  const at = NOTES.indexOf(PICKED)
  // A selection that takes in the line break before it: the passage is kept without it.
  const offered = await write(WORDS, at - 1, at + PICKED.length)
  expect(offered.status).toBe(200)
  const { suggestions } = offered.body as unknown as Offered
  expect(suggestions).toHaveLength(1)

  // Nothing is held until the person confirms it.
  const before = await call<{ nodes: HeldNode[]; pending: unknown[] }>(
    `${scene}/understanding?space=${space.id}`,
  )
  expect(before.nodes).toHaveLength(0)
  expect(before.pending).toHaveLength(1)
  await call('/suggestions/decide', { id: suggestions[0]!.id, action: 'accept' })

  const { nodes } = await call<{ nodes: HeldNode[] }>(`${scene}/understanding?space=${space.id}`)
  expect(nodes).toHaveLength(1)
  const node = nodes[0]!
  expect(node.label).toBe(WORDS)
  expect(node.origin).toMatchObject({ speaker: 'learner', basis: 'stated' })
  expect(node.wordsBy).toBe('person')
  expect(node.origin?.passage).toMatchObject({
    materialId: material.id,
    title: '优化.md',
    materialVersion: 1,
    start: at,
    end: at + PICKED.length,
    line: 10,
    section: 'Adam',
    quote: PICKED,
  })
  expect(node.topics).toEqual([{ materialId: material.id, title: '优化.md', section: 'Adam' }])

  // Practised from the passage it rests on, a blank needing no model.
  const round = await call<{
    questions: { attempt: string; node: string; question: { kind: string; prompt: string } }[]
  }>(`${scene}/quiz/start`, { space: space.id, topic: { materialId: material.id } })
  expect(round.questions).toHaveLength(1)
  const asked = round.questions[0]!
  expect(asked.question.kind).toBe('cloze')
  expect(asked.question.prompt).toContain('____')
  expect(PICKED.replace(/\s/gu, '')).toContain(
    asked.question.prompt
      .replace(/^填空：/u, '')
      .split('____')[0]!
      .replace(/\s/gu, ''),
  )

  // A wrong answer marks it shaky and points back to the passage.
  const answered = await call<{ correct: boolean; feedback: { citations: Citation[] } }>(
    `${scene}/quiz/answer`,
    { attempt: asked.attempt, response: '不知道' },
  )
  expect(answered.correct).toBe(false)
  expect(answered.feedback.citations[0]).toMatchObject({
    materialId: material.id,
    start: at,
    quote: PICKED,
  })
  const { standings } = await call<{ standings: { node: string; status: string }[] }>(
    `${scene}/quiz/standing?space=${space.id}`,
  )
  expect(standings).toEqual([expect.objectContaining({ node: node.nodeId, status: 'shaky' })])

  // Exported with the passage and where it is.
  const notes = await call<NotesExport>(`${scene}/understanding/export?space=${space.id}`)
  const note = notes.files.find((file) => file.path.startsWith('理解/'))
  expect(note?.text).toContain(WORDS)
  expect(note?.text).toContain(`> ${PICKED}`)
  expect(note?.text).toContain('材料《优化.md》第 10 行')
  expect(note?.text).toContain('topics: ["Adam"]')
  expect(notes.files.some((file) => file.path === '主题/Adam.md')).toBe(true)

  const anki = await call<AnkiExport>(`${scene}/understanding/anki?space=${space.id}&only=shaky`)
  expect(anki.count).toBe(1)
  expect(anki.text).toContain(WORDS)
  expect(anki.text).toContain(PICKED)
  expect(anki.text).toContain('《优化.md》')
  expect(anki.text).toMatch(/\tshaky|_shaky| shaky/u)
})

it('refuses a passage it cannot keep as the person read it', async () => {
  const at = NOTES.indexOf(PICKED)
  const end = at + PICKED.length
  const refused = async (
    expected: string,
    label: string,
    start: number,
    to: number,
    extra?: Record<string, unknown>,
  ) => {
    const reply = await write(label, start, to, extra)
    expect(reply.status, JSON.stringify(reply.body)).toBeGreaterThanOrEqual(400)
    expect(reply.body.code).toBe(expected)
  }
  await refused('question_not_understanding', 'Adam 为什么要做偏差校正？', at, end)
  await refused('material_changed', WORDS, at, end, { version: 2 })
  await refused('empty_passage', WORDS, NOTES.indexOf('\n\n'), NOTES.indexOf('\n\n') + 2)
  await refused('invalid_request', WORDS, end, at)
  await refused('invalid_request', WORDS, 0, NOTES.length + 1)
  await refused('invalid_request', '  ', at, end)

  // Another space's material is not this space's source.
  const other = (await call<{ space: Space }>(`${scene}/spaces`, { name: '别处' })).space
  const elsewhere = await raw(`${scene}/candidates/passage`, {
    space: other.id,
    material: material.id,
    start: at,
    end,
    label: WORDS,
  })
  expect(elsewhere.body.code).toBe('unknown_material')

  const { nodes, pending } = await call<{ nodes: unknown[]; pending: unknown[] }>(
    `${scene}/understanding?space=${space.id}`,
  )
  expect(nodes).toHaveLength(0)
  expect(pending).toHaveLength(0)
})

it('exports words typed in directly with when they were saved and the passage their quiz is cut from', async () => {
  const typed = 'Adam 用偏差校正来调整缓慢的启动速度。'
  const before = Date.now()
  const saved = await call<{ node: { nodeId: string } }>('/nodes', {
    label: typed,
    kind: 'claim',
    scope: `workbench:${space.id}`,
  })
  // What the page does next: keep when it was saved, once.
  const { savedAt } = await call<{ savedAt: number }>(`${scene}/understanding/saved`, {
    space: space.id,
    node: saved.node.nodeId,
  })
  expect(
    (
      await call<{ savedAt: number }>(`${scene}/understanding/saved`, {
        space: space.id,
        node: saved.node.nodeId,
      })
    ).savedAt,
  ).toBe(savedAt)
  const notes = await call<NotesExport>(`${scene}/understanding/export?space=${space.id}`)
  const note = notes.files.find((file) => file.path.startsWith('理解/'))?.text ?? ''
  expect(note).toContain(`id: ${JSON.stringify(saved.node.nodeId)}`)
  expect(note).not.toContain('null')
  const confirmed = /^confirmed: (.+)$/mu.exec(note)?.[1]
  expect(confirmed).toBeDefined()
  expect(Date.parse(confirmed!)).toBe(savedAt)
  expect(savedAt).toBeGreaterThanOrEqual(before)
  expect(note).toContain('topics: ["Adam"]')
  expect(note).toContain('source: ["优化.md"]')
  // The sentences its card shows, not the whole passage searched, and the line they start on.
  expect(note).toMatch(new RegExp(`^> .*${PICKED}$`, 'mu'))
  expect(note).not.toContain('# 优化算法')
  expect(note).toContain('材料《优化.md》第 9 行')

  // The same passage as its Anki card.
  const anki = await call<AnkiExport>(`${scene}/understanding/anki?space=${space.id}`)
  expect(anki.text).toContain(PICKED)
})

it('leaves out a source it cannot find, and still marks a save with no recorded time confirmed', async () => {
  await call('/nodes', {
    label: '完全无关的一句话：猫喜欢晒太阳。',
    kind: 'claim',
    scope: `workbench:${space.id}`,
  })
  const notes = await call<NotesExport>(`${scene}/understanding/export?space=${space.id}`)
  const note = notes.files.find((file) => file.path.startsWith('理解/'))?.text ?? ''
  expect(note).toMatch(/^confirmed: true$/mu)
  expect(note).not.toMatch(/null|^source:|## 来源/mu)
  // Only a node the person saved themselves in that space.
  const refused = await raw(`${scene}/understanding/saved`, { space: space.id, node: 'claim_404' })
  expect(refused.body.code).toBe('unknown_node')
})
