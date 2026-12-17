import { SimulatedModel } from './simulated-model.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startService, type EpistemeService } from '@episteme/service'
import {
  ModelFailure,
  quizOrder,
  quizQuestion,
  standingOf,
  workbenchProfile,
  type Citation,
  type HeldNode,
  type ModelClient,
  type ModelMessage,
  type PublicQuestion,
  type QuizAttempt,
  type QuizStanding,
  type Space,
} from '@mindlink/workbench'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { rest as restOf } from './rest.js'

/**
 * Going back over what the person confirmed: a question on each item from the quote it was learned from, answers kept
 * as evidence beside it, and the items whose latest answer went wrong asked first. Nothing here changes what they hold.
 */

const NOTES = `# 大模型入门

## 分词

分词器把一段文字切成词元，模型只看得见词元的编号。常见的子词方法会把罕见的词拆成几个更常见的片段。

## 注意力

注意力让每个位置按相关程度汇总其他位置的信息。查询和键的点积决定权重，权重再去加权求和值向量。

## 训练循环

一个最小的训练循环反复做四件事：取一批文本，算出预测下一个词元的交叉熵损失，反向传播求梯度，再让优化器更新参数。
`

const QUOTE = '查询和键的点积决定权重，权重再去加权求和值向量。'

const citation = (quote: string, n = 1): Citation => ({
  n,
  materialId: 'mat_1',
  title: '大模型入门',
  materialVersion: 1,
  start: 0,
  end: quote.length,
  line: 1,
  quote,
})

const attempt = (
  node: string,
  answeredAt: number | undefined,
  outcome: { correct?: boolean; estimate?: NonNullable<QuizAttempt['estimate']> },
  id = `qz_${node}_${answeredAt ?? 'open'}`,
): QuizAttempt => ({
  id,
  space: 'sp_1',
  node,
  label: node,
  round: 'qr_1',
  question: { kind: 'cloze', prompt: '填空：____', answer: '点积', citation: citation(QUOTE) },
  askedAt: 0,
  ...(answeredAt === undefined ? {} : { answeredAt, response: 'x' }),
  ...outcome,
})

const failing: ModelClient = {
  name: 'down',
  simulated: false,
  complete: () => Promise.reject(new ModelFailure('timeout', '模型超时了。')),
}

describe('a question from an understanding', () => {
  it('cuts a blank from the quote it rests on, with no model', async () => {
    const made = await quizQuestion({
      label: '注意力的权重来自查询和键',
      quotes: [citation(QUOTE)],
      kinds: ['cloze'],
      model: new SimulatedModel(),
    })
    const question = made.question
    expect(question?.kind).toBe('cloze')
    expect(question?.citation.quote).toBe(QUOTE)
    const blank = String(question?.answer)
    // The blank is a word of the quote, and the prompt is the quote with it taken out.
    expect(QUOTE).toContain(blank)
    expect(question?.prompt).toBe(`填空：${QUOTE.replaceAll(blank, '____')}`)
    // The words the person confirmed give it away least, so another word is cut first.
    expect(['查询', '注意力']).not.toContain(blank)
  })

  it('falls back to a blank when the model cannot be reached, and says so', async () => {
    const made = await quizQuestion({
      label: '注意力的权重',
      quotes: [citation(QUOTE)],
      kinds: ['choice', 'short'],
      model: failing,
    })
    expect(made.modelFailed).toBe(true)
    expect(made.question?.kind).toBe('cloze')
  })

  it("asks the model for a choice on the quote, keeping the quote's place", async () => {
    const seen: (readonly ModelMessage[])[] = []
    const model: ModelClient = {
      name: 'scripted',
      simulated: false,
      complete(messages) {
        seen.push(messages)
        return Promise.resolve({
          text: '{"kind":"choice","prompt":"注意力的权重由什么决定？","options":["查询和键的点积","词元的长度"],"answer":0,"excerpt":1}',
        })
      },
    }
    const made = await quizQuestion({
      label: '注意力的权重',
      quotes: [citation(QUOTE)],
      kinds: ['choice'],
      model,
    })
    expect(made.question).toMatchObject({ kind: 'choice', answer: 0 })
    expect(made.question?.citation.quote).toBe(QUOTE)
    expect(seen[0]?.at(-1)?.content).toContain(QUOTE)
  })

  it('has nothing to ask from without a quote', async () => {
    const made = await quizQuestion({
      label: '注意力',
      quotes: [],
      kinds: ['cloze'],
      model: new SimulatedModel(),
    })
    expect(made.question).toBeUndefined()
  })
})

describe('the shaky rule', () => {
  it('is untested with no judged answer', () => {
    expect(standingOf('a', []).status).toBe('untested')
    // Asked and never answered, or a free answer the model gave no estimate on.
    expect(standingOf('a', [attempt('a', undefined, {}), attempt('a', 5, {})]).status).toBe(
      'untested',
    )
  })

  it('reads the latest judged answer', () => {
    expect(standingOf('a', [attempt('a', 1, { correct: true })]).status).toBe('steady')
    expect(standingOf('a', [attempt('a', 1, { correct: false })]).status).toBe('shaky')
    expect(standingOf('a', [attempt('a', 1, { estimate: 'partial' })]).status).toBe('shaky')
    const history = [
      attempt('a', 3, { correct: false }),
      attempt('a', 1, { correct: true }),
      attempt('a', 2, { correct: true }),
    ]
    expect(standingOf('a', history)).toEqual({
      node: 'a',
      status: 'shaky',
      answered: 3,
      lastAt: 3,
      practicedAt: 3,
    })
    expect(standingOf('a', [...history, attempt('a', 4, { estimate: 'correct' })]).status).toBe(
      'steady',
    )
    // Another item's answers say nothing about this one.
    expect(standingOf('b', history).status).toBe('untested')
  })

  it('does not count an answer to a question the person said was wrong', () => {
    const wrong = attempt('a', 2, { correct: false }, 'qz_bad')
    const history = [attempt('a', 1, { correct: true }), wrong]
    expect(standingOf('a', history, new Set(['qz_bad'])).status).toBe('steady')
  })
})

describe('the order of a round', () => {
  it('asks shaky items first, then untested, then the rest, the longest ago first', () => {
    const nodes = ['steady-old', 'untested-1', 'shaky-new', 'steady-new', 'shaky-old', 'untested-2']
    const standings = new Map<string, QuizStanding>([
      ['steady-old', { node: 'steady-old', status: 'steady', answered: 1, lastAt: 1 }],
      ['shaky-new', { node: 'shaky-new', status: 'shaky', answered: 2, lastAt: 9 }],
      ['steady-new', { node: 'steady-new', status: 'steady', answered: 1, lastAt: 8 }],
      ['shaky-old', { node: 'shaky-old', status: 'shaky', answered: 1, lastAt: 2 }],
    ])
    const ordered = quizOrder(
      nodes.map((nodeId) => ({ nodeId })),
      standings,
    ).map((node) => node.nodeId)
    expect(ordered).toEqual([
      'shaky-old',
      'shaky-new',
      'untested-1',
      'untested-2',
      'steady-old',
      'steady-new',
    ])
  })
})

describe('a quiz through the API', () => {
  let directory: string
  let service: EpistemeService
  const scene = '/scene/workbench'

  const call = <T = Record<string, unknown>>(path: string, body?: unknown) =>
    restOf<T & { readonly code?: string }>(service.apiUrl, path, body, service.humanToken)

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'mindlink-quiz-'))
    service = await startService({
      graph: join(directory, 'graph.db'),
      port: 0,
      profile: workbenchProfile({ model: new SimulatedModel() }),
    })
  })

  afterEach(async () => {
    await service.close()
    await rm(directory, { recursive: true, force: true, maxRetries: 5 })
  })

  const held = async (space: Space): Promise<readonly HeldNode[]> =>
    (await call<{ nodes: readonly HeldNode[] }>(`${scene}/understanding?space=${space.id}`)).body
      .nodes

  /** Says something in a conversation about the material, and confirms it. */
  async function hold(space: Space, words: string): Promise<HeldNode> {
    const asked = (
      await call<{ thread: string; turn: string }>(`${scene}/ask`, {
        space: space.id,
        question: words,
      })
    ).body
    const submitted = await call<{ suggestions: readonly { id: string }[] }>(
      `${scene}/candidates/turn`,
      { space: space.id, thread: asked.thread, turn: asked.turn },
    )
    const [suggestion] = submitted.body.suggestions
    if (suggestion === undefined) throw new Error(JSON.stringify(submitted.body))
    await call('/suggestions/decide', { id: suggestion.id, action: 'accept' })
    const node = (await held(space)).find((candidate) => candidate.label === words)
    if (node === undefined) throw new Error(`not held: ${words}`)
    return node
  }

  interface Round {
    readonly questions: readonly {
      attempt: string
      node: string
      label: string
      question: PublicQuestion & { answer?: unknown }
    }[]
    readonly skipped: readonly { node: string }[]
  }

  /** The word a blank took out, read back off the material: the page never gets the key. */
  const keyOf = (prompt: string): string => {
    const shown = prompt.replace(/^填空：/, '')
    const [before = '', after = ''] = shown.split('____')
    for (const line of NOTES.split('\n')) {
      const at = line.indexOf(before)
      if (at < 0) continue
      const rest = line.slice(at + before.length)
      const end = after === '' ? rest.length : rest.indexOf(after)
      if (end > 0) return rest.slice(0, end)
    }
    throw new Error(`no key for ${prompt}`)
  }

  it('asks from the quote, keeps the answer as evidence, and asks the shaky ones first', async () => {
    const { space } = (await call<{ space: Space }>(`${scene}/spaces`, { name: '期末复习' })).body
    await call(`${scene}/materials`, {
      space: space.id,
      fileName: '大模型入门.md',
      contentBase64: Buffer.from(NOTES).toString('base64'),
    })
    const attention = await hold(space, '注意力用查询和键的点积决定权重')
    const training = await hold(space, '训练循环要算交叉熵损失再反向传播')
    const before = await held(space)

    const standing = await call<{ standings: readonly QuizStanding[] }>(
      `${scene}/quiz/standing?space=${space.id}`,
    )
    expect(standing.body.standings.map((each) => each.status)).toEqual(['untested', 'untested'])

    const first = await call<Round>(`${scene}/quiz/start`, { space: space.id })
    expect(first.status).toBe(200)
    expect(first.body.questions.map((each) => each.node).sort()).toEqual(
      [attention.nodeId, training.nodeId].sort(),
    )
    for (const { question } of first.body.questions) {
      expect(question.kind).toBe('cloze')
      // The key stays on the service.
      expect(question.answer).toBeUndefined()
      expect('citation' in question).toBe(false)
    }
    const onAttention = first.body.questions.find((each) => each.node === attention.nodeId)
    const onTraining = first.body.questions.find((each) => each.node === training.nodeId)
    if (onAttention === undefined || onTraining === undefined) throw new Error('no question')
    // Cut from the material the answer cited, not from the person's own words.
    expect(NOTES).toContain(keyOf(onAttention.question.prompt))

    const wrong = await call<{
      correct?: boolean
      verdict: string
      standing: QuizStanding
      source?: Citation
      focus?: { start: number; end: number; text: string }
    }>(`${scene}/quiz/answer`, { attempt: onAttention.attempt, response: '完全不对的词' })
    expect(wrong.body.correct).toBe(false)
    expect(wrong.body.standing.status).toBe('shaky')
    // A wrong answer points back to what to read again: the passage the blank was cut from, in its material.
    const materialId = (
      await call<{ materials: readonly { id: string }[] }>(`${scene}/materials?space=${space.id}`)
    ).body.materials[0]?.id
    expect(wrong.body.source).toMatchObject({ materialId, title: '大模型入门.md' })
    expect(wrong.body.source?.quote).toContain(keyOf(onAttention.question.prompt))
    expect(NOTES.slice(wrong.body.source?.start, wrong.body.source?.end)).toBe(
      wrong.body.source?.quote,
    )
    // What to read first is the blank's own sentence, not the passage's heading; the source keeps the whole passage.
    const focus = wrong.body.focus
    expect(focus?.text).not.toMatch(/^#/u)
    expect(focus?.text.replace(/\s/gu, '')).toContain(
      keyOf(onAttention.question.prompt).replace(/\s/gu, ''),
    )
    expect(wrong.body.source?.quote.slice(focus?.start, focus?.end)).toContain(
      focus?.text.slice(0, 4),
    )
    const right = await call<{ correct?: boolean; standing: QuizStanding; source?: Citation }>(
      `${scene}/quiz/answer`,
      { attempt: onTraining.attempt, response: keyOf(onTraining.question.prompt) },
    )
    expect(right.body.correct).toBe(true)
    expect(right.body.standing.status).toBe('steady')
    expect(right.body.source).toBeUndefined()
    const again = await call(`${scene}/quiz/answer`, {
      attempt: onTraining.attempt,
      response: '再答一次',
    })
    expect(again.body.code).toBe('already_answered')

    // An answer is evidence: what the person confirmed is exactly as it was.
    expect(await held(space)).toEqual(before)

    const after = (
      await call<{ standings: readonly QuizStanding[] }>(`${scene}/quiz/standing?space=${space.id}`)
    ).body.standings
    expect(after.find((each) => each.node === attention.nodeId)?.status).toBe('shaky')
    expect(after.find((each) => each.node === training.nodeId)?.status).toBe('steady')

    // The next round puts the shaky one first, and "only the shaky ones" asks nothing else.
    const next = await call<Round>(`${scene}/quiz/start`, { space: space.id })
    expect(next.body.questions.map((each) => each.node)).toEqual([
      attention.nodeId,
      training.nodeId,
    ])
    const shaky = await call<Round>(`${scene}/quiz/start`, { space: space.id, only: 'shaky' })
    expect(shaky.body.questions.map((each) => each.node)).toEqual([attention.nodeId])
    const [retry] = shaky.body.questions
    if (retry === undefined) throw new Error('no retry')
    await call(`${scene}/quiz/answer`, {
      attempt: retry.attempt,
      response: keyOf(retry.question.prompt),
    })
    const settled = (
      await call<{ standings: readonly QuizStanding[] }>(`${scene}/quiz/standing?space=${space.id}`)
    ).body.standings
    expect(settled.find((each) => each.node === attention.nodeId)).toMatchObject({
      status: 'steady',
      answered: 2,
    })

    // A selection asks only what was picked.
    const picked = await call<Round>(`${scene}/quiz/start`, {
      space: space.id,
      nodes: [training.nodeId],
    })
    expect(picked.body.questions.map((each) => each.node)).toEqual([training.nodeId])
  })

  it('says when a dispute takes an answer out of the reading', async () => {
    const { space } = (await call<{ space: Space }>(`${scene}/spaces`, { name: '期末复习' })).body
    await call(`${scene}/materials`, {
      space: space.id,
      fileName: '大模型入门.md',
      contentBase64: Buffer.from(NOTES).toString('base64'),
    })
    const node = await hold(space, '分词器把文字切成词元')
    const round = await call<Round>(`${scene}/quiz/start`, { space: space.id })
    const [question] = round.body.questions
    if (question === undefined) throw new Error('no question')
    expect(question.node).toBe(node.nodeId)
    await call(`${scene}/quiz/answer`, { attempt: question.attempt, response: '不知道' })
    const disputed = await call<{ standing: QuizStanding }>(`${scene}/quiz/dispute`, {
      attempt: question.attempt,
    })
    expect(disputed.body.standing.status).toBe('untested')
  })

  it('counts a quiz round in the status counts, and leaves out what the person disputed', async () => {
    const { space } = (await call<{ space: Space }>(`${scene}/spaces`, { name: '期末复习' })).body
    await call(`${scene}/materials`, {
      space: space.id,
      fileName: '大模型入门.md',
      contentBase64: Buffer.from(NOTES).toString('base64'),
    })
    await hold(space, '注意力用查询和键的点积决定权重')
    await hold(space, '训练循环要算交叉熵损失再反向传播')
    const round = await call<Round>(`${scene}/quiz/start`, { space: space.id })
    const [right, wrong] = round.body.questions
    if (right === undefined || wrong === undefined) throw new Error('two questions expected')
    await call(`${scene}/quiz/answer`, {
      attempt: right.attempt,
      response: keyOf(right.question.prompt),
    })
    await call(`${scene}/quiz/answer`, { attempt: wrong.attempt, response: '完全不对的词' })
    interface Counted {
      checked: { correct: number; total: number }
      disputed: number
    }
    const status = async () => (await call<Counted>(`${scene}/status?space=${space.id}`)).body
    expect(await status()).toMatchObject({ checked: { correct: 1, total: 2 }, disputed: 0 })
    await call(`${scene}/quiz/dispute`, { attempt: wrong.attempt })
    expect(await status()).toMatchObject({ checked: { correct: 1, total: 1 }, disputed: 1 })
  })
})
