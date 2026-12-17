import { SimulatedModel } from './simulated-model.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addPerson, addToken, startService, type EpistemeService } from '@episteme/service'
import { MAX_READ, workbenchProfile, type HeldNode, type Space } from '@mindlink/workbench'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mcpWire, type ToolResult } from './mcp-wire.js'
import { pdfOf } from './pdf.js'
import { rest } from './rest.js'

/**
 * An outside agent helping a person review, over MCP: it finds passages in the person's materials, reads what went
 * wrong in practice and reads around a passage, all within the person's own space. It answers nothing, writes nothing,
 * and has no way to confirm anything or to answer a quiz for them.
 */

const NOTES = `# 大模型入门

## 注意力

注意力让每个位置按相关程度汇总其他位置的信息。查询和键的点积决定权重，权重再去加权求和值向量。

## 训练循环

一个最小的训练循环反复做四件事：取一批文本，算出预测下一个词元的交叉熵损失，反向传播求梯度，再让优化器更新参数。

## 附录

${'这一段只是为了让材料足够长，好检验一次最多读多少字。'.repeat(220)}
`

const OTHER = `# 梅的笔记

## 注意力

梅自己写的注意力笔记：查询和键的点积决定权重。
`

const SCENE = '/scene/workbench'

let directory: string
let service: EpistemeService
let lin: { token: string; agent: string }
let mei: { token: string; agent: string }

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'mindlink-mcp-review-'))
  const users = join(directory, 'users.json')
  const person = async (name: string) => {
    const id = await addPerson(users, name)
    return {
      token: await addToken(users, id, 'human', 'workbench'),
      agent: await addToken(users, id, 'agent', `${name} 的 Agent`),
    }
  }
  lin = await person('林')
  mei = await person('梅')
  service = await startService({
    port: 0,
    graph: join(directory, 'shared.db'),
    profile: workbenchProfile({ model: new SimulatedModel() }),
    mode: 'shared',
    users,
    publicOrigin: 'https://workbench.example.edu',
  })
})

afterEach(async () => {
  await service.close()
  await rm(directory, { recursive: true, force: true, maxRetries: 5 })
})

const call = <T = Record<string, unknown>>(token: string, path: string, body?: unknown) =>
  rest<T & { readonly code?: string }>(service.apiUrl, path, body, token)

/** A space of the person's with one material in it. */
async function spaceWith(token: string, name: string, notes: string) {
  const { space } = (await call<{ space: Space }>(token, `${SCENE}/spaces`, { name })).body
  const added = await call<{ id: string }>(token, `${SCENE}/materials`, {
    space: space.id,
    fileName: `${name}.md`,
    contentBase64: Buffer.from(notes).toString('base64'),
  })
  expect(added.status).toBe(200)
  return { space, material: added.body.id }
}

function agent(token: string) {
  const wire = mcpWire(() => service.mcpUrl, { name: 'Review Agent', version: '1' })
  const headers = { authorization: `Bearer ${token}` }
  return {
    call: (name: string, args: Record<string, unknown>): Promise<ToolResult> =>
      wire.call(name, args, {}, { headers }),
    names: async (): Promise<string[]> => {
      const { body } = await wire.rpc('tools/list', {}, { headers })
      return ((body['result'] as { tools: { name: string }[] }).tools ?? [])
        .map((tool) => tool.name)
        .sort()
    },
  }
}

const textOf = (result: ToolResult): string =>
  result.content?.map((part) => part.text).join('\n') ?? ''

const codeOf = (result: ToolResult): string | undefined =>
  (result.structuredContent?.['code'] as string | undefined) ?? textOf(result)

describe('review tools over MCP', () => {
  it('lists the review reads beside the other tools, and nothing that decides', async () => {
    const names = await agent(lin.agent).names()
    expect(names).toEqual(
      [
        'course_hotspots',
        'distill',
        'expand',
        'items_due',
        'learn_context',
        'learn_observe',
        'learn_plan_change',
        'learn_plan_start',
        'learn_space_open',
        'learn_step',
        'project_list',
        'project_open',
        'project_update',
        'propose',
        'read_material',
        'recall',
        'recent_turns',
        'reflect',
        'review_standing',
        'search_passages',
        'skill_read',
        'state_gaps',
        'thread_append',
        'thread_fork',
        'thread_open',
        'thread_summarize',
        'workflow_next',
        'workflow_report',
      ].sort(),
    )
    expect(names.some((name) => /decide|confirm|accept|answer/.test(name))).toBe(false)
  })

  it('finds passages in the person’s own space, as sources and not an answer, writing nothing', async () => {
    const { space, material } = await spaceWith(lin.token, '林的复习', NOTES)
    const threadsBefore = await call<{ sessions: unknown[] }>(
      lin.token,
      `${SCENE}/sessions?space=${space.id}`,
    )
    const found = await agent(lin.agent).call('search_passages', {
      space: space.id,
      question: '注意力的权重是怎么来的',
    })
    expect(found.isError, textOf(found)).not.toBe(true)
    const passages = found.structuredContent?.['passages'] as {
      materialId: string
      title: string
      line: number
      start: number
      end: number
      quote: string
    }[]
    expect(passages.length).toBeGreaterThan(0)
    expect(passages[0]).toMatchObject({ materialId: material, title: '林的复习.md' })
    expect(passages[0]?.quote).toContain('点积决定权重')
    expect(NOTES.slice(passages[0]?.start, passages[0]?.end)).toBe(passages[0]?.quote)
    expect(passages[0]?.line).toBeGreaterThan(0)
    expect(found.structuredContent).not.toHaveProperty('answer')
    expect(textOf(found)).toContain('not an answer')

    // Asking found passages and said nothing in the person's conversation, and proposed nothing.
    const threadsAfter = await call<{ sessions: unknown[] }>(
      lin.token,
      `${SCENE}/sessions?space=${space.id}`,
    )
    expect(threadsAfter.body).toEqual(threadsBefore.body)
    const pending = await call<{ suggestions: unknown[] }>(lin.token, '/suggestions')
    expect(pending.body.suggestions).toEqual([])

    const nothing = await agent(lin.agent).call('search_passages', {
      space: space.id,
      question: '量子色动力学的渐近自由',
    })
    expect(nothing.structuredContent?.['passages']).toEqual([])
  })

  it('says so when the materials are not open yet, rather than finding nothing', async () => {
    const { space } = (await call<{ space: Space }>(lin.token, `${SCENE}/spaces`, { name: '空' }))
      .body
    const early = await agent(lin.agent).call('search_passages', {
      space: space.id,
      question: '注意力',
    })
    expect(early.isError).toBe(true)
    expect(codeOf(early)).toContain('materials_not_ready')
  })

  it('refuses another person’s space and material', async () => {
    const own = await spaceWith(lin.token, '林的复习', NOTES)
    const theirs = await spaceWith(mei.token, '梅的复习', OTHER)
    const linsAgent = agent(lin.agent)

    for (const [name, args] of [
      ['search_passages', { space: theirs.space.id, question: '点积决定权重' }],
      ['review_standing', { space: theirs.space.id }],
      ['read_material', { space: theirs.space.id, material: theirs.material }],
    ] as const) {
      const refused = await linsAgent.call(name, args)
      expect(refused.isError, name).toBe(true)
      expect(codeOf(refused), name).toContain('unknown_space')
    }
    // Mei's material named from Lin's own space is not there either.
    const crossed = await linsAgent.call('read_material', {
      space: own.space.id,
      material: theirs.material,
    })
    expect(crossed.isError).toBe(true)
    expect(codeOf(crossed)).toContain('unknown_material')
    // And Lin's search never reaches Mei's words.
    const found = await linsAgent.call('search_passages', {
      space: own.space.id,
      question: '梅自己写的注意力笔记',
    })
    for (const passage of found.structuredContent?.['passages'] as { quote: string }[]) {
      expect(passage.quote).not.toContain('梅自己写的')
    }
  })

  it('refuses another person’s space even when its id is written into the caller’s own records', async () => {
    const theirs = await spaceWith(lin.token, '林的复习', NOTES)
    // Anyone, even an agent's credential, can keep a record of their own under any key. A copy of Lin's space record
    // in Mei's records makes Mei no owner of that space or its materials.
    const forged = await fetch(`${service.apiUrl}/scene-records/learn/space/${theirs.space.id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${mei.agent}` },
      body: JSON.stringify({ value: theirs.space }),
    })
    expect(forged.status).toBe(200)
    const meisAgent = agent(mei.agent)
    const read = await meisAgent.call('read_material', {
      space: theirs.space.id,
      material: theirs.material,
    })
    expect(read.isError).toBe(true)
    expect(textOf(read)).not.toContain('注意力让每个位置')
    const found = await meisAgent.call('search_passages', {
      space: theirs.space.id,
      question: '查询和键的点积决定权重',
    })
    expect(JSON.stringify(found.structuredContent ?? {})).not.toContain('点积')
    expect(textOf(found)).not.toContain('点积决定权重')
  })

  it('reads a material in bounded stretches', async () => {
    const { space, material } = await spaceWith(lin.token, '林的复习', NOTES)
    const linsAgent = agent(lin.agent)
    const first = await linsAgent.call('read_material', { space: space.id, material })
    expect(first.isError, textOf(first)).not.toBe(true)
    const read = first.structuredContent as {
      text: string
      start: number
      end: number
      next: number
      line: number
    }
    expect(read.start).toBe(0)
    expect(read.text.length).toBe(MAX_READ)
    expect(read.text).toBe(NOTES.slice(0, MAX_READ))
    expect(read.next).toBe(MAX_READ)
    expect(read.line).toBe(1)

    const rest_ = await linsAgent.call('read_material', {
      space: space.id,
      material,
      start: read.next,
    })
    const tail = rest_.structuredContent as { text: string; next?: number }
    expect(tail.text).toBe(NOTES.slice(MAX_READ, MAX_READ * 2))

    const short = await linsAgent.call('read_material', {
      space: space.id,
      material,
      start: 10,
      end: 30,
    })
    expect((short.structuredContent as { text: string }).text).toBe(NOTES.slice(10, 30))
    expect(short.structuredContent).not.toHaveProperty('next')

    for (const args of [
      { start: 30, end: 10 },
      { start: NOTES.length + 5 },
      { page: 1 },
      { page: 1, start: 0 },
    ]) {
      const refused = await linsAgent.call('read_material', { space: space.id, material, ...args })
      expect(refused.isError, JSON.stringify(args)).toBe(true)
    }
  })

  it('reads a page of a PDF with no text as an empty page, not a stretch that ends before it starts', async () => {
    const { space } = (await call<{ space: Space }>(lin.token, `${SCENE}/spaces`, { name: '讲义' }))
      .body
    const pdf = pdfOf([
      'Attention mixes the tokens of a sequence by weights.',
      '',
      'Positional encoding adds the order back to the tokens.',
    ])
    const added = await call<{ id: string }>(lin.token, `${SCENE}/materials`, {
      space: space.id,
      fileName: 'slides.pdf',
      contentBase64: Buffer.from(pdf).toString('base64'),
    })
    expect(added.status, JSON.stringify(added.body)).toBe(200)
    const linsAgent = agent(lin.agent)
    const read = (page: number) =>
      linsAgent.call('read_material', { space: space.id, material: added.body.id, page })
    const third = await read(3)
    expect(third.isError, textOf(third)).not.toBe(true)
    expect((third.structuredContent as { text: string }).text).toContain('Positional encoding')
    const empty = await read(2)
    expect(empty.isError, textOf(empty)).not.toBe(true)
    expect(empty.structuredContent).toMatchObject({ page: 2, text: '', empty_page: true })
    expect(textOf(empty)).toContain('no text')
    const beyond = await read(9)
    expect(beyond.isError).toBe(true)
    expect(codeOf(beyond)).toContain('unknown_page')
  })

  it('reads what went wrong in a quiz, and cannot answer or confirm for the person', async () => {
    const { space, material } = await spaceWith(lin.token, '林的复习', NOTES)
    const words = '注意力用查询和键的点积决定权重'
    const asked = (
      await call<{ thread: string; turn: string }>(lin.token, `${SCENE}/ask`, {
        space: space.id,
        question: words,
      })
    ).body
    const submitted = await call<{ suggestions: { id: string }[] }>(
      lin.token,
      `${SCENE}/candidates/turn`,
      { space: space.id, thread: asked.thread, turn: asked.turn },
    )
    const suggestion = submitted.body.suggestions[0]?.id
    if (suggestion === undefined) throw new Error(JSON.stringify(submitted.body))

    // The agent cannot confirm it; only the person can.
    expect(
      (await call(lin.agent, '/suggestions/decide', { id: suggestion, action: 'accept' })).status,
    ).toBe(403)
    expect(
      (await call(lin.token, '/suggestions/decide', { id: suggestion, action: 'accept' })).status,
    ).toBe(200)
    const held = (
      await call<{ nodes: HeldNode[] }>(lin.token, `${SCENE}/understanding?space=${space.id}`)
    ).body.nodes.find((node) => node.label === words)
    if (held === undefined) throw new Error('not held')

    const linsAgent = agent(lin.agent)
    const untested = await linsAgent.call('review_standing', { space: space.id })
    expect(untested.structuredContent).toMatchObject({
      counts: { shaky: 0, untested: 1, steady: 0 },
      shaky: [],
    })

    // A quiz is the person's: the agent can neither start one nor answer one, nor write own words from a passage.
    expect((await call(lin.agent, `${SCENE}/quiz/start`, { space: space.id })).status).toBe(403)
    const round = await call<{ questions: { attempt: string; node: string }[] }>(
      lin.token,
      `${SCENE}/quiz/start`,
      { space: space.id },
    )
    const question = round.body.questions.find((each) => each.node === held.nodeId)
    if (question === undefined) throw new Error(JSON.stringify(round.body))
    expect(
      (
        await call(lin.agent, `${SCENE}/quiz/answer`, {
          attempt: question.attempt,
          response: '点积',
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await call(lin.agent, `${SCENE}/candidates/passage`, {
          space: space.id,
          material,
          start: 0,
          end: 10,
          label: '代人写的理解',
        })
      ).status,
    ).toBe(403)
    const answered = await call(lin.token, `${SCENE}/quiz/answer`, {
      attempt: question.attempt,
      response: '完全不对的词',
    })
    expect(answered.status).toBe(200)

    const standing = await linsAgent.call('review_standing', { space: space.id })
    expect(standing.isError, textOf(standing)).not.toBe(true)
    const shaky = standing.structuredContent?.['shaky'] as {
      nodeId: string
      label: string
      latest: { response: string; outcome: string; question: Record<string, unknown> }
      source: { materialId: string; quote: string; start: number; end: number }
    }[]
    expect(standing.structuredContent?.['counts']).toEqual({ shaky: 1, untested: 0, steady: 0 })
    expect(shaky).toHaveLength(1)
    expect(shaky[0]).toMatchObject({
      nodeId: held.nodeId,
      label: words,
      latest: { response: '完全不对的词', outcome: 'wrong' },
      source: { materialId: material },
    })
    // The key stays on the service.
    expect(shaky[0]?.latest.question).not.toHaveProperty('answer')
    expect(NOTES.slice(shaky[0]?.source.start, shaky[0]?.source.end)).toBe(shaky[0]?.source.quote)
    // Reading it confirmed nothing new and left the standing as it was.
    expect(
      (
        await call<{ standings: { status: string }[] }>(
          lin.token,
          `${SCENE}/quiz/standing?space=${space.id}`,
        )
      ).body.standings.map((each) => each.status),
    ).toEqual(['shaky'])

    // A new question on the same item, still open: the passage would give its blank away to whoever relays it.
    const again = await call<{
      questions: { attempt: string; node: string; question: { kind: string; prompt: string } }[]
    }>(lin.token, `${SCENE}/quiz/start`, { space: space.id, only: 'shaky' })
    const open = again.body.questions.find((each) => each.node === held.nodeId)
    if (open === undefined) throw new Error(JSON.stringify(again.body))
    expect(open.question.kind).toBe('cloze')
    const whole = shaky[0]?.source.quote ?? ''
    // What the blank covers: the words the prompt's sentence leaves out of the passage.
    const [before = '', after = ''] = open.question.prompt.replace(/^填空：/, '').split('____')
    const key = whole.slice(
      whole.indexOf(before) + before.length,
      after === '' ? undefined : whole.indexOf(after, whole.indexOf(before) + before.length),
    )
    expect(key.length).toBeGreaterThan(0)
    const masked = await linsAgent.call('review_standing', { space: space.id })
    const [item] = masked.structuredContent?.['shaky'] as {
      source: { quote: string }
      source_masked?: string
    }[]
    expect(item?.source_masked).toBe('quiz_open')
    expect(item?.source.quote).toContain('____')
    expect(item?.source.quote).not.toContain(key)
    expect(JSON.stringify(masked.structuredContent)).not.toContain(key)

    // Answered, the passage is whole again.
    await call(lin.token, `${SCENE}/quiz/answer`, { attempt: open.attempt, response: '又不对' })
    const after_ = await linsAgent.call('review_standing', { space: space.id })
    const [whole_] = after_.structuredContent?.['shaky'] as { source: { quote: string } }[]
    expect(whole_?.source.quote).toBe(whole)

    // A question of another kind has its answer anywhere in the passage: the passage is left out while it is open.
    // The simulated model writes no such question, so the person's own record of one is kept as a round keeps it.
    const short = {
      id: 'qz_short',
      space: space.id,
      node: held.nodeId,
      label: words,
      round: 'qr_short',
      question: {
        kind: 'short',
        prompt: '权重从哪里来？',
        citation: { ...shaky[0]?.source, n: 1 },
      },
      askedAt: Date.now(),
    }
    const kept = await fetch(`${service.apiUrl}/scene-records/learn/quiz/${short.id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${lin.token}` },
      body: JSON.stringify({ value: short }),
    })
    expect(kept.status).toBe(200)
    const hidden = await linsAgent.call('review_standing', { space: space.id })
    const [withheld] = hidden.structuredContent?.['shaky'] as Record<string, unknown>[]
    expect(withheld).toMatchObject({ nodeId: held.nodeId, source_hidden: 'quiz_open' })
    expect(withheld).not.toHaveProperty('source')
    expect(JSON.stringify(hidden.structuredContent)).not.toContain(whole)
  })

  it('masks or leaves out an open quiz question’s words in search_passages and read_material too', async () => {
    const { space, material } = await spaceWith(lin.token, '林的复习', NOTES)
    const linsAgent = agent(lin.agent)
    const question = '注意力里查询和键的点积决定什么'
    const sentence = '查询和键的点积决定权重'
    const found = async () => {
      const result = await linsAgent.call('search_passages', { space: space.id, question })
      expect(result.isError, textOf(result)).not.toBe(true)
      return result
    }
    const passagesOf = (result: ToolResult) =>
      result.structuredContent?.['passages'] as Record<string, unknown>[]
    const before = await found()
    const passage = passagesOf(before).find((each) => String(each['quote']).includes(sentence)) as
      | { materialId: string; start: number; end: number; quote: string; title: string }
      | undefined
    if (passage === undefined) throw new Error(textOf(before))
    expect(passage.materialId).toBe(material)
    const stretch = { space: space.id, material, start: 0, end: passage.end + 40 }
    const read = (args: Record<string, unknown>) => linsAgent.call('read_material', args)
    const whole = await read(stretch)
    expect(whole.structuredContent?.['text']).toBe(NOTES.slice(0, passage.end + 40))
    // A stretch past the passage, at the material's end.
    const last = NOTES.length - 100
    expect(last).toBeGreaterThan(passage.end)
    const far = { space: space.id, material, start: last, end: NOTES.length }
    const farText = NOTES.slice(last)

    const keep = async (id: string, kind: string, answer?: string, answeredAt?: number) => {
      const kept = await fetch(`${service.apiUrl}/scene-records/learn/quiz/${id}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${lin.token}` },
        body: JSON.stringify({
          value: {
            id,
            space: space.id,
            node: 'n_open',
            label: sentence,
            round: 'qr_open',
            question: {
              kind,
              prompt: kind === 'cloze' ? '填空：查询和键的____决定权重' : '权重从哪里来？',
              ...(answer === undefined ? {} : { answer }),
              citation: { ...passage, n: 1 },
            },
            askedAt: Date.now(),
            ...(answeredAt === undefined ? {} : { response: '不知道', answeredAt }),
          },
        }),
      })
      expect(kept.status).toBe(200)
    }

    // An open blank: its words are masked wherever either tool would return them, and nothing else changes.
    await keep('qz_open_cloze', 'cloze', '点积')
    const masked = await found()
    const maskedPassage = passagesOf(masked).find((each) => each['start'] === passage.start)
    expect(maskedPassage).toMatchObject({ masked: 'quiz_open', start: passage.start })
    expect(String(maskedPassage?.['quote'])).toContain('查询和键的____决定权重')
    expect(JSON.stringify(masked.structuredContent)).not.toContain('点积')
    expect(textOf(masked)).not.toContain('点积')
    const maskedRead = await read(stretch)
    expect(maskedRead.structuredContent).toMatchObject({
      masked: 'quiz_open',
      start: 0,
      end: passage.end + 40,
    })
    expect(maskedRead.structuredContent?.['text']).toBe(
      NOTES.slice(0, passage.end + 40).replace('点积', '____'),
    )
    expect(textOf(maskedRead)).not.toContain('点积')
    // A stretch whose start cuts through the blank's words still shows none of them.
    const cut = NOTES.indexOf('点积') + 1
    const cutRead = await read({ space: space.id, material, start: cut, end: cut + 20 })
    expect(cutRead.structuredContent?.['text']).toBe(`____${NOTES.slice(cut + 1, cut + 20)}`)
    expect((await read(far)).structuredContent?.['text']).toBe(farText)

    // Any other open question: the passage's words are left out, and the rest is kept.
    await keep('qz_open_short', 'short')
    const hidden = await found()
    const hiddenPassage = passagesOf(hidden).find((each) => each['start'] === passage.start)
    expect(hiddenPassage).toMatchObject({
      hidden: 'quiz_open',
      materialId: material,
      start: passage.start,
      end: passage.end,
      title: passage.title,
    })
    expect(hiddenPassage).not.toHaveProperty('quote')
    expect(JSON.stringify(hidden.structuredContent)).not.toContain(sentence)
    expect(textOf(hidden)).not.toContain(sentence)
    const hiddenRead = await read(stretch)
    expect(hiddenRead.structuredContent).toMatchObject({ hidden: 'quiz_open', start: 0 })
    const hiddenText = String(hiddenRead.structuredContent?.['text'])
    expect(hiddenText.startsWith(NOTES.slice(0, passage.start))).toBe(true)
    expect(hiddenText.endsWith(NOTES.slice(passage.end, passage.end + 40))).toBe(true)
    expect(hiddenText).not.toContain(sentence)
    expect(textOf(hiddenRead)).not.toContain(sentence)
    expect((await read(far)).structuredContent?.['text']).toBe(farText)

    // Answered, the words are whole again.
    await keep('qz_open_cloze', 'cloze', '点积', Date.now())
    await keep('qz_open_short', 'short', undefined, Date.now())
    expect(passagesOf(await found())).toEqual(passagesOf(before))
    expect((await read(stretch)).structuredContent).toEqual(whole.structuredContent)
  })

  it('masks an open blank in a hard-wrapped passage, where the line break falls inside its words', async () => {
    const wrapped = NOTES.replace(
      '注意力让每个位置按相关程度汇总其他位置的信息。查询和键的点积决定权重，',
      '注意力让每个位置按相关程度汇总其他位\n置的信息。查询和键的点积决定\n  权重，',
    )
    const { space } = await spaceWith(lin.token, '林的复习', wrapped)
    const words = '注意力用查询和键的点积决定权重'
    const asked = (
      await call<{ thread: string; turn: string }>(lin.token, `${SCENE}/ask`, {
        space: space.id,
        question: words,
      })
    ).body
    const submitted = await call<{ suggestions: { id: string }[] }>(
      lin.token,
      `${SCENE}/candidates/turn`,
      { space: space.id, thread: asked.thread, turn: asked.turn },
    )
    const suggestion = submitted.body.suggestions[0]?.id
    if (suggestion === undefined) throw new Error(JSON.stringify(submitted.body))
    await call(lin.token, '/suggestions/decide', { id: suggestion, action: 'accept' })
    const held = (
      await call<{ nodes: HeldNode[] }>(lin.token, `${SCENE}/understanding?space=${space.id}`)
    ).body.nodes.find((node) => node.label === words)
    if (held === undefined) throw new Error('not held')
    const round = await call<{ questions: { attempt: string; node: string }[] }>(
      lin.token,
      `${SCENE}/quiz/start`,
      { space: space.id },
    )
    const question = round.body.questions.find((each) => each.node === held.nodeId)
    if (question === undefined) throw new Error(JSON.stringify(round.body))
    await call(lin.token, `${SCENE}/quiz/answer`, {
      attempt: question.attempt,
      response: '完全不对的词',
    })
    const linsAgent = agent(lin.agent)
    const standing = await linsAgent.call('review_standing', { space: space.id })
    const [item] = standing.structuredContent?.['shaky'] as {
      source: { quote: string; materialId: string; start: number; end: number; title: string }
    }[]
    if (item === undefined) throw new Error(textOf(standing))
    expect(item.source.quote).toContain('其他位\n置')

    // Open blanks whose words the passage breaks across a line, as a round cut from the sentence read whole keeps them.
    for (const [id, answer] of [
      ['qz_wrapped_cjk', '其他位置'],
      ['qz_wrapped_more', '决定权重'],
    ] as const) {
      const kept = await fetch(`${service.apiUrl}/scene-records/learn/quiz/${id}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${lin.token}` },
        body: JSON.stringify({
          value: {
            id,
            space: space.id,
            node: held.nodeId,
            label: words,
            round: 'qr_wrapped',
            question: {
              kind: 'cloze',
              prompt: '填空：____',
              answer,
              citation: { ...item.source, n: 1 },
            },
            askedAt: Date.now(),
          },
        }),
      })
      expect(kept.status).toBe(200)
    }
    const masked = await linsAgent.call('review_standing', { space: space.id })
    const [after] = masked.structuredContent?.['shaky'] as {
      source?: { quote: string }
      source_masked?: string
    }[]
    expect(after?.source_masked).toBe('quiz_open')
    // Read as the paragraph reads, without its line breaks.
    const shown = (after?.source?.quote ?? '').replace(/\s/gu, '')
    expect(shown).toContain('____')
    expect(shown).not.toContain('其他位置')
    expect(shown).not.toContain('决定权重')
  })
})
