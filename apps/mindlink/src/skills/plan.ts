import { refuse } from '@mindlink/platform'
import { valueProblem, type Skill } from '@mindlink/skills'
import type { Cost, Intensity, Orchestration, ParamAssignment, ScalarValue } from '@mindlink/skills'

/**
 * A flow resolved into a flat plan (skill format, sections 5.2 and 5.3), and a project's adjustments laid over it.
 * Pure: nothing here reads or writes anything.
 *
 * A plan holds lessons only. Their sub-steps are not expanded into it; `workflow_next` lists them with the lesson
 * they belong to.
 */

/** Where a step's intensity came from, highest priority first (skill format, 5.3). */
export type IntensitySource =
  | 'temporary'
  | 'adjustment'
  | 'step'
  | 'module'
  | 'project-default'
  | 'skill-default'

export interface PlanStep {
  /** The step ids from the flow down, joined with `.`, such as `learn.guide`. Unique in a plan. */
  readonly path: string
  /** The lesson's full id. */
  readonly skill: string
  readonly intensity: Intensity
  readonly intensitySource: IntensitySource
  /** Every parameter the lesson declares, with its value. */
  readonly params: Readonly<Record<string, ScalarValue>>
  readonly optional: boolean
  readonly cost: Cost
  readonly dimensions: readonly string[]
}

export interface Plan {
  /** The flow's full id. */
  readonly flow: string
  readonly orchestration: Orchestration
  readonly steps: readonly PlanStep[]
}

/** Finds a skill by full id: the registry when a run starts, the run's snapshot afterwards. */
export type SkillLookup = (key: string) => Skill | undefined

export interface PlanDefaults {
  /** The project's default guidance (MindLink#10). Used only where the lesson supports it. */
  readonly intensity?: Intensity
}

function requireSkill(lookup: SkillLookup, key: string): Skill {
  const skill = lookup(key)
  if (skill === undefined) refuse('skill_not_found', `没有技能 ${key}，或者它没有通过校验`)
  return skill
}

function paramValues(
  skill: Skill,
  ...layers: readonly (readonly ParamAssignment[])[]
): Record<string, ScalarValue> {
  const values: Record<string, ScalarValue> = {}
  for (const spec of skill.params) values[spec.name] = spec.default
  for (const layer of layers)
    for (const assignment of layer) values[assignment.name] = assignment.value
  return values
}

function planStep(
  path: string,
  lesson: Skill,
  written: { readonly intensity: Intensity; readonly source: IntensitySource } | undefined,
  defaults: PlanDefaults,
  params: Record<string, ScalarValue>,
  optional: boolean,
): PlanStep {
  const chosen =
    written ??
    (defaults.intensity !== undefined && lesson.intensities.includes(defaults.intensity)
      ? { intensity: defaults.intensity, source: 'project-default' as const }
      : { intensity: lesson.intensities[0]!, source: 'skill-default' as const })
  return {
    path,
    skill: lesson.key,
    intensity: chosen.intensity,
    intensitySource: chosen.source,
    params,
    optional,
    cost: lesson.cost ?? 'low',
    dimensions: lesson.dimensions.map((dimension) => dimension.value),
  }
}

/** Expands a flow and the modules it uses into a flat plan, each step with its intensity and parameters. */
export function resolvePlan(
  flowKey: string,
  lookup: SkillLookup,
  defaults: PlanDefaults = {},
): Plan {
  const flow = requireSkill(lookup, flowKey)
  if (flow.level !== 'flow') {
    refuse('not_a_flow', `${flowKey} 不是流程，是 ${flow.level}`)
  }
  const steps: PlanStep[] = []
  for (const step of flow.steps) {
    const used = requireSkill(lookup, step.use.key)
    if (used.level === 'lesson') {
      steps.push(
        planStep(
          step.id,
          used,
          step.intensity === undefined
            ? undefined
            : { intensity: step.intensity.value, source: 'step' },
          defaults,
          paramValues(used, step.params),
          step.optional,
        ),
      )
      continue
    }
    for (const inner of used.steps) {
      const lesson = requireSkill(lookup, inner.use.key)
      const override = step.overrides.find((candidate) => candidate.stepId === inner.id)
      const written =
        override?.intensity !== undefined
          ? { intensity: override.intensity.value, source: 'step' as const }
          : step.intensity !== undefined
            ? { intensity: step.intensity.value, source: 'step' as const }
            : inner.intensity !== undefined
              ? { intensity: inner.intensity.value, source: 'module' as const }
              : undefined
      steps.push(
        planStep(
          `${step.id}.${inner.id}`,
          lesson,
          written,
          defaults,
          paramValues(lesson, inner.params, override?.params ?? []),
          step.optional || inner.optional,
        ),
      )
    }
  }
  return {
    flow: flow.key,
    orchestration: flow.orchestration ?? 'fixed',
    steps,
  }
}

/**
 * A change a person made to one step in their project, located by step path (skill format, 6.3). It changes no
 * skill: it is laid over the plan each time the plan is read.
 */
export type Adjustment =
  | { readonly kind: 'skip'; readonly path: string }
  | {
      readonly kind: 'insert'
      /** The step to insert after; absent inserts at the start. */
      readonly after?: string
      /** The new step's path: a step id, unique in the plan. */
      readonly id: string
      readonly use: string
      readonly intensity?: Intensity
      readonly params?: Readonly<Record<string, ScalarValue>>
    }
  | {
      readonly kind: 'replace'
      readonly path: string
      readonly use: string
      readonly intensity?: Intensity
      readonly params?: Readonly<Record<string, ScalarValue>>
    }
  | {
      /** Sets the step's intensity or parameters, keeping its lesson. */
      readonly kind: 'set'
      readonly path: string
      readonly intensity?: Intensity
      readonly params?: Readonly<Record<string, ScalarValue>>
    }

/** Why a step will not be run. */
export type SkipReason = 'adjustment' | 'lean'

export interface EffectiveStep extends PlanStep {
  readonly skipped?: SkipReason
  /** Set on a step an adjustment inserted or replaced. */
  readonly adjusted?: 'insert' | 'replace' | 'set'
}

export interface EffectivePlan {
  readonly flow: string
  readonly orchestration: Orchestration
  readonly steps: readonly EffectiveStep[]
  /** Adjustments that no longer apply, such as one for a step the flow no longer has, in Chinese. */
  readonly ignored: readonly string[]
}

const STEP_ID = /^[a-z][a-z0-9-]{0,63}$/

/**
 * What is wrong with an adjustment against a plan, in Chinese, or `undefined` when it applies. Used both to refuse
 * a new adjustment and to set aside a stored one the plan has outgrown.
 */
export function adjustmentProblem(
  steps: readonly PlanStep[],
  adjustment: Adjustment,
  lookup: SkillLookup,
): string | undefined {
  const at = (path: string | undefined): string | undefined =>
    path === undefined || steps.some((step) => step.path === path)
      ? undefined
      : `计划里没有步骤 ${path}`
  const target = (use: string | undefined, path: string | undefined): Skill | string => {
    const key = use ?? steps.find((step) => step.path === path)?.skill
    const skill = key === undefined ? undefined : lookup(key)
    if (skill === undefined) return `没有技能 ${use}，或者它没有通过校验`
    if (skill.level !== 'lesson') return `${skill.key} 是${skill.level}；计划里的每一步都是学习环节`
    return skill
  }
  const settings = (
    skill: Skill,
    intensity: Intensity | undefined,
    params: Readonly<Record<string, ScalarValue>> | undefined,
  ): string | undefined => {
    if (intensity !== undefined && !skill.intensities.includes(intensity)) {
      return `${skill.key} 只支持 ${skill.intensities.join('、')}，不支持 ${intensity}`
    }
    for (const [name, value] of Object.entries(params ?? {})) {
      const spec = skill.params.find((param) => param.name === name)
      if (spec === undefined) return `${skill.key} 没有参数 "${name}"`
      const problem = valueProblem(spec, value)
      if (problem !== undefined) return `参数 ${name} ${problem}`
    }
    return undefined
  }
  switch (adjustment.kind) {
    case 'skip':
      return at(adjustment.path)
    case 'insert': {
      const problem = at(adjustment.after)
      if (problem !== undefined) return problem
      if (!STEP_ID.test(adjustment.id)) return `步骤 id "${adjustment.id}" 只能用小写字母、数字和 -`
      if (steps.some((step) => step.path === adjustment.id))
        return `计划里已经有步骤 ${adjustment.id}`
      const skill = target(adjustment.use, undefined)
      return typeof skill === 'string'
        ? skill
        : settings(skill, adjustment.intensity, adjustment.params)
    }
    case 'replace':
    case 'set': {
      const problem = at(adjustment.path)
      if (problem !== undefined) return problem
      const skill = target(
        adjustment.kind === 'replace' ? adjustment.use : undefined,
        adjustment.path,
      )
      return typeof skill === 'string'
        ? skill
        : settings(skill, adjustment.intensity, adjustment.params)
    }
  }
}

function adjustedStep(
  base: PlanStep,
  skill: Skill,
  intensity: Intensity | undefined,
  params: Readonly<Record<string, ScalarValue>> | undefined,
  kind: 'insert' | 'replace' | 'set',
): EffectiveStep {
  const values: Record<string, ScalarValue> = {}
  for (const spec of skill.params) {
    values[spec.name] = kind === 'set' ? (base.params[spec.name] ?? spec.default) : spec.default
  }
  Object.assign(values, params)
  const keep = skill.intensities.includes(base.intensity) ? base : undefined
  return {
    path: base.path,
    skill: skill.key,
    intensity: intensity ?? keep?.intensity ?? skill.intensities[0]!,
    intensitySource:
      intensity !== undefined ? 'adjustment' : (keep?.intensitySource ?? 'skill-default'),
    params: values,
    optional: base.optional,
    cost: skill.cost ?? 'low',
    dimensions: skill.dimensions.map((dimension) => dimension.value),
    adjusted: kind,
  }
}

/**
 * The plan as it will be run: the project's adjustments laid over it in order, then, in lean mode, every
 * high-cost step marked as skipped. An adjustment that no longer applies is left out and named in `ignored`.
 */
export function effectivePlan(
  plan: Plan,
  adjustments: readonly Adjustment[],
  lookup: SkillLookup,
  options: { readonly lean?: boolean; readonly defaults?: PlanDefaults } = {},
): EffectivePlan {
  let steps: EffectiveStep[] = [...plan.steps]
  const ignored: string[] = []
  for (const adjustment of adjustments) {
    const problem = adjustmentProblem(steps, adjustment, lookup)
    if (problem !== undefined) {
      ignored.push(`${describeAdjustment(adjustment)}：${problem}`)
      continue
    }
    switch (adjustment.kind) {
      case 'skip':
        steps = steps.map((step) =>
          step.path === adjustment.path ? { ...step, skipped: 'adjustment' } : step,
        )
        break
      case 'insert': {
        const skill = lookup(adjustment.use)!
        const base = planStep(adjustment.id, skill, undefined, options.defaults ?? {}, {}, false)
        const step = adjustedStep(base, skill, adjustment.intensity, adjustment.params, 'insert')
        const index =
          adjustment.after === undefined
            ? 0
            : steps.findIndex((candidate) => candidate.path === adjustment.after) + 1
        steps.splice(index, 0, step)
        break
      }
      case 'replace':
      case 'set':
        steps = steps.map((step) => {
          if (step.path !== adjustment.path) return step
          const skill = lookup(adjustment.kind === 'replace' ? adjustment.use : step.skill)!
          const base =
            adjustment.kind === 'replace'
              ? planStep(step.path, skill, undefined, options.defaults ?? {}, {}, step.optional)
              : step
          const next = adjustedStep(
            base,
            skill,
            adjustment.intensity,
            adjustment.params,
            adjustment.kind,
          )
          return step.skipped === undefined ? next : { ...next, skipped: step.skipped }
        })
        break
    }
  }
  if (options.lean === true) {
    steps = steps.map((step) =>
      step.skipped === undefined && step.cost === 'high' ? { ...step, skipped: 'lean' } : step,
    )
  }
  return {
    flow: plan.flow,
    orchestration: plan.orchestration,
    steps,
    ignored,
  }
}

export function describeAdjustment(adjustment: Adjustment): string {
  switch (adjustment.kind) {
    case 'skip':
      return `跳过 ${adjustment.path}`
    case 'insert':
      return `在 ${adjustment.after ?? '开头'}${adjustment.after === undefined ? '' : ' 之后'}插入 ${adjustment.id}（${adjustment.use}）`
    case 'replace':
      return `把 ${adjustment.path} 换成 ${adjustment.use}`
    case 'set':
      return `调整 ${adjustment.path}`
  }
}
