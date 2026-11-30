import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { learnStateDimensions } from '@episteme/domain-learn'
import {
  checkSkills,
  loadSkillDirectory,
  type SkillInput,
  type SkillRegistry,
  type EngineContext,
  type ProjectSettings,
} from '@mindlink/workbench/skills'
import { expect } from 'vitest'

/**
 * Skills and projects for the engine tests: the format draft's `apply` flow from the fixtures, plus small user
 * skills for lean mode and agent orchestration, and a project source standing in for MindLink#10.
 */

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures')

/** A skill library holding only the speedrun flow, as the real one does until the others are written. */
export const speedrunLibrary = {
  get: () => undefined,
  resolve: () => undefined,
  list: () => [{ level: 'flow', key: 'builtin:speedrun' }] as never,
}

export const VOCABULARY = {
  dimensions: learnStateDimensions.map((dimension) => dimension.id),
  tools: ['state_gaps', 'recent_turns', 'course_hotspots'],
}

/** A user lesson with one intensity, `tell`, and no result fields unless given. */
export function lesson(
  id: string,
  options: {
    readonly dimensions?: readonly string[]
    readonly cost?: 'low' | 'medium' | 'high'
    readonly intensities?: readonly string[]
    readonly result?: string
  } = {},
): SkillInput {
  const intensities = options.intensities ?? ['tell']
  const sections = intensities.map(
    (intensity) => `## ${intensity}\n\n${id} 的 ${intensity} 说明。\n`,
  )
  const text = `---
format: 2
name: ${id}
level: lesson
title: 活动 ${id}
description: 测试用的活动 ${id}。
dimensions: [${(options.dimensions ?? []).join(', ')}]
intensities: [${intensities.join(', ')}]
cost: ${options.cost ?? 'low'}
${options.result ?? 'result: {}'}
---

${sections.join('\n')}${options.result === undefined ? '' : '\n## 结果\n\n按实际情况填。\n'}
## 结束条件

做完。
`
  return { source: 'user', name: id, files: new Map([['SKILL.md', text]]) }
}

export function flow(
  id: string,
  orchestration: 'fixed' | 'agent',
  steps: readonly string[],
): SkillInput {
  const text = `---
format: 2
name: ${id}
level: flow
title: 工作流 ${id}
description: 测试用的工作流 ${id}。
orchestration: ${orchestration}
uses:
${steps.map((step) => `  - ${step}`).join('\n')}
---
${orchestration === 'agent' ? '\n## 编排说明\n\n缺口最大的先做。\n' : ''}`
  return { source: 'user', name: id, files: new Map([['SKILL.md', text]]) }
}

/** The user skills beside the fixtures. */
const USER_SKILLS: readonly SkillInput[] = [
  lesson('light-a', { dimensions: ['exposure'] }),
  lesson('light-b', { dimensions: ['articulation'] }),
  lesson('heavy', { dimensions: ['evidence'], cost: 'high' }),
  lesson('none'),
  lesson('scored', {
    intensities: ['tell', 'ask'],
    result: `result:
  done:
    type: boolean
    required: true
  tries:
    type: integer
    min: 1
    max: 3`,
  }),
  flow('lean-flow', 'fixed', ['use: user:light-a', 'use: user:heavy', 'use: user:light-b']),
  flow('pick', 'agent', [
    'use: user:light-a',
    'use: user:light-b',
    'use: user:none',
    'use: user:heavy',
  ]),
]

/**
 * The fixtures and the user skills, checked together; fails the test on any issue. A user skill in `extra` replaces
 * the one with its name.
 */
export async function registryOf(extra: readonly SkillInput[] = []): Promise<SkillRegistry> {
  const inputs = [
    ...(await loadSkillDirectory(FIXTURES, 'builtin')),
    ...USER_SKILLS.filter((skill) => !extra.some((other) => other.name === skill.name)),
    ...extra,
  ]
  const { registry, issues } = checkSkills(inputs, VOCABULARY)
  expect(issues).toEqual([])
  return registry
}

/** Projects held in a map, standing in for MindLink#10's `getProject`. */
export function fakeProjects(projects: Record<string, ProjectSettings>): EngineContext['projects'] {
  return (_ports, id) => projects[id]
}
