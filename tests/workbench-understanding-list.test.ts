import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startService, type EpistemeService } from '@episteme/service'
import { ModelSettings, workbenchProfile, type HeldNode, type Space } from '@mindlink/workbench'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  countLine,
  filterNodes,
  isFiltered,
  materialGroups,
  NO_FILTER,
  NO_SOURCE,
} from '../apps/workbench/web/src/understandingList.js'
import { pageBody } from './rest.js'

/**
 * A long list of what a person holds, as before an exam, narrowed by material, to what practice went wrong on, and
 * by their own words. Items come in through the REST API as a page sends them, with no model.
 */

const held = (nodeId: string, label: string, materials: readonly string[] = []): HeldNode => ({
  nodeId,
  label,
  type: 'concept',
  understanding: [],
  author: 'me',
  relations: [],
  elsewhere: [],
  withdrawn: false,
  conflict: false,
  openChallenges: 0,
  topics: materials.map((materialId) => ({ materialId, title: `${materialId}.md` })),
})

describe('narrowing the list', () => {
  const nodes = [
    held('a', '动量把过去的梯度累积起来', ['m1']),
    held('b', 'Adam 用偏差校正', ['m1', 'm2']),
    held('c', '学习率太大会发散', ['m2']),
    held('d', '对话里说的：Batch Norm 稳定训练'),
    held('e', 'adam 的二次矩估计', ['m2']),
  ]

  it('groups by material, most items first, with items resting on none as their own group', () => {
    expect(materialGroups(nodes)).toEqual([
      { key: 'm2', title: 'm2.md', count: 3 },
      { key: 'm1', title: 'm1.md', count: 2 },
      { key: NO_SOURCE, title: '无出处', count: 1 },
    ])
    expect(materialGroups(nodes.slice(0, 3)).map((group) => group.key)).toEqual(['m1', 'm2'])
  })

  it('takes the material from the passage an item was kept from', () => {
    const kept = {
      ...held('f', '自己的话'),
      origin: {
        passage: { materialId: 'm3', title: '笔记.md' },
      },
    } as unknown as HeldNode
    expect(materialGroups([kept])).toEqual([{ key: 'm3', title: '笔记.md', count: 1 }])
  })

  it('keeps one material, the shaky ones and the words typed, together', () => {
    const ids = (filter: Partial<typeof NO_FILTER> & { material?: string }, shaky = ['b', 'c']) =>
      filterNodes(nodes, { ...NO_FILTER, ...filter }, new Set(shaky)).map((node) => node.nodeId)
    expect(ids({})).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(ids({ material: 'm1' })).toEqual(['a', 'b'])
    expect(ids({ material: NO_SOURCE })).toEqual(['d'])
    expect(ids({ shakyOnly: true })).toEqual(['b', 'c'])
    expect(ids({ material: 'm1', shakyOnly: true })).toEqual(['b'])
    // Case does not matter, and every word typed has to be there.
    expect(ids({ text: 'ADAM' })).toEqual(['b', 'e'])
    expect(ids({ text: ' adam  二次矩 ' })).toEqual(['e'])
    expect(ids({ text: '没有这个词' })).toEqual([])
    expect(isFiltered({ ...NO_FILTER, text: '   ' })).toBe(false)
    expect(isFiltered({ ...NO_FILTER, material: NO_SOURCE })).toBe(true)
  })

  it('says the counts plainly', () => {
    expect(countLine(312, 18, 312, false)).toBe('共 312 条，不稳 18 条')
    expect(countLine(312, 0, 312, false)).toBe('共 312 条')
    expect(countLine(312, 18, 40, true)).toBe('筛出 40 条（共 312 条，不稳 18 条）')
  })
})

describe('a long list from the REST API', () => {
  const scene = '/scene/workbench'
  let directory: string
  let service: EpistemeService
  let space: Space
  const call = <T>(path: string, body?: unknown) => pageBody<T>(service, path, body)
  const materials: { id: string; lines: string[] }[] = []

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'mindlink-understanding-list-'))
    const settings = await ModelSettings.open(join(directory, 'model.json'))
    service = await startService({
      graph: join(directory, 'graph.db'),
      port: 0,
      profile: workbenchProfile({ model: settings, modelSettings: settings }),
    })
    space = (await call<{ space: Space }>(`${scene}/spaces`, { name: '期末' })).space
    for (const [name, size] of [
      ['优化', 8],
      ['概率', 4],
    ] as const) {
      const lines = Array.from(
        { length: size },
        (_, at) => `${name}第${at}条：这一句讲的是${name}里的第${at}个要点，用到梯度下降。`,
      )
      const text = `# ${name}\n\n${lines.join('\n\n')}\n`
      const added = await call<{ id: string }>(`${scene}/materials`, {
        space: space.id,
        fileName: `${name}.md`,
        contentBase64: Buffer.from(text).toString('base64'),
      })
      materials.push({ id: added.id, lines })
      for (const line of lines) {
        const start = text.indexOf(line)
        const { suggestions } = await call<{ suggestions: { id: string }[] }>(
          `${scene}/candidates/passage`,
          {
            space: space.id,
            material: added.id,
            version: 1,
            start,
            end: start + line.length,
            // The person's own words, not the line copied: a blank on words they wrote tests nothing.
            label: `我记下${name}的第${line.split('条')[0]!.slice(name.length)}条`,
          },
        )
        await call('/suggestions/decide', { id: suggestions[0]!.id, action: 'accept' })
      }
    }
  })

  afterAll(async () => {
    await service.close()
    await rm(directory, { recursive: true, force: true, maxRetries: 5 })
  })

  it('groups the items by the material they were kept from, and quizzes one material only', async () => {
    const { nodes } = await call<{ nodes: HeldNode[] }>(`${scene}/understanding?space=${space.id}`)
    expect(nodes).toHaveLength(12)
    const [optimisation, probability] = materials
    expect(materialGroups(nodes)).toEqual([
      { key: optimisation!.id, title: '优化.md', count: 8 },
      { key: probability!.id, title: '概率.md', count: 4 },
    ])
    const picked = filterNodes(nodes, { ...NO_FILTER, material: probability!.id }, new Set())
    expect(picked).toHaveLength(4)

    // A round on the one material the list is narrowed to asks about its items and nothing else.
    const round = await call<{ questions: { attempt: string; node: string }[] }>(
      `${scene}/quiz/start`,
      { space: space.id, nodes: picked.map((node) => node.nodeId), count: 10 },
    )
    expect(round.questions.map((question) => question.node).sort()).toEqual(
      picked.map((node) => node.nodeId).sort(),
    )

    // A wrong answer makes that item shaky, and the shaky filter finds it among the rest.
    await call(`${scene}/quiz/answer`, {
      attempt: round.questions[0]!.attempt,
      response: '不知道',
    })
    const { standings } = await call<{ standings: { node: string; status: string }[] }>(
      `${scene}/quiz/standing?space=${space.id}`,
    )
    const shaky = new Set(
      standings.filter((standing) => standing.status === 'shaky').map((standing) => standing.node),
    )
    expect(shaky).toEqual(new Set([round.questions[0]!.node]))
    expect(filterNodes(nodes, { ...NO_FILTER, shakyOnly: true }, shaky)).toHaveLength(1)
    expect(filterNodes(nodes, { ...NO_FILTER, text: '第3条' }, shaky)).toHaveLength(2)
  })
})
