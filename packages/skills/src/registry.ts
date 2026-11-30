import { LEVEL_NAMES, parseSkill, parseRef, valueProblem } from './parse.js'
import {
  FORMAT_POLICY,
  type Skill,
  type SkillInput,
  type SkillIssue,
  type SkillIssueCode,
  type SkillLevel,
  type SkillVocabulary,
  type FormatPolicy,
  type Intensity,
  type ParamAssignment,
  type ParamSpec,
  type Position,
  type Step,
} from './types.js'

/**
 * The skill registry (skill format, sections 5, 6 and 8): every skill from the three sources, checked against each
 * other.
 *
 * Keys are full ids, `<source>:<id>`, so skills from different sources never replace one another. Two skills with the
 * same id in one source are an error, and so is a course or user skill that takes a built-in skill's id. A skill with
 * any issue, or one that uses such a skill, is left out of the registry; its issues say why.
 */

export interface SkillRegistry {
  /** A skill by full id, such as `builtin:guide`. */
  get(key: string): Skill | undefined
  /** A skill by reference as written in a step: `guide` is the built-in one, `user:x` the person's own. */
  resolve(written: string): Skill | undefined
  list(): readonly Skill[]
}

export interface CheckOptions {
  /** The format versions to read. Defaults to this build's; tests and the next format's migration pass their own. */
  readonly formats?: FormatPolicy
}

export interface CheckResult {
  readonly registry: SkillRegistry
  /** Every issue, in input order. */
  readonly issues: readonly SkillIssue[]
}

const RANK: Record<SkillLevel, number> = {
  action: 1,
  technique: 2,
  lesson: 3,
  module: 4,
  flow: 5,
}

/** What each level may use. Lower but not listed (a flow using an action) is refused too. */
const USES: Record<SkillLevel, readonly SkillLevel[]> = {
  action: [],
  technique: ['action'],
  lesson: ['action', 'technique'],
  module: ['lesson'],
  flow: ['lesson', 'module'],
}

interface Entry {
  readonly input: SkillInput
  readonly key: string
  readonly skill?: Skill
  readonly issues: SkillIssue[]
}

/** The line `name:` is written on in a skill's main file, for issues about the name itself. */
function nameLineOf(input: SkillInput): { readonly file: string; readonly line: number } {
  for (const file of ['SKILL.md', 'BLOCK.md', 'WORKFLOW.md']) {
    const content = input.files.get(file)
    if (content === undefined) continue
    const text = typeof content === 'string' ? content : new TextDecoder().decode(content)
    const index = text.split(/\r?\n/).findIndex((line) => /^(name|id)[ ]*:/.test(line))
    return { file: `${input.source}:${input.name}/${file}`, line: index === -1 ? 1 : index + 1 }
  }
  return { file: `${input.source}:${input.name}/`, line: 1 }
}

export function checkSkills(
  inputs: readonly SkillInput[],
  vocabulary: SkillVocabulary,
  options: CheckOptions = {},
): CheckResult {
  const context = {
    dimensions: new Set(vocabulary.dimensions),
    tools: new Set(vocabulary.tools),
    formats: options.formats ?? FORMAT_POLICY,
  }
  const entries: Entry[] = inputs.map((input) => {
    const parsed = parseSkill(input, context)
    return {
      input,
      key: `${input.source}:${input.name}`,
      ...(parsed.skill === undefined ? {} : { skill: parsed.skill }),
      issues: [...parsed.issues],
    }
  })

  const byKey = new Map<string, Entry[]>()
  for (const entry of entries) byKey.set(entry.key, [...(byKey.get(entry.key) ?? []), entry])

  for (const group of byKey.values()) {
    if (group.length < 2) continue
    for (const entry of group) {
      const at = nameLineOf(entry.input)
      entry.issues.push({
        code: 'duplicate-id',
        file: at.file,
        line: at.line,
        message: `${entry.key} 不止一个；同一来源里 name 不能重复，两个都不会注册`,
        related: group.filter((other) => other !== entry).map((other) => nameLineOf(other.input)),
      })
    }
  }
  const builtinIds = new Set(
    entries.filter((entry) => entry.input.source === 'builtin').map((entry) => entry.input.name),
  )
  for (const entry of entries) {
    if (entry.input.source !== 'builtin' && builtinIds.has(entry.input.name)) {
      const at = nameLineOf(entry.input)
      entry.issues.push({
        code: 'shadows-builtin',
        file: at.file,
        line: at.line,
        message: `"${entry.input.name}" 是内置技能的名字；课程和用户的技能请换一个名字（复制内置技能时也要改名）`,
        related: entries
          .filter(
            (other) => other.input.source === 'builtin' && other.input.name === entry.input.name,
          )
          .map((other) => nameLineOf(other.input)),
      })
    }
  }

  /** The one parsed skill under a key, if there is exactly one. */
  const target = (key: string): Skill | undefined => {
    const group = byKey.get(key)
    return group?.length === 1 ? group[0]!.skill : undefined
  }

  for (const entry of entries) {
    if (entry.skill !== undefined) crossCheck(entry, entry.skill, target, byKey)
  }
  cycles(entries, target)

  // A skill that uses a skill with issues has an issue too, until nothing changes.
  const failed = new Set(
    entries.filter((entry) => entry.issues.length > 0).map((entry) => entry.key),
  )
  for (const group of byKey.values()) if (group.length > 1) failed.add(group[0]!.key)
  for (let changed = true; changed; ) {
    changed = false
    for (const entry of entries) {
      if (entry.skill === undefined || failed.has(entry.key)) continue
      for (const step of entry.skill.steps) {
        const used = target(step.use.key)
        if (used !== undefined && failed.has(used.key)) {
          entry.issues.push(
            issueAt(
              entry.skill,
              'unknown-skill',
              step.use,
              `引用的技能 ${used.key} 存在但未通过校验；先修好它`,
            ),
          )
          failed.add(entry.key)
          changed = true
          break
        }
      }
    }
  }

  const registered = new Map<string, Skill>()
  for (const entry of entries) {
    if (entry.skill !== undefined && !failed.has(entry.key)) registered.set(entry.key, entry.skill)
  }
  const registry: SkillRegistry = Object.freeze({
    get: (key: string) => registered.get(key),
    resolve: (written: string) => {
      const ref = parseRef(written)
      return ref.ok ? registered.get(`${ref.source}:${ref.name}`) : undefined
    },
    list: () => [...registered.values()],
  })
  return { registry, issues: entries.flatMap((entry) => entry.issues) }
}

function issueAt(skill: Skill, code: SkillIssueCode, at: Position, message: string): SkillIssue {
  return { code, file: `${skill.key}/${skill.mainFile}`, line: at.line, column: at.column, message }
}

function crossCheck(
  entry: Entry,
  skill: Skill,
  target: (key: string) => Skill | undefined,
  byKey: ReadonlyMap<string, readonly Entry[]>,
): void {
  const add = (code: SkillIssueCode, at: Position, message: string): void => {
    entry.issues.push(issueAt(skill, code, at, message))
  }

  for (const step of skill.steps) {
    const ref = step.use
    if (
      (skill.source === 'builtin' && ref.source !== 'builtin') ||
      (skill.source === 'course' && ref.source === 'user')
    ) {
      add(
        'source-not-visible',
        ref,
        `${skill.source === 'builtin' ? '内置技能只能引用内置技能' : '课程技能不能引用用户技能，同学看不到它'}：${ref.written}`,
      )
      continue
    }
    const used = target(ref.key)
    if (used === undefined) {
      const exists = byKey.has(ref.key)
      add(
        'unknown-skill',
        ref,
        exists ? `引用的技能 ${ref.key} 存在但未通过校验；先修好它` : `没有技能 ${ref.key}`,
      )
      continue
    }
    if (RANK[used.level] >= RANK[skill.level] || !USES[skill.level].includes(used.level)) {
      const allowed = USES[skill.level].map((level) => LEVEL_NAMES[level]).join('、') || '任何技能'
      add(
        'level-not-lower',
        ref,
        `${LEVEL_NAMES[skill.level]}只能引用${allowed}；${ref.key} 是${LEVEL_NAMES[used.level]}`,
      )
      continue
    }
    if (skill.level === 'lesson' || skill.level === 'technique') {
      for (const intensity of skill.intensities) {
        if (!used.intensities.includes(intensity)) {
          add(
            'intensity-not-covered',
            ref,
            `${LEVEL_NAMES[skill.level]}支持 ${intensity}，但子步骤 ${ref.key} 不支持；子步骤跟随${LEVEL_NAMES[skill.level]}的强度`,
          )
        }
      }
      checkParams(add, step.params, used, skill)
    } else if (used.level === 'lesson') {
      if (step.intensity !== undefined && !used.intensities.includes(step.intensity.value)) {
        add(
          'intensity-not-supported',
          step.intensity,
          `${ref.key} 只支持 ${used.intensities.join('、')}，不支持 ${step.intensity.value}`,
        )
      }
      checkParams(add, step.params, used, undefined)
      for (const override of step.overrides) {
        add(
          'unknown-override-step',
          override,
          `overrides 只能用在引用模块的步骤上；${ref.key} 是学习环节`,
        )
      }
    } else {
      checkModuleStep(add, step, used, target)
    }
  }

  if (skill.examples.length > 0) {
    const allowed = new Set(skill.tools.map((tool) => tool.value))
    for (const step of skill.steps) {
      for (const tool of target(step.use.key)?.tools ?? []) allowed.add(tool.value)
    }
    for (const example of skill.examples) {
      for (const turn of example.turns) {
        if (turn.tool !== undefined && !allowed.has(turn.tool)) {
          entry.issues.push({
            code: 'example-tool',
            file: `${skill.key}/${example.path}`,
            line: turn.line,
            message: `示例调用了 ${turn.tool}，但技能和它的子步骤都没有在 tools 里声明它`,
          })
        }
      }
    }
  }
}

/** A flow step that uses a module: its intensity, parameters and overrides reach the module's steps. */
function checkModuleStep(
  add: (code: SkillIssueCode, at: Position, message: string) => void,
  step: Step,
  module: Skill,
  target: (key: string) => Skill | undefined,
): void {
  for (const assignment of step.params) {
    add(
      'unknown-param',
      assignment,
      `模块没有参数；给模块里的某一步传参请用 overrides.<步骤 id>.params`,
    )
  }
  for (const override of step.overrides) {
    const inner = module.steps.find((candidate) => candidate.id === override.stepId)
    if (inner === undefined) {
      add(
        'unknown-override-step',
        override,
        `模块 ${module.key} 里没有步骤 "${override.stepId}"；有 ${module.steps.map((candidate) => candidate.id).join('、')}`,
      )
      continue
    }
    const used = target(inner.use.key)
    if (used === undefined) continue
    if (override.intensity !== undefined)
      checkIntensity(add, override.intensity, override.intensity.value, used, inner)
    checkParams(add, override.params, used, undefined)
  }
  if (step.intensity !== undefined) {
    for (const inner of module.steps) {
      const overridden = step.overrides.some(
        (override) => override.stepId === inner.id && override.intensity !== undefined,
      )
      const used = target(inner.use.key)
      if (!overridden && used !== undefined)
        checkIntensity(add, step.intensity, step.intensity.value, used, inner)
    }
  }
}

function checkIntensity(
  add: (code: SkillIssueCode, at: Position, message: string) => void,
  at: Position,
  intensity: Intensity,
  used: Skill,
  inner: Step,
): void {
  if (!used.intensities.includes(intensity)) {
    add(
      'intensity-not-supported',
      at,
      `模块里的步骤 ${inner.id}（${used.key}）只支持 ${used.intensities.join('、')}，不支持 ${intensity}`,
    )
  }
}

/** Values given to `used`'s parameters. Only a lesson's or technique's own steps may forward its parameters. */
function checkParams(
  add: (code: SkillIssueCode, at: Position, message: string) => void,
  assignments: readonly ParamAssignment[],
  used: Skill,
  from: Skill | undefined,
): void {
  for (const assignment of assignments) {
    const spec = used.params.find((param) => param.name === assignment.name)
    if (spec === undefined) {
      add('unknown-param', assignment, `${used.key} 没有参数 "${assignment.name}"`)
      continue
    }
    if (assignment.forward === undefined) {
      const problem = valueProblem(spec, assignment.value)
      if (problem !== undefined)
        add('param-value', assignment, `参数 ${assignment.name} ${problem}`)
      continue
    }
    if (from === undefined) {
      add(
        'param-value',
        assignment,
        '只有学习环节和技巧的子步骤才能用 "{{参数}}" 传参；这里要写具体的值',
      )
      continue
    }
    const source = from.params.find((param) => param.name === assignment.forward)
    if (source === undefined) {
      add('param-value', assignment, `学习环节没有参数 "${assignment.forward}"`)
    } else if (!fits(source, spec)) {
      add(
        'param-value',
        assignment,
        `学习环节的参数 ${source.name} 和 ${used.key} 的参数 ${spec.name} 类型或范围对不上`,
      )
    }
  }
}

/** Whether every value `source` allows is one `into` accepts. */
function fits(source: ParamSpec, into: ParamSpec): boolean {
  if (source.type === 'boolean') return into.type === 'boolean'
  if (source.type === 'integer')
    return into.type === 'integer' && source.min >= into.min && source.max <= into.max
  return into.type === 'enum' && source.values.every((value) => into.values.includes(value))
}

/** Reports every cycle of references once, at the first skill of the cycle by key. */
function cycles(entries: readonly Entry[], target: (key: string) => Skill | undefined): void {
  const skills = new Map<string, Skill>()
  for (const entry of entries)
    if (entry.skill !== undefined && target(entry.key) !== undefined)
      skills.set(entry.key, entry.skill)
  const edges = (skill: Skill): Step[] => skill.steps.filter((step) => skills.has(step.use.key))

  // Tarjan's strongly connected components.
  let counter = 0
  const index = new Map<string, number>()
  const low = new Map<string, number>()
  const stack: string[] = []
  const onStack = new Set<string>()
  const components: string[][] = []
  const visit = (key: string): void => {
    index.set(key, counter)
    low.set(key, counter)
    counter++
    stack.push(key)
    onStack.add(key)
    for (const step of edges(skills.get(key)!)) {
      const next = step.use.key
      if (!index.has(next)) {
        visit(next)
        low.set(key, Math.min(low.get(key)!, low.get(next)!))
      } else if (onStack.has(next)) {
        low.set(key, Math.min(low.get(key)!, index.get(next)!))
      }
    }
    if (low.get(key) === index.get(key)) {
      const component: string[] = []
      let popped: string
      do {
        popped = stack.pop()!
        onStack.delete(popped)
        component.push(popped)
      } while (popped !== key)
      components.push(component)
    }
  }
  for (const key of skills.keys()) if (!index.has(key)) visit(key)

  for (const component of components) {
    const members = new Set(component)
    const start = [...component].sort()[0]!
    const first = skills.get(start)!
    const into = (skill: Skill): Step | undefined =>
      edges(skill).find((step) => members.has(step.use.key))
    const firstStep = into(first)
    if (firstStep === undefined || (component.length === 1 && firstStep.use.key !== start)) continue
    // Walk the cycle from `start` for the message.
    const chain = [start]
    for (let at = firstStep.use.key; at !== start && !chain.includes(at); ) {
      chain.push(at)
      at = into(skills.get(at)!)!.use.key
    }
    const owner = entries.find((entry) => entry.key === start)!
    owner.issues.push({
      ...issueAt(first, 'cycle', firstStep.use, `引用成环：${[...chain, start].join(' → ')}`),
      related: chain.slice(1).map((key) => {
        const skill = skills.get(key)!
        return { file: `${key}/${skill.mainFile}`, line: into(skill)!.use.line }
      }),
    })
  }
}
