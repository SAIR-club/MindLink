import { checkSkills } from '@mindlink/workbench/skills'
import { describe, expect, it } from 'vitest'
import { PRIMITIVE, VOCABULARY, WORKFLOW, baseBlocks, edit, inputsOf } from './helpers.js'

/** `play` is presentation metadata: apps that do not play a skill ignore it, and it validates like any field. */
describe('play metadata', () => {
  it('reads one segment for a teaching skill', () => {
    const blocks = baseBlocks()
    blocks.p = {
      'BLOCK.md': edit(
        PRIMITIVE,
        'intensities: [tell, hint]',
        `intensities: [tell, hint]
play:
  interaction: dialog
  weight: 2
  instruction: 先让学习者自己说。
  opening: “{focus}”是怎么回事？
  max_rounds: 3
  kinds: [short, choice]`,
      ),
    }
    const { registry, issues } = checkSkills(inputsOf(blocks), VOCABULARY)
    expect(issues).toEqual([])
    expect(registry.get('user:p')?.play).toEqual({
      interaction: 'dialog',
      weight: 2,
      instruction: '先让学习者自己说。',
      opening: '“{focus}”是怎么回事？',
      maxRounds: 3,
      kinds: ['short', 'choice'],
    })
  })

  it('reads the layout of a flow', () => {
    const blocks = baseBlocks()
    blocks.w = {
      'WORKFLOW.md': edit(
        WORKFLOW,
        'orchestration: fixed',
        `orchestration: fixed
play:
  interaction: flow
  opening: []
  per_focus: [a]
  closing: [a]
  minutes_per_focus: 15
  skips_understood: true`,
      ),
    }
    const { registry, issues } = checkSkills(inputsOf(blocks), VOCABULARY)
    expect(issues).toEqual([])
    expect(registry.get('user:w')?.play).toEqual({
      interaction: 'flow',
      opening: [],
      perFocus: ['a'],
      closing: ['a'],
      minutesPerFocus: 15,
      skipsUnderstood: true,
    })
  })

  it('refuses an unknown key and a flow without minutes', () => {
    const blocks = baseBlocks()
    blocks.w = {
      'WORKFLOW.md': edit(
        WORKFLOW,
        'orchestration: fixed',
        `orchestration: fixed
play:
  interaction: flow
  per_focus: [a]
  colour: red`,
      ),
    }
    const { issues } = checkSkills(inputsOf(blocks), VOCABULARY)
    expect(issues.map((issue) => issue.code)).toContain('unknown-field')
    expect(issues.map((issue) => issue.code)).toContain('missing-field')
  })
})
