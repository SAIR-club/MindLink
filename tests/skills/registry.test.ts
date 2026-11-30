import { checkSkills, type SkillInput } from '@mindlink/workbench/skills'
import { describe, expect, it } from 'vitest'
import { FRAGMENT, PRIMITIVE, VOCABULARY, baseBlocks, edit, inputsOf } from './helpers.js'

/** The registry of the three sources (skill format, section 6): namespaced, never overriding. */

const builtinAction = (): SkillInput => ({
  source: 'builtin',
  name: 'p',
  files: new Map([
    ['BLOCK.md', PRIMITIVE],
    ['examples/tell.md', '---\nintensity: tell\n---\n\n### agent\n\n讲。\n'],
    ['examples/hint.md', '---\nintensity: hint\n---\n\n### agent\n\n提示。\n'],
  ]),
})

describe('the skill registry', () => {
  it('keys skills by source and name', () => {
    const { registry, issues } = checkSkills(inputsOf(baseBlocks()), VOCABULARY)
    expect(issues).toEqual([])
    expect(registry.list().map((skill) => skill.key)).toEqual([
      'user:p',
      'user:a',
      'user:f',
      'user:w',
    ])
    expect(registry.get('user:a')?.level).toBe('lesson')
    expect(registry.get('user:f')?.level).toBe('module')
    expect(registry.get('user:w')?.level).toBe('flow')
    expect(registry.resolve('user:a')?.key).toBe('user:a')
  })

  it('registers a technique that composes actions', () => {
    const blocks = baseBlocks()
    blocks.t = {
      'BLOCK.md': edit(
        edit(PRIMITIVE, 'id: p', 'id: t'),
        'level: primitive',
        'level: technique\nuses:\n  - use: user:p',
      ),
    }
    const { registry, issues } = checkSkills(inputsOf(blocks), VOCABULARY)
    expect(issues).toEqual([])
    expect(registry.get('user:t')?.level).toBe('technique')
  })

  it('resolves a reference without a prefix to the built-in skill only', () => {
    const { registry } = checkSkills([builtinAction(), ...inputsOf(baseBlocks())], VOCABULARY)
    expect(registry.resolve('p')?.key).toBe('builtin:p')
    expect(registry.resolve('a')).toBeUndefined()
  })

  it('never lets a skill replace another with the same name', () => {
    const user = inputsOf(baseBlocks()).find((input) => input.name === 'p')!
    const { registry, issues } = checkSkills([builtinAction(), user], VOCABULARY)
    expect(issues.map((issue) => issue.code)).toEqual(['shadows-builtin'])
    expect(registry.get('builtin:p')).toBeDefined()
    expect(registry.get('user:p')).toBeUndefined()
  })

  it('registers neither of two skills with one name', () => {
    const p = inputsOf(baseBlocks(), 'course').find((input) => input.name === 'p')!
    const { registry, issues } = checkSkills([p, { ...p }], VOCABULARY)
    expect(issues.map((issue) => issue.code)).toEqual(['duplicate-id', 'duplicate-id'])
    expect(issues[0]!.related).toEqual([{ file: 'course:p/BLOCK.md', line: 3 }])
    expect(registry.list()).toEqual([])
  })

  it('allows the same name in the course and user sources', () => {
    const course = inputsOf(baseBlocks(), 'course').filter((input) => input.name === 'p')
    const course2 = course.map((input) => ({
      ...input,
      files: new Map([
        ['BLOCK.md', (input.files.get('BLOCK.md') as string).replace('tools: [t1]', 'tools: []')],
      ]),
    }))
    const { registry, issues } = checkSkills([...course2, ...inputsOf(baseBlocks())], VOCABULARY)
    expect(issues).toEqual([])
    expect(registry.get('course:p')).toBeDefined()
    expect(registry.get('user:p')).toBeDefined()
  })

  it('leaves out a skill that uses a skill with issues, and says why', () => {
    const blocks = baseBlocks()
    blocks.p = { 'BLOCK.md': edit(PRIMITIVE, '## tell', '## Tell') }
    const { registry, issues } = checkSkills(inputsOf(blocks), VOCABULARY)
    expect(issues.map((issue) => [issue.code, issue.file])).toEqual([
      ['unknown-section', 'user:p/BLOCK.md'],
      ['intensity-section-missing', 'user:p/BLOCK.md'],
      ['unknown-skill', 'user:a/BLOCK.md'],
      ['unknown-skill', 'user:f/WORKFLOW.md'],
      ['unknown-skill', 'user:w/WORKFLOW.md'],
    ])
    expect(issues[2]!.message).toContain('存在但未通过校验')
    expect(registry.list()).toEqual([])
  })

  it('lets a user skill use course and built-in skills, but not the other way round', () => {
    const course: SkillInput = {
      source: 'course',
      name: 'cf',
      files: new Map([['WORKFLOW.md', FRAGMENT.replace('id: f', 'id: cf')]]),
    }
    const codes = checkSkills([course, ...inputsOf(baseBlocks())], VOCABULARY).issues.map(
      (issue) => [issue.code, issue.file],
    )
    expect(codes).toEqual([['source-not-visible', 'course:cf/WORKFLOW.md']])
  })

  it('refuses a flow using an action directly', () => {
    const blocks = baseBlocks()
    blocks.w = {
      'WORKFLOW.md': edit(
        blocks.w!['WORKFLOW.md'] as string,
        '  - use: user:f\n',
        '  - use: user:f\n  - use: user:p\n',
      ),
    }
    const issue = checkSkills(inputsOf(blocks), VOCABULARY).issues[0]
    expect(issue).toMatchObject({ code: 'level-not-lower', file: 'user:w/WORKFLOW.md', line: 10 })
  })
})
