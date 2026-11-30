import { learnStateDimensions } from '@episteme/domain-learn'
import {
  checkSkills,
  LIBRARY,
  loadSkillDirectory,
  nextStep,
  reportStep,
  resolvePlan,
  skillToolNames,
  type Skill,
  type SkillRegistry,
  type ResultValues,
} from '@mindlink/workbench/skills'
import { fixedClock, memoryPorts, stubState } from '@mindlink/platform/testing'
import { beforeAll, describe, expect, it } from 'vitest'
import { fakeProjects } from './engine-helpers.js'

/** The built-in skill library in `skills/`, and the `speedrun` flow it ships. */

let registry: SkillRegistry

beforeAll(async () => {
  const { registry: checked, issues } = checkSkills(await loadSkillDirectory(LIBRARY, 'builtin'), {
    dimensions: learnStateDimensions.map((dimension) => dimension.id),
    tools: skillToolNames,
  })
  expect(issues).toEqual([])
  registry = checked
})

const lookup = (key: string) => registry.get(key)

function skill(id: string): Skill {
  const found = registry.get(`builtin:${id}`)
  if (found === undefined) throw new Error(`no built-in skill ${id}`)
  return found
}

/** A skill's result from its first example at that intensity: the examples are the library's test data. */
function exampleResult(id: string, intensity: string): ResultValues {
  const example = skill(id).examples.find((candidate) => candidate.intensity === intensity)
  if (example === undefined) throw new Error(`${id} has no ${intensity} example`)
  return Object.fromEntries(example.result.map((field) => [field.name, field.value]))
}

describe('the built-in library', () => {
  it('holds the speedrun skills at their levels', () => {
    expect(
      registry
        .list()
        .map((entry) => [entry.name, entry.level])
        .sort(),
    ).toEqual([
      ['diagnose', 'lesson'],
      ['distill', 'lesson'],
      ['explain', 'lesson'],
      ['goal', 'lesson'],
      ['guide', 'lesson'],
      ['map', 'lesson'],
      ['predict-questions', 'action'],
      ['recall', 'lesson'],
      ['retell-check', 'action'],
      ['self-test', 'action'],
      ['speedrun', 'flow'],
      ['submit-distill', 'action'],
    ])
  })

  it('gives every teaching skill all three intensities, each with an example', () => {
    for (const entry of registry.list()) {
      if (entry.level !== 'action' && entry.level !== 'lesson') continue
      expect([...entry.intensities].sort(), entry.name).toEqual(['ask', 'hint', 'tell'])
      expect(
        [...new Set(entry.examples.map((example) => example.intensity))].sort(),
        entry.name,
      ).toEqual(['ask', 'hint', 'tell'])
    }
  })

  it('records in guide whether the learner picked, edited or ignored a predicted question', () => {
    const guide = skill('guide')
    expect(guide.result.find((field) => field.name === 'outcome')).toMatchObject({
      type: 'enum',
      values: ['picked', 'edited', 'ignored'],
    })
    expect(guide.steps.map((step) => step.use.key)).toEqual([
      'builtin:predict-questions',
      'builtin:retell-check',
    ])
    expect(skill('predict-questions').tools.map((tool) => tool.value)).toEqual([
      'state_gaps',
      'recent_turns',
      'course_hotspots',
    ])
  })
})

describe('builtin:speedrun', () => {
  it('resolves into a plan', () => {
    const plan = resolvePlan('builtin:speedrun', lookup, { intensity: 'ask' })
    expect(plan.orchestration).toBe('fixed')
    expect(
      plan.steps.map((step) => [step.path, step.intensity, step.intensitySource]),
    ).toMatchInlineSnapshot(`
        [
          [
            "goal",
            "ask",
            "project-default",
          ],
          [
            "diagnose",
            "ask",
            "project-default",
          ],
          [
            "map",
            "tell",
            "step",
          ],
          [
            "explain",
            "tell",
            "step",
          ],
          [
            "guide",
            "hint",
            "step",
          ],
          [
            "recall",
            "ask",
            "project-default",
          ],
          [
            "distill",
            "ask",
            "project-default",
          ],
        ]
      `)
    expect(plan.steps.find((step) => step.path === 'guide')!.params).toEqual({ max_questions: 3 })
    expect(plan.steps.find((step) => step.path === 'recall')!.params).toEqual({ count: 3 })
  })

  it('falls back to each skill’s first intensity without a project default', () => {
    expect(
      resolvePlan('builtin:speedrun', lookup).steps.map((step) => [step.path, step.intensity]),
    ).toEqual([
      ['goal', 'hint'],
      ['diagnose', 'hint'],
      ['map', 'tell'],
      ['explain', 'tell'],
      ['guide', 'hint'],
      ['recall', 'hint'],
      ['distill', 'hint'],
    ])
  })

  it('runs from goal to distill, reporting each step with its example’s result', async () => {
    const ports = memoryPorts('skills', { clock: fixedClock(1_000), state: stubState() })
    const context = {
      registry: () => registry,
      projects: fakeProjects({ p1: { workflowId: 'builtin:speedrun', guidance: 'hint' } }),
    }
    const first = await nextStep(ports, context, 'p1')
    expect(first.started).toBe(true)
    expect(first.instructions).toMatchObject({ skill: 'builtin:goal', intensity: 'hint' })
    expect(first.instructions!.text).toContain('project_update')

    const seen: string[] = []
    for (let answer = first; answer.state.current !== undefined; ) {
      const current = answer.state.current
      const id = current.skill.replace(/^builtin:/, '')
      seen.push(`${current.path}:${current.intensity}`)
      if (id === 'guide') {
        // Only the current intensity's section reaches the agent.
        expect(answer.instructions!.text).toContain('给一条线索')
        expect(answer.instructions!.text).not.toContain('绝不直接给出答案')
      }
      await reportStep(ports, 'p1', {
        step: current.path,
        result: exampleResult(id, current.intensity),
      })
      answer = await nextStep(ports, context, 'p1')
    }
    expect(seen).toEqual([
      'goal:hint',
      'diagnose:hint',
      'map:tell',
      'explain:tell',
      'guide:hint',
      'recall:hint',
      'distill:hint',
    ])
  })
})
