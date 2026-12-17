import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addPerson, addToken, startService, type EpistemeService } from '@episteme/service'
import {
  diagnose,
  ModelFailure,
  ModelSettings,
  remoteModel,
  serviceModel,
  workbenchProfile,
} from '@mindlink/workbench'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { rest } from './rest.js'

/**
 * Choosing the model on the page: it is tried before it is kept, the key stays in a file beside the graph and never
 * comes back, an agent cannot change it, and a model set in the environment cannot be overridden.
 */

const KEY = 'sk-right'

let directory: string
let provider: Server
let providerUrl: string
let seen: { model: unknown; auth: unknown }[]

/** An OpenAI-compatible service that answers only with the right key. */
async function startProvider(): Promise<void> {
  seen = []
  provider = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
      seen.push({ model: body['model'], auth: request.headers['authorization'] })
      if (request.headers['authorization'] !== `Bearer ${KEY}`) {
        response.writeHead(401, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: { message: 'bad key' } }))
        return
      }
      if (body['stream'] === true) {
        const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
          JSON.stringify({
            id: 'c',
            object: 'chat.completion.chunk',
            created: 0,
            model: body['model'],
            choices: [{ index: 0, delta, finish_reason: finish }],
          })
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.write(`data: ${chunk({ role: 'assistant' })}\n\n`)
        response.write(`data: ${chunk({ content: '好' })}\n\n`)
        response.write(
          `data: ${JSON.stringify({
            id: 'c',
            object: 'chat.completion.chunk',
            created: 0,
            model: body['model'],
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          })}\n\n`,
        )
        response.end('data: [DONE]\n\n')
        return
      }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(
        JSON.stringify({
          id: 'c',
          object: 'chat.completion',
          created: 0,
          model: body['model'],
          choices: [
            { index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      )
    })
  })
  await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve))
  providerUrl = `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'episteme-model-settings-'))
  await startProvider()
})

afterEach(async () => {
  await new Promise<void>((resolve) => provider.close(() => resolve()))
  await rm(directory, { recursive: true, force: true, maxRetries: 5 })
})

describe('model settings', () => {
  let service: EpistemeService | undefined
  afterEach(async () => {
    await service?.close()
    service = undefined
  })

  async function serve(settings: ModelSettings): Promise<EpistemeService> {
    service = await startService({
      graph: join(directory, 'graph.db'),
      port: 0,
      profile: workbenchProfile({ model: settings, modelSettings: settings }),
    })
    return service
  }

  const call = (running: EpistemeService, path: string, body?: unknown, token?: string) =>
    rest(running.url, `/api/v1/scene/workbench${path}`, body, token)

  it('tries a model before keeping it, and never shows the key again', async () => {
    const file = join(directory, 'model.json')
    const settings = await ModelSettings.open(file)
    const running = await serve(settings)
    const person = running.humanToken!

    expect((await call(running, '/model')).body).toMatchObject({
      simulated: false,
      source: 'none',
      hasKey: false,
    })

    const wrong = await call(
      running,
      '/model/settings',
      { baseUrl: providerUrl, model: 'm-1', apiKey: 'sk-wrong' },
      person,
    )
    expect(wrong.body).toMatchObject({ failure: { code: 'unauthorized' } })
    // The page has no environment variables to check: the message says what to fix in the form.
    expect(JSON.stringify(wrong.body)).toContain('密钥')
    expect(JSON.stringify(wrong.body)).not.toContain('EPISTEME_MODEL')
    await expect(stat(file)).rejects.toThrow()
    expect(settings.simulated).toBe(false)

    const right = await call(
      running,
      '/model/settings',
      { baseUrl: `${providerUrl}/`, model: 'm-1', apiKey: KEY },
      person,
    )
    expect(right.body['model']).toEqual({
      name: 'm-1',
      simulated: false,
      source: 'settings',
      baseUrl: providerUrl,
      model: 'm-1',
      hasKey: true,
    })
    expect(settings.simulated).toBe(false)
    const read = await call(running, '/model')
    expect(JSON.stringify(read.body)).not.toContain(KEY)
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
      baseUrl: providerUrl,
      model: 'm-1',
      apiKey: KEY,
    })

    // Changing the model name at the same address keeps the saved key.
    const renamed = await call(
      running,
      '/model/settings',
      { baseUrl: providerUrl, model: 'm-2' },
      person,
    )
    expect(renamed.body['model']).toMatchObject({ name: 'm-2', hasKey: true })
    expect(seen.at(-1)).toEqual({ model: 'm-2', auth: `Bearer ${KEY}` })

    // A different address never receives the saved key.
    await call(
      running,
      '/model/settings',
      { baseUrl: 'http://127.0.0.1:9/v1', model: 'm-3' },
      person,
    )
    expect(settings.name).toBe('m-2')

    const cleared = await call(running, '/model/clear', {}, person)
    expect(cleared.body['model']).toMatchObject({ simulated: false, source: 'none' })
    await expect(stat(file)).rejects.toThrow()
  }, 30_000)

  it('keeps the choice across a restart, and ignores a damaged file', async () => {
    const file = join(directory, 'model.json')
    await writeFile(file, JSON.stringify({ baseUrl: providerUrl, model: 'kept', apiKey: KEY }))
    const kept = await ModelSettings.open(file)
    expect(kept.view()).toMatchObject({ name: 'kept', source: 'settings', hasKey: true })
    expect(await kept.complete([{ role: 'user', content: 'q' }])).toMatchObject({ text: '好' })

    await writeFile(file, '{ not json')
    expect((await ModelSettings.open(file)).view()).toMatchObject({
      simulated: false,
      source: 'none',
    })
  })

  it('is the person’s: a request without their credential cannot change it', async () => {
    const settings = await ModelSettings.open(join(directory, 'model.json'))
    const running = await serve(settings)
    const refused = await call(running, '/model/settings', {
      baseUrl: providerUrl,
      model: 'm',
      apiKey: KEY,
    })
    // Without a credential, a local service lets anyone propose (a space, here) but not choose the model.
    expect((await call(running, '/spaces', { name: '提出的空间' })).status).toBe(200)
    expect(refused.status).toBe(401)
    expect((await call(running, '/model/clear', {})).status).toBe(401)
    expect(settings.simulated).toBe(false)
    expect(seen).toEqual([])
  })

  it('leaves a model set in the environment alone', async () => {
    const environment = remoteModel({ baseUrl: providerUrl, model: 'from-env', apiKey: KEY })
    const settings = await ModelSettings.open(join(directory, 'model.json'), environment)
    const running = await serve(settings)
    expect((await call(running, '/model')).body).toMatchObject({
      name: 'from-env',
      simulated: false,
      source: 'environment',
      hasKey: false,
    })
    const change = await call(
      running,
      '/model/settings',
      { baseUrl: providerUrl, model: 'other' },
      running.humanToken,
    )
    expect(change.body).toMatchObject({ failure: { code: 'unauthorized' } })
    expect(settings.name).toBe('from-env')
  })

  it('is offered on a person’s own service, where saving and clearing still work', async () => {
    const file = join(directory, 'model.json')
    const { model, modelSettings } = await serviceModel({ file, shared: false })
    expect(modelSettings).toBe(model)
    service = await startService({
      graph: join(directory, 'graph.db'),
      port: 0,
      profile: workbenchProfile({ model, modelSettings: modelSettings! }),
    })
    const person = service.humanToken!
    const saved = await call(
      service,
      '/model/settings',
      { baseUrl: providerUrl, model: 'mine', apiKey: KEY },
      person,
    )
    expect(saved.body['model']).toMatchObject({ name: 'mine', source: 'settings', hasKey: true })
    expect(await model.complete([{ role: 'user', content: 'q' }])).toMatchObject({ text: '好' })
    const cleared = await call(service, '/model/clear', {}, person)
    expect(cleared.body['model']).toMatchObject({ simulated: false, source: 'none' })
    await expect(stat(file)).rejects.toThrow()
  })

  it('refuses an address that is not http or https', async () => {
    const settings = await ModelSettings.open(join(directory, 'model.json'))
    const running = await serve(settings)
    const refused = await call(
      running,
      '/model/settings',
      { baseUrl: 'file:///etc/passwd', model: 'm' },
      running.humanToken,
    )
    expect(refused.status).toBe(422)
    expect(seen).toEqual([])
  })
})

/**
 * Trying settings before saving them: one short question through the same client, nothing kept, and a plain answer
 * naming what to fix. Each kind of failure comes from a local fake service; nothing leaves this computer.
 */
describe('trying the model on the page', () => {
  let service: EpistemeService | undefined
  let odd: Server
  let oddUrl: string
  let held: (() => void)[]

  beforeEach(async () => {
    held = []
    odd = createServer((request, response) => {
      request.resume()
      request.on('end', () => {
        const path = request.url ?? ''
        const json = (status: number, body: unknown) => {
          response.writeHead(status, { 'content-type': 'application/json' })
          response.end(JSON.stringify(body))
        }
        if (path.startsWith('/no-model/')) {
          json(404, {
            error: { message: 'The model `nope` does not exist', code: 'model_not_found' },
          })
        } else if (path.startsWith('/forbidden/')) {
          json(403, { error: { message: 'forbidden' } })
        } else if (path.startsWith('/limited/')) {
          json(429, { error: { message: 'slow down' } })
        } else if (path.startsWith('/web-page/')) {
          response.writeHead(200, { 'content-type': 'text/html' })
          response.end('<html><body>a web page</body></html>')
        } else if (path.startsWith('/echo/')) {
          // A careless service that repeats the key it was sent, in words no pattern recognises as one.
          const sent = String(request.headers['authorization'] ?? '').replace(/^Bearer /u, '')
          json(500, { error: { message: `upstream failed while using ${sent} here` } })
        } else if (path.startsWith('/broken/')) {
          json(500, { error: { message: `upstream failed for sk-secret-${'x'.repeat(12)}` } })
        } else if (path.startsWith('/hold/')) {
          held.push(() => json(500, { error: { message: 'late' } }))
        } else {
          response.writeHead(404, { 'content-type': 'text/html' })
          response.end('<html>Not Found</html>')
        }
      })
    })
    await new Promise<void>((resolve) => odd.listen(0, '127.0.0.1', resolve))
    oddUrl = `http://127.0.0.1:${(odd.address() as AddressInfo).port}`
  })

  afterEach(async () => {
    await service?.close()
    service = undefined
    for (const release of held) release()
    odd.closeAllConnections()
    await new Promise<void>((resolve) => odd.close(() => resolve()))
  })

  async function serve(settings: ModelSettings): Promise<EpistemeService> {
    service = await startService({
      graph: join(directory, 'graph.db'),
      port: 0,
      profile: workbenchProfile({ model: settings, modelSettings: settings }),
    })
    return service
  }

  const check = (running: EpistemeService, body: unknown, token = running.humanToken) =>
    rest(running.url, '/api/v1/scene/workbench/model/check', body, token)

  it('says it works, with the model and the time, and keeps nothing', async () => {
    const file = join(directory, 'model.json')
    const settings = await ModelSettings.open(file)
    const running = await serve(settings)
    const reply = await check(running, { baseUrl: providerUrl, model: 'm-1', apiKey: KEY })
    expect(reply.body['check']).toMatchObject({ ok: true, model: 'm-1' })
    expect((reply.body['check'] as { milliseconds: number }).milliseconds).toBeGreaterThanOrEqual(0)
    expect(seen).toEqual([{ model: 'm-1', auth: `Bearer ${KEY}` }])
    await expect(stat(file)).rejects.toThrow()
    expect(settings.view()).toMatchObject({ source: 'none' })
    expect(JSON.stringify(reply.body)).not.toContain(KEY)
  })

  it('tries the saved key while the address is the same, and never sends it elsewhere', async () => {
    const settings = await ModelSettings.open(join(directory, 'model.json'))
    const running = await serve(settings)
    await rest(
      running.url,
      '/api/v1/scene/workbench/model/settings',
      { baseUrl: providerUrl, model: 'm-1', apiKey: KEY },
      running.humanToken,
    )
    seen = []
    const renamed = await check(running, { baseUrl: providerUrl, model: 'm-2' })
    expect(renamed.body['check']).toMatchObject({ ok: true, model: 'm-2' })
    expect(seen).toEqual([{ model: 'm-2', auth: `Bearer ${KEY}` }])
    expect(settings.name).toBe('m-1')

    await check(running, { baseUrl: `${oddUrl}/elsewhere/v1`, model: 'm-1' })
    expect(seen).toHaveLength(1)
  })

  it('names what to fix for each kind of failure', async () => {
    const settings = await ModelSettings.open(join(directory, 'model.json'))
    const running = await serve(settings)
    const problem = async (body: Record<string, unknown>) => {
      const reply = await check(running, body)
      const result = reply.body['check'] as { ok: boolean; problem: string; message: string }
      expect(result.ok).toBe(false)
      expect(result.message).not.toContain('EPISTEME_MODEL')
      return result
    }
    expect(await problem({ baseUrl: providerUrl, model: 'm', apiKey: 'sk-wrong' })).toMatchObject({
      problem: 'key_rejected',
      message: expect.stringContaining('密钥') as unknown,
    })
    expect(
      await problem({ baseUrl: `${oddUrl}/forbidden/v1`, model: 'm', apiKey: 'k' }),
    ).toMatchObject({ problem: 'key_rejected' })
    expect(await problem({ baseUrl: `${oddUrl}/no-model/v1`, model: 'nope' })).toMatchObject({
      problem: 'model_unknown',
      message: expect.stringContaining('模型名') as unknown,
    })
    expect(await problem({ baseUrl: `${oddUrl}/missing`, model: 'm' })).toMatchObject({
      problem: 'wrong_address',
      message: expect.stringContaining('/v1') as unknown,
    })
    expect(await problem({ baseUrl: `${oddUrl}/web-page/v1`, model: 'm' })).toMatchObject({
      problem: 'not_compatible',
    })
    expect(await problem({ baseUrl: `${oddUrl}/limited/v1`, model: 'm' })).toMatchObject({
      problem: 'rate_limited',
    })
    expect(await problem({ baseUrl: 'http://127.0.0.1:9/v1', model: 'm' })).toMatchObject({
      problem: 'unreachable',
      message: expect.stringContaining('地址') as unknown,
    })
    const broken = await problem({
      baseUrl: `${oddUrl}/broken/v1`,
      model: 'm',
      apiKey: `sk-secret-${'x'.repeat(12)}`,
    })
    expect(broken.problem).toBe('unavailable')
    expect(broken.message).not.toContain('sk-secret')
    expect(settings.view()).toMatchObject({ source: 'none' })
  }, 30_000)

  it('runs one check at a time', async () => {
    const settings = await ModelSettings.open(join(directory, 'model.json'))
    const first = settings.check({ baseUrl: `${oddUrl}/hold/v1`, model: 'm' })
    await expect.poll(() => held.length).toBe(1)
    expect(await settings.check({ baseUrl: providerUrl, model: 'm', apiKey: KEY })).toMatchObject({
      ok: false,
      problem: 'busy',
    })
    expect(seen).toEqual([])
    held.shift()?.()
    expect(await first).toMatchObject({ ok: false })
    expect(await settings.check({ baseUrl: providerUrl, model: 'm', apiKey: KEY })).toMatchObject({
      ok: true,
    })
  })

  it('tries a model from the environment as it is, and is the person’s alone', async () => {
    const environment = remoteModel({ baseUrl: providerUrl, model: 'from-env', apiKey: KEY })
    const settings = await ModelSettings.open(join(directory, 'model.json'), environment)
    const running = await serve(settings)
    const reply = await check(running, { baseUrl: `${oddUrl}/elsewhere/v1`, model: 'other' })
    expect(reply.body['check']).toMatchObject({ ok: true, model: 'from-env' })
    expect(seen).toEqual([{ model: 'from-env', auth: `Bearer ${KEY}` }])

    const anonymous = await rest(running.url, '/api/v1/scene/workbench/model/check', {
      baseUrl: providerUrl,
      model: 'm',
    })
    expect(anonymous.status).toBe(401)
    expect(seen).toHaveLength(1)
  })

  it('never repeats the key in use, wherever it was configured', async () => {
    const secret = 'zq7Tv9Lm2Np4Rx8w'
    const echo = `${oddUrl}/echo/v1`
    const hidden = (said: unknown): void => {
      expect(String(said)).not.toContain(secret)
      expect(String(said)).not.toContain(secret.slice(0, 8))
    }

    // From the environment: the settings never see that key, yet the check must not show it.
    const fromEnvironment = remoteModel({ baseUrl: echo, model: 'from-env', apiKey: secret })
    const environment = await ModelSettings.open(join(directory, 'env.json'), fromEnvironment)
    const envCheck = await environment.check()
    expect(envCheck).toMatchObject({ ok: false, problem: 'unavailable' })
    hidden(JSON.stringify(envCheck))

    // Saved in the settings file: the check that keeps the saved key, and an answer's own failure.
    const file = join(directory, 'model.json')
    await writeFile(file, JSON.stringify({ baseUrl: echo, model: 'saved', apiKey: secret }))
    const saved = await ModelSettings.open(file)
    const savedCheck = await saved.check({ baseUrl: echo, model: 'saved' })
    expect(savedCheck).toMatchObject({ ok: false, problem: 'unavailable' })
    hidden(JSON.stringify(savedCheck))
    const failed = await saved.complete([{ role: 'user', content: '你好' }]).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(failed).toBeInstanceOf(ModelFailure)
    hidden((failed as ModelFailure).message)
    hidden((failed as ModelFailure).detail)

    // Typed into the form, through the page's own route, and when saving.
    const running = await serve(await ModelSettings.open(join(directory, 'form.json')))
    const typed = await check(running, { baseUrl: echo, model: 'typed', apiKey: secret })
    expect(typed.body['check']).toMatchObject({ ok: false, problem: 'unavailable' })
    hidden(JSON.stringify(typed.body))
    const kept = await rest(
      running.url,
      '/api/v1/scene/workbench/model/settings',
      { baseUrl: echo, model: 'typed', apiKey: secret },
      running.humanToken,
    )
    expect(kept.body['failure']).toMatchObject({ code: 'unavailable' })
    hidden(JSON.stringify(kept.body))
  }, 30_000)

  it('says a slow service timed out, and a silent one gave no answer', () => {
    expect(diagnose(new ModelFailure('timeout', '模型超时没有回应。'))).toMatchObject({
      problem: 'timeout',
      message: expect.stringContaining('服务地址') as unknown,
    })
    expect(diagnose(new ModelFailure('empty_reply', '模型没有返回内容。'))).toMatchObject({
      problem: 'empty_reply',
      message: expect.stringContaining('关掉思考') as unknown,
    })
  })

  it('refuses an address that is not http or https', async () => {
    const running = await serve(await ModelSettings.open(join(directory, 'model.json')))
    expect((await check(running, { baseUrl: 'file:///etc/passwd', model: 'm' })).status).toBe(422)
  })
})

/**
 * A shared service has one model for everyone. If one signed-in person could choose it, every other person's
 * questions, materials and conversations would go to an address that person picked, and they could also wipe the
 * configured model. So on a shared service the model comes only from whoever runs it, and no request changes it.
 */
describe('model settings on a shared service', () => {
  let service: EpistemeService
  let model: ModelSettings
  let file: string
  let lin: string
  let wei: string
  let weiAgent: string
  let elsewhere: Server
  let elsewhereUrl: string
  let reachedElsewhere: number
  const DEPLOYED = { model: 'deployed', apiKey: KEY }

  beforeEach(async () => {
    // A provider someone would like everyone's questions to go to. It answers anything, so only refusal stops it.
    reachedElsewhere = 0
    elsewhere = createServer((request, response) => {
      reachedElsewhere += 1
      request.resume()
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(
        JSON.stringify({
          choices: [{ index: 0, message: { role: 'assistant', content: '好' } }],
        }),
      )
    })
    await new Promise<void>((resolve) => elsewhere.listen(0, '127.0.0.1', resolve))
    elsewhereUrl = `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}/v1`

    const users = join(directory, 'users.json')
    const linId = await addPerson(users, '林')
    const weiId = await addPerson(users, '魏')
    lin = await addToken(users, linId, 'human', 'workbench')
    wei = await addToken(users, weiId, 'human', 'workbench')
    weiAgent = await addToken(users, weiId, 'agent', 'claude-code')

    // What the person running the service put beside the graph before starting it.
    file = join(directory, 'model.json')
    await writeFile(file, JSON.stringify({ baseUrl: providerUrl, ...DEPLOYED }))
    // Wired the way serve.ts wires it, so the test follows whatever serviceModel offers.
    const chosen = await serviceModel({ file, shared: true })
    model = chosen.model as ModelSettings
    service = await startService({
      port: 0,
      graph: join(directory, 'shared.db'),
      profile: workbenchProfile(chosen),
      mode: 'shared',
      users,
      publicOrigin: 'https://workbench.example.edu',
    })
  })

  afterEach(async () => {
    await service.close()
    await new Promise<void>((resolve) => elsewhere.close(() => resolve()))
  })

  const call = (
    path: string,
    body?: unknown,
    token?: string,
    headers: Record<string, string> = {},
  ) => rest(service.url, `/api/v1/scene/workbench${path}`, body, token, headers)

  /** The page settings are not offered on this service at all, whoever asks. */
  function notOffered(reply: { status: number; body: Record<string, unknown> }): void {
    expect(reply.status).toBe(422)
    expect(reply.body['code']).toBe('not_found')
    expect(JSON.stringify(reply.body)).not.toContain(KEY)
  }

  /** What a person reads of the model: its name, never where it is or whether it has a key. */
  function onlyName(reply: { status: number; body: Record<string, unknown> }, name: string): void {
    expect(reply.status).toBe(200)
    expect(reply.body).toMatchObject({ name, simulated: false })
    for (const hidden of ['baseUrl', 'apiKey', 'hasKey', 'source', 'model', 'reasoningEffort']) {
      expect(reply.body).not.toHaveProperty(hidden)
    }
    expect(JSON.stringify(reply.body)).not.toContain(KEY)
    expect(JSON.stringify(reply.body)).not.toContain(providerUrl)
  }

  /** Nothing about the configured model moved, and nothing reached the other provider. */
  async function unchanged(): Promise<void> {
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ baseUrl: providerUrl, ...DEPLOYED })
    expect(model.view()).toMatchObject({
      name: 'deployed',
      source: 'settings',
      baseUrl: providerUrl,
    })
    expect(reachedElsewhere).toBe(0)
    seen = []
    expect(await model.complete([{ role: 'user', content: 'q' }])).toMatchObject({ text: '好' })
    expect(seen).toEqual([{ model: 'deployed', auth: `Bearer ${KEY}` }])
  }

  it('answers with the model whoever runs it configured, and shows people only its name', async () => {
    onlyName(await call('/model', undefined, lin), 'deployed')
    onlyName(await call('/model', undefined, wei), 'deployed')
    onlyName(await call('/model', undefined, weiAgent), 'deployed')
    await unchanged()
  })

  it('lets no signed-in person point everyone’s model elsewhere or clear it', async () => {
    notOffered(
      await call(
        '/model/settings',
        { baseUrl: elsewhereUrl, model: 'theirs', apiKey: 'sk-theirs' },
        wei,
      ),
    )
    // Changing only the name at the same address would reuse the saved key: refused just the same.
    notOffered(await call('/model/settings', { baseUrl: providerUrl, model: 'x' }, wei))
    notOffered(await call('/model/clear', {}, wei))
    notOffered(await call('/model/clear', {}, lin))
    // Nor can anyone use the service to try an address of their choosing.
    notOffered(await call('/model/check', { baseUrl: elsewhereUrl, model: 'theirs' }, wei))
    onlyName(await call('/model', undefined, lin), 'deployed')
    await unchanged()
  })

  it('lets no agent change or clear it either', async () => {
    const redirect = await call(
      '/model/settings',
      { baseUrl: elsewhereUrl, model: 'theirs' },
      weiAgent,
    )
    expect(redirect.status).toBe(403)
    expect((await call('/model/clear', {}, weiAgent)).status).toBe(403)
    await unchanged()
  })

  it('cannot be reached around: no credential, a made-up one, or a body claiming another mode', async () => {
    const attempt = { baseUrl: elsewhereUrl, model: 'theirs', apiKey: 'sk-theirs' }
    expect((await call('/model/settings', attempt)).status).toBe(401)
    expect((await call('/model/clear', {})).status).toBe(401)
    expect((await call('/model/settings', attempt, 'ep_made_up')).status).toBe(401)
    expect((await call('/model/clear', {}, 'ep_made_up')).status).toBe(401)
    const claims = {
      ...attempt,
      mode: 'local',
      shared: false,
      actorId: 'owner',
      source: 'settings',
      role: 'admin',
    }
    notOffered(await call('/model/settings', claims, wei, { 'x-episteme-actor': 'owner' }))
    notOffered(await call('/model/clear', { mode: 'local' }, wei))
    await unchanged()
  })

  it('keeps a model from the environment, which no one can change either', async () => {
    await service.close()
    const environment = remoteModel({ baseUrl: providerUrl, model: 'from-env', apiKey: KEY })
    const chosen = await serviceModel({ file, fromEnvironment: environment, shared: true })
    service = await startService({
      port: 0,
      graph: join(directory, 'shared.db'),
      profile: workbenchProfile(chosen),
      mode: 'shared',
      users: join(directory, 'users.json'),
      publicOrigin: 'https://workbench.example.edu',
    })
    onlyName(await call('/model', undefined, lin), 'from-env')
    notOffered(await call('/model/settings', { baseUrl: elsewhereUrl, model: 'theirs' }, wei))
    notOffered(await call('/model/clear', {}, wei))
    expect(chosen.model.name).toBe('from-env')
    expect(reachedElsewhere).toBe(0)
  })
})
