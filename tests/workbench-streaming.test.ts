import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addPerson, addToken, startService, type EpistemeService } from '@episteme/service'
import {
  ModelFailure,
  remoteModel,
  workbenchProfile,
  type Answer,
  type Space,
} from '@mindlink/workbench'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../apps/workbench/web/src/api.js'
import { rest as restOf } from './rest.js'
import { SimulatedModel } from './simulated-model.js'

/**
 * A slow model, as the page meets it: the answer arrives as it is written, the person can stop it, and a timeout or a
 * dropped connection reads plainly. Citations are still checked on the whole reply before anything is kept.
 */

let directory: string
let service: EpistemeService
const scene = '/scene/workbench'
const NOTE = '# 位置\n\n位置编码把序列的顺序告诉模型。注意力本身不知道词的先后。\n'
const QUESTION = '位置编码有什么用'

interface Asked {
  readonly thread: string
  readonly turn: string
  readonly reply?: string
  readonly answer?: Answer
  readonly failure?: {
    readonly code: string
    readonly message: string
    readonly retryable: boolean
  }
}

const call = <T = Record<string, unknown>>(path: string, body?: unknown) =>
  restOf<T & { readonly code?: string }>(service.apiUrl, path, body, service.humanToken)

async function startWith(model: SimulatedModel): Promise<Space> {
  service = await startService({
    graph: join(directory, 'graph.db'),
    port: 0,
    profile: workbenchProfile({ model }),
  })
  const space = (await call<{ space: Space }>(`${scene}/spaces`, { name: '机器学习' })).body.space
  await call(`${scene}/materials`, {
    space: space.id,
    fileName: '编码笔记.md',
    contentBase64: Buffer.from(NOTE).toString('base64'),
  })
  return space
}

/** Opens `/ask/stream` and hands each event over as it arrives, the way the page reads it. */
async function stream(
  body: Record<string, unknown>,
  onEvent: (event: string, data: Record<string, unknown>) => void = () => undefined,
  signal?: AbortSignal,
  token = service.humanToken,
): Promise<void> {
  const response = await fetch(`${service.apiUrl}${scene}/ask/stream`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token ?? ''}`,
    },
    body: JSON.stringify(body),
    ...(signal === undefined ? {} : { signal }),
  })
  expect(response.status).toBe(200)
  const reader = (response.body as ReadableStream<Uint8Array>).getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return
    buffer += decoder.decode(value, { stream: true })
    for (let split = buffer.indexOf('\n\n'); split >= 0; split = buffer.indexOf('\n\n')) {
      const block = buffer.slice(0, split)
      buffer = buffer.slice(split + 2)
      const event = /^event: (.*)$/m.exec(block)?.[1] ?? 'message'
      const data = /^data: (.*)$/m.exec(block)?.[1]
      if (data !== undefined) onEvent(event, JSON.parse(data) as Record<string, unknown>)
    }
  }
}

const turnsOf = async (thread: string): Promise<readonly { readonly speaker: string }[]> =>
  (await call<{ turns: { speaker: string }[] }>(`${scene}/session?thread=${thread}`)).body.turns

async function until(check: () => boolean): Promise<void> {
  for (let tries = 0; tries < 200 && !check(); tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('a slow answer on the page', () => {
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'mindlink-streaming-'))
  })

  afterEach(async () => {
    await service.close()
    await rm(directory, { recursive: true, force: true, maxRetries: 5 })
  })

  it('arrives in order as it is written, and ends as the plain answer', async () => {
    const model = new SimulatedModel({ chunkMs: 2 })
    const space = await startWith(model)
    const plain = (await call<Asked>(`${scene}/ask`, { space: space.id, question: QUESTION })).body
    expect(plain.answer?.status).toBe('answered')

    const texts: string[] = []
    let done: Asked | undefined
    await stream({ space: space.id, question: QUESTION }, (event, data) => {
      if (event === 'text') texts.push(data['text'] as string)
      if (event === 'done') done = data as unknown as Asked
    })
    expect(texts.length).toBeGreaterThan(3)
    texts.slice(1).forEach((text, at) => expect(text.startsWith(texts[at] ?? '')).toBe(true))
    // The preview holds no citation marks: those show only once checked, with the final answer.
    expect(texts.at(-1)).not.toMatch(/\[\d+\]/)
    expect(done?.answer).toEqual(plain.answer)
    expect(texts.at(-1)).toBe(done?.answer?.segments.map((segment) => segment.text).join('\n'))
  })

  it('stops when the person says so: the model call is cancelled, nothing is kept, and it can be asked again', async () => {
    const model = new SimulatedModel({ chunkMs: 40 })
    const space = await startWith(model)
    let done: Asked | undefined
    await stream({ space: space.id, question: QUESTION }, (event, data) => {
      if (event === 'open') {
        setTimeout(() => void call(`${scene}/ask/stop`, { id: data['id'] }), 100)
      }
      if (event === 'done') done = data as unknown as Asked
    })
    expect(model.aborts).toBe(1)
    expect(done?.answer).toBeUndefined()
    expect(done?.failure).toMatchObject({ code: 'stopped', retryable: true })
    const kept = await turnsOf(done?.thread ?? '')
    expect(kept.map((turn) => turn.speaker)).toEqual(['learner'])

    // Asking again answers the same question, without writing it twice.
    const again = await call<Asked>(`${scene}/ask`, {
      space: space.id,
      question: QUESTION,
      thread: done?.thread,
      retry: true,
    })
    expect(again.body.answer?.status).toBe('answered')
    expect((await turnsOf(done?.thread ?? '')).map((turn) => turn.speaker)).toEqual([
      'learner',
      'agent',
    ])
    // An answer that already finished has nothing to stop.
    expect((await call(`${scene}/ask/stop`, { id: 'gone' })).body).toMatchObject({
      stopped: false,
    })
  })

  it('on a shared service, stops only the person’s own answer, never another person’s', async () => {
    const users = join(directory, 'users.json')
    const lin = await addToken(users, await addPerson(users, 'Lin'), 'human', 'workspace')
    const wei = await addToken(users, await addPerson(users, 'Wei'), 'human', 'workspace')
    const model = new SimulatedModel({ chunkMs: 40 })
    service = await startService({
      graph: join(directory, 'graph.db'),
      port: 0,
      mode: 'shared',
      users,
      publicOrigin: 'http://127.0.0.1',
      profile: workbenchProfile({ model }),
    })
    const as = <T = Record<string, unknown>>(token: string, path: string, body?: unknown) =>
      restOf<T>(service.apiUrl, path, body, token)
    const space = (await as<{ space: Space }>(lin, `${scene}/spaces`, { name: '机器学习' })).body
      .space
    await as(lin, `${scene}/materials`, {
      space: space.id,
      fileName: '编码笔记.md',
      contentBase64: Buffer.from(NOTE).toString('base64'),
    })
    let done: Asked | undefined
    let byWei: Record<string, unknown> | undefined
    await stream(
      { space: space.id, question: QUESTION },
      (event, data) => {
        if (event === 'open') {
          setTimeout(
            () =>
              void as(wei, `${scene}/ask/stop`, { id: data['id'] }).then((reply) => {
                byWei = reply.body
              }),
            100,
          )
        }
        if (event === 'done') done = data as unknown as Asked
      },
      undefined,
      lin,
    )
    await until(() => byWei !== undefined)
    expect(byWei).toMatchObject({ stopped: false })
    expect(done?.answer?.status).toBe('answered')
    expect(model.aborts).toBe(0)
  })

  it('on a shared service, lets only the person steer or follow up their own answer', async () => {
    const users = join(directory, 'users.json')
    const lin = await addToken(users, await addPerson(users, 'Lin'), 'human', 'workspace')
    const wei = await addToken(users, await addPerson(users, 'Wei'), 'human', 'workspace')
    const model = new SimulatedModel({ chunkMs: 40 })
    service = await startService({
      graph: join(directory, 'graph.db'),
      port: 0,
      mode: 'shared',
      users,
      publicOrigin: 'http://127.0.0.1',
      profile: workbenchProfile({ model }),
    })
    const as = <T = Record<string, unknown>>(token: string, path: string, body?: unknown) =>
      restOf<T & { readonly code?: string }>(service.apiUrl, path, body, token)
    const space = (await as<{ space: Space }>(lin, `${scene}/spaces`, { name: '机器学习' })).body
      .space
    await as(lin, `${scene}/materials`, {
      space: space.id,
      fileName: '编码笔记.md',
      contentBase64: Buffer.from(NOTE).toString('base64'),
    })
    let done: Asked | undefined
    const replies: Record<string, { status: number; body: Record<string, unknown> }> = {}
    await stream(
      { space: space.id, question: QUESTION },
      (event, data) => {
        if (event === 'open') {
          const id = data['id']
          setTimeout(() => {
            void (async () => {
              replies['weiSteer'] = await as(wei, `${scene}/ask/steer`, { id, text: '别听她的' })
              replies['weiFollowUp'] = await as(wei, `${scene}/ask/follow-up`, { id, text: '再说' })
              replies['linSteer'] = await as(lin, `${scene}/ask/steer`, { id, text: '说短一点' })
              replies['linFollowUp'] = await as(lin, `${scene}/ask/follow-up`, {
                id,
                text: '举个例子',
              })
            })()
          }, 100)
        }
        if (event === 'done') done = data as unknown as Asked
      },
      undefined,
      lin,
    )
    await until(() => replies['linFollowUp'] !== undefined)
    // Another person's answer reads as one that already finished, the same as an unknown id.
    const finished = await as(wei, `${scene}/ask/steer`, { id: 'gone', text: '在吗' })
    expect(replies['weiSteer']).toEqual(finished)
    expect(replies['weiFollowUp']).toEqual(finished)
    expect(finished.body).toMatchObject({ code: 'not_running' })
    expect(replies['linSteer']?.body).toMatchObject({ ok: true })
    expect(replies['linFollowUp']?.body).toMatchObject({ ok: true })
    expect(model.heard).toEqual(['说短一点', '举个例子'])
    expect(done?.answer?.status).toBe('answered')
    expect(model.aborts).toBe(0)
    const turns = (
      await as<{ turns: { speaker: string; text: string }[] }>(
        lin,
        `${scene}/session?thread=${done?.thread ?? ''}`,
      )
    ).body.turns
    expect(turns.map((turn) => turn.text)).not.toContain('别听她的')
    expect(turns.map((turn) => turn.text)).not.toContain('再说')
    expect(turns.map((turn) => turn.text)).toEqual(expect.arrayContaining(['说短一点', '举个例子']))
  })

  it('cancels the model call when the page goes away, and keeps nothing', async () => {
    const model = new SimulatedModel({ chunkMs: 40 })
    const space = await startWith(model)
    const leave = new AbortController()
    await stream(
      { space: space.id, question: QUESTION },
      (event) => {
        if (event === 'text') leave.abort()
      },
      leave.signal,
    ).catch(() => undefined)
    await until(() => model.aborts > 0)
    expect(model.aborts).toBe(1)
    const sessions = (
      await call<{ sessions: { id: string }[] }>(`${scene}/sessions?space=${space.id}`)
    ).body.sessions
    expect(sessions).toHaveLength(1)
    expect((await turnsOf(sessions[0]?.id ?? '')).map((turn) => turn.speaker)).toEqual(['learner'])
  })

  it('hands back the answer the server kept after the connection dropped, without asking the model again', async () => {
    const model = new SimulatedModel()
    const space = await startWith(model)
    // The first try finished and was saved, but the page never heard: its retry gets that answer.
    const first = (await call<Asked>(`${scene}/ask`, { space: space.id, question: QUESTION })).body
    const calls = model.calls
    const again = (
      await call<Asked>(`${scene}/ask`, {
        space: space.id,
        question: QUESTION,
        thread: first.thread,
        retry: true,
      })
    ).body
    expect(model.calls).toBe(calls)
    expect(again).toEqual(first)
    expect((await turnsOf(first.thread)).map((turn) => turn.speaker)).toEqual(['learner', 'agent'])
  })

  it('has a retry wait for the first try still being written, and answers once', async () => {
    const model = new SimulatedModel({ chunkMs: 20 })
    const space = await startWith(model)
    let asked: { thread: string; turn: string } | undefined
    let retried: Promise<Asked> | undefined
    let done: Asked | undefined
    await stream({ space: space.id, question: QUESTION }, (event, data) => {
      if (event === 'asked') {
        asked = data as unknown as { thread: string; turn: string }
        retried = call<Asked>(`${scene}/ask`, {
          space: space.id,
          question: QUESTION,
          thread: asked.thread,
          retry: true,
        }).then((response) => response.body)
      }
      if (event === 'done') done = data as unknown as Asked
    })
    const again = await retried
    // One call answers the new conversation's question; the retry adds none.
    expect(model.calls).toBe(1)
    expect(done?.answer?.status).toBe('answered')
    expect(again).toMatchObject(done ?? {})
    expect(again?.turn).toBe(asked?.turn)
    expect((await turnsOf(asked?.thread ?? '')).map((turn) => turn.speaker)).toEqual([
      'learner',
      'agent',
    ])
  })

  it('says where the question was kept before the model starts, so a dropped page can land on a new conversation', async () => {
    const model = new SimulatedModel({ chunkMs: 40 })
    const space = await startWith(model)
    const events: string[] = []
    let asked: { thread: string; turn: string } | undefined
    const leave = new AbortController()
    await stream(
      { space: space.id, question: QUESTION },
      (event, data) => {
        events.push(event)
        if (event === 'asked') asked = data as unknown as { thread: string; turn: string }
        if (event === 'text') leave.abort()
      },
      leave.signal,
    ).catch(() => undefined)
    expect(events.slice(0, 2)).toEqual(['open', 'asked'])
    const sessions = (
      await call<{ sessions: { id: string }[] }>(`${scene}/sessions?space=${space.id}`)
    ).body.sessions
    expect(sessions.map((session) => session.id)).toEqual([asked?.thread])
    const kept = (
      await call<{ turns: { id: string; speaker: string }[] }>(
        `${scene}/session?thread=${asked?.thread ?? ''}`,
      )
    ).body.turns
    expect(kept.map((turn) => turn.id)).toEqual([asked?.turn])
  })

  it('checks citations on the whole reply, as before, when one names a passage never offered', async () => {
    const model = new SimulatedModel({ chunkMs: 1, rewrite: (reply) => `${reply}[9]` })
    const space = await startWith(model)
    const plain = (await call<Asked>(`${scene}/ask`, { space: space.id, question: QUESTION })).body
    expect(plain.answer?.invalidCitations).toEqual([9])
    let done: Asked | undefined
    const texts: string[] = []
    await stream({ space: space.id, question: QUESTION }, (event, data) => {
      if (event === 'text') texts.push(data['text'] as string)
      if (event === 'done') done = data as unknown as Asked
    })
    expect(texts.some((text) => text.includes('[9]'))).toBe(false)
    expect(done?.answer).toEqual(plain.answer)
  })
})

describe('a slow OpenAI-compatible service', () => {
  let provider: Server
  let url: string
  let closedEarly: boolean
  let firstChunkMs: number
  let parts: readonly string[]
  let gapMs: number
  /** After this many parts the service goes quiet for `stallMs`. */
  let stallAfter: number
  let stallMs: number

  beforeEach(async () => {
    closedEarly = false
    firstChunkMs = 0
    parts = ['位置', '编码', '告诉', '模型', '顺序。']
    gapMs = 30
    stallAfter = -1
    stallMs = 0
    provider = createServer((request, response) => {
      request.resume()
      request.on('end', () => {
        const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
          `data: ${JSON.stringify({
            id: 'c',
            object: 'chat.completion.chunk',
            created: 0,
            model: 'slow',
            choices: [{ index: 0, delta, finish_reason: finish }],
          })}\n\n`
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.write(chunk({ role: 'assistant' }))
        let sent = 0
        const next = (): void => {
          if (response.destroyed) return
          if (sent === parts.length) {
            response.write(chunk({}, 'stop'))
            response.end('data: [DONE]\n\n')
            return
          }
          response.write(chunk({ content: parts[sent] }))
          sent += 1
          setTimeout(next, sent === stallAfter ? stallMs : gapMs)
        }
        setTimeout(next, firstChunkMs)
      })
      response.on('close', () => {
        if (!response.writableEnded) closedEarly = true
      })
    })
    await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve))
    url = `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`
  })

  afterEach(async () => {
    await new Promise<void>((resolve) => provider.close(() => resolve()))
  })

  const ask = [{ role: 'user' as const, content: '位置编码有什么用' }]

  it('hands the text over in order as it streams', async () => {
    const seen: string[] = []
    const reply = await remoteModel({ baseUrl: url, model: 'slow' }).complete(ask, {
      onText: (soFar) => seen.push(soFar),
    })
    expect(seen).toEqual(['位置', '位置编码', '位置编码告诉', '位置编码告诉模型', reply.text])
    expect(reply.text).toBe('位置编码告诉模型顺序。')
  })

  it('cancels the request to the service when stopped', async () => {
    const stop = new AbortController()
    const call = remoteModel({ baseUrl: url, model: 'slow' }).complete(ask, {
      onText: () => stop.abort(),
      signal: stop.signal,
    })
    await expect(call).rejects.toMatchObject({ code: 'stopped' })
    await until(() => closedEarly)
    expect(closedEarly).toBe(true)
  })

  it('says plainly when the service is too slow', async () => {
    firstChunkMs = 1000
    const call = remoteModel({ baseUrl: url, model: 'slow', timeoutMs: 100 }).complete(ask)
    await expect(call).rejects.toBeInstanceOf(ModelFailure)
    await expect(call).rejects.toMatchObject({
      code: 'timeout',
      message: '模型超时没有回应。可以重试，或换一个更快的模型。',
    })
  })

  it('keeps a long answer that keeps arriving, well past the time allowed for silence', async () => {
    parts = Array.from({ length: 12 }, (_, at) => `第${at}段`)
    const started = Date.now()
    const reply = await remoteModel({ baseUrl: url, model: 'slow', timeoutMs: 100 }).complete(ask, {
      onText: () => undefined,
    })
    expect(Date.now() - started).toBeGreaterThan(300)
    expect(reply.text).toBe(parts.join(''))
  })

  it('times out when the service goes quiet between chunks, and cancels the request', async () => {
    stallAfter = 2
    stallMs = 2000
    const call = remoteModel({
      baseUrl: url,
      model: 'slow',
      timeoutMs: 1000,
      idleTimeoutMs: 100,
    }).complete(ask, { onText: () => undefined })
    await expect(call).rejects.toMatchObject({
      code: 'timeout',
      message: '模型超时没有回应。可以重试，或换一个更快的模型。',
    })
    await until(() => closedEarly)
    expect(closedEarly).toBe(true)
  })

  it('still bounds a whole call nobody watches arrive', async () => {
    parts = Array.from({ length: 12 }, (_, at) => `第${at}段`)
    const model = remoteModel({ baseUrl: url, model: 'slow', timeoutMs: 100, totalTimeoutMs: 150 })
    await expect(model.complete(ask)).rejects.toMatchObject({ code: 'timeout' })
  })
})

describe('the page when the stream drops', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  /** A stream that sends these events, then breaks off. */
  const dropsAfter = (events: readonly (readonly [string, unknown])[]) =>
    vi.fn(() => {
      const encoder = new TextEncoder()
      let at = 0
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          const next = events[at]
          at += 1
          if (next === undefined) controller.error(new Error('network'))
          else
            controller.enqueue(
              encoder.encode(`event: ${next[0]}\ndata: ${JSON.stringify(next[1])}\n\n`),
            )
        },
      })
      return Promise.resolve(
        new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
      )
    })

  it('lands on the conversation that kept the question, even a brand-new one, ready to retry', async () => {
    vi.stubGlobal(
      'fetch',
      dropsAfter([
        ['open', { id: 'run' }],
        ['asked', { thread: 'thr_new', turn: 'turn_1' }],
        ['text', { text: '位置' }],
      ]),
    )
    const asked = await api.ask('space', QUESTION, undefined, false, () => undefined)
    expect(asked).toEqual({
      thread: 'thr_new',
      turn: 'turn_1',
      failure: { code: 'dropped', message: '连接中断了，这次回答没有收到。', retryable: true },
    })
  })

  it('still says plainly that it dropped when the question was never kept', async () => {
    vi.stubGlobal('fetch', dropsAfter([['open', { id: 'run' }]]))
    await expect(
      api.ask('space', QUESTION, undefined, false, () => undefined),
    ).rejects.toMatchObject({ code: 'dropped' })
  })
})
