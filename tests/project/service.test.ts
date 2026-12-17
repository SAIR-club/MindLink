import { SimulatedModel } from '../simulated-model.js'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addPerson, addToken, startService, type EpistemeService } from '@episteme/service'
import { workbenchProfile } from '@mindlink/workbench'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { speedrunLibrary } from '../skills/engine-helpers.js'
import { serviceCaller } from '../mcp-wire.js'
import { removeDir } from '../fs.js'

/**
 * Learning projects through the running service (MindLink#10): two people on one shared deployment, each with a
 * human token for REST and an agent token for MCP.
 */

type Json = Record<string, unknown>

const API = '/api/v1/scene/workbench'

let directory: string
let service: EpistemeService
let tokens: { linHuman: string; linAgent: string; meiHuman: string; meiAgent: string }

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'mindlink-project-'))
  const users = join(directory, 'users.json')
  const lin = await addPerson(users, 'Lin')
  const mei = await addPerson(users, 'Mei')
  tokens = {
    linHuman: await addToken(users, lin, 'human', 'workspace'),
    linAgent: await addToken(users, lin, 'agent', 'claude-code'),
    meiHuman: await addToken(users, mei, 'human', 'workspace'),
    meiAgent: await addToken(users, mei, 'agent', 'codex'),
  }
  service = await startService({
    mode: 'shared',
    users,
    publicOrigin: 'https://mindlink.test',
    graph: join(directory, 'graph.db'),
    port: 0,
    profile: workbenchProfile({
      model: new SimulatedModel(),
      registry: () => speedrunLibrary,
    }),
  })
})

afterEach(async () => {
  await service.close()
  await removeDir(directory)
})

async function rest(
  token: string,
  method: 'GET' | 'POST',
  path: string,
  body?: Json,
): Promise<{ status: number; body: Json }> {
  const response = await fetch(`${service.url}${API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: response.status, body: (await response.json().catch(() => ({}))) as Json }
}

const agent = (token: string, name: string) =>
  serviceCaller(() => service.mcpUrl, { name, version: '1' }, token)

async function create(token: string, body: Json): Promise<Json> {
  const created = await rest(token, 'POST', '/projects/create', body)
  expect(created.status).toBe(200)
  return created.body['project'] as Json
}

describe('projects over REST', () => {
  it('creates, changes and archives a project', async () => {
    const project = await create(tokens.linHuman, {
      title: '线性代数',
      course: 'MATH101',
      goalType: 'speedrun',
    })
    expect(project).toMatchObject({ workflowId: 'builtin:speedrun', guidance: 'hint' })
    const id = project['id'] as string

    const changed = await rest(tokens.linHuman, 'POST', '/projects/update', {
      id,
      guidance: 'ask',
      delegation: true,
    })
    expect(changed.status).toBe(200)
    expect(changed.body['project']).toMatchObject({ guidance: 'ask', delegation: true })

    const archived = await rest(tokens.linHuman, 'POST', '/projects/archive', { id })
    expect(archived.status).toBe(200)
    expect((await rest(tokens.linHuman, 'GET', '/projects')).body['projects']).toEqual([])
    const all = await rest(tokens.linHuman, 'GET', '/projects?archived=include')
    expect(all.body['projects']).toEqual([expect.objectContaining({ id, archived: true })])

    const refused = await rest(tokens.linHuman, 'POST', '/projects/update', { id, goal: 'x' })
    expect(refused.status).toBe(422)
  })

  it('keeps each person’s projects their own', async () => {
    const lin = await create(tokens.linHuman, { title: 'Lin 的项目', goalType: 'speedrun' })
    await create(tokens.meiHuman, { title: 'Mei 的项目', goalType: 'speedrun' })

    const linList = (await rest(tokens.linHuman, 'GET', '/projects')).body['projects'] as Json[]
    const meiList = (await rest(tokens.meiHuman, 'GET', '/projects')).body['projects'] as Json[]
    expect(linList.map((project) => project['title'])).toEqual(['Lin 的项目'])
    expect(meiList.map((project) => project['title'])).toEqual(['Mei 的项目'])

    const id = lin['id'] as string
    expect((await rest(tokens.meiHuman, 'GET', `/projects/show?id=${id}`)).status).toBe(422)
    expect(
      (await rest(tokens.meiHuman, 'POST', '/projects/update', { id, title: 'taken' })).status,
    ).toBe(422)
    const meiTool = await agent(tokens.meiAgent, 'codex')('project_open', { id })
    expect(meiTool.isError).toBe(true)
    expect(JSON.stringify(meiTool)).toContain('project_not_found')
    expect((await rest(tokens.linHuman, 'GET', `/projects/show?id=${id}`)).body['project']).toEqual(
      lin,
    )
  })
})

describe('workflows a project may use', () => {
  it('lists only the workflows the block library has', async () => {
    const listed = await rest(tokens.linHuman, 'GET', '/projects/workflows')
    expect(listed.body['workflows']).toEqual(['builtin:speedrun'])
  })

  it('refuses to create a project on a workflow the library lacks, in Chinese', async () => {
    for (const goalType of ['apply', 'deep']) {
      const refused = await rest(tokens.linHuman, 'POST', '/projects/create', {
        title: 'x',
        goalType,
      })
      expect(refused.status).toBe(422)
      expect(refused.body['code']).toBe('workflow_unavailable')
      expect(String(refused.body['error'])).toMatch(/还不能用/)
    }
    expect((await rest(tokens.linHuman, 'GET', '/projects')).body['projects']).toEqual([])
  })

  it('refuses to switch a project to one, and keeps accepting the speedrun', async () => {
    const { id } = (await create(tokens.linHuman, { title: 'x', goalType: 'speedrun' })) as {
      id: string
    }
    for (const workflowId of ['builtin:apply', 'builtin:deep', 'builtin:nothing', 'user:mine']) {
      const refused = await rest(tokens.linHuman, 'POST', '/projects/update', { id, workflowId })
      expect(refused.status).toBe(422)
      expect(refused.body['code']).toBe('workflow_unavailable')
    }
    const same = await rest(tokens.linHuman, 'POST', '/projects/update', {
      id,
      workflowId: 'builtin:speedrun',
    })
    expect(same.status).toBe(200)
    expect(same.body['project']).toMatchObject({ workflowId: 'builtin:speedrun' })
  })
})

describe('projects over MCP', () => {
  it('opens a project, writes back a goal, and reads it on the next open', async () => {
    const { id } = (await create(tokens.linHuman, {
      title: '概率论',
      course: 'MATH201',
      goalType: 'speedrun',
    })) as { id: string }
    const call = agent(tokens.linAgent, 'claude-code')

    const listed = await call('project_list', {})
    expect(listed.structuredContent?.['projects']).toEqual([expect.objectContaining({ id })])

    const first = await call('project_open', { id })
    expect(first.isError).not.toBe(true)
    expect(first.structuredContent?.['summary']).toEqual({
      scope: 'MATH201',
      missing: ['goal', 'deadline', 'baseline'],
    })

    const updated = await call('project_update', {
      id,
      goal: '期末前能独立做条件概率的题',
      deadline: '2026-12-20',
    })
    expect(updated.isError).not.toBe(true)

    const second = await call('project_open', { id })
    expect(second.structuredContent?.['project']).toMatchObject({
      goal: '期末前能独立做条件概率的题',
      deadline: '2026-12-20',
    })
    expect(second.structuredContent?.['summary']).toMatchObject({ missing: ['baseline'] })
    expect(second.content?.[0]?.text).toContain('Not yet asked: baseline.')
  })

  it('refuses an agent anything beyond goal, deadline and baseline', async () => {
    const { id } = (await create(tokens.linHuman, { title: 'x', goalType: 'speedrun' })) as {
      id: string
    }
    const refused = await agent(tokens.linAgent, 'claude-code')('project_update', {
      id,
      delegation: true,
    })
    expect(refused.isError).toBe(true)
    expect(JSON.stringify(refused)).toContain('must NOT have additional properties')
    const shown = await rest(tokens.linHuman, 'GET', `/projects/show?id=${id}`)
    expect(shown.body['project']).toMatchObject({ delegation: false })
  })
})
