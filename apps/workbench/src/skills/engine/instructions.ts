import { refuse } from '@mindlink/platform'
import { scan } from '@mindlink/skills'
import type { Skill, Intensity, ScalarValue } from '@mindlink/skills'
import type { SkillLookup } from '../plan.js'

/**
 * What an agent is given to read (skill format, 4.4): the sections of one skill for one intensity, cut by heading.
 *
 * Only the current intensity's section is ever returned, never the other two; the engine needs to understand none
 * of the text to do that, because each intensity is its own section.
 */

/** The sections returned beside the intensity's own, in this order. */
const COMMON = '通用'
const RESULT = '结果'
const DONE_WHEN = '结束条件'

export interface SubStep {
  /** The step id inside the lesson, which `skill_read` takes. */
  readonly id: string
  readonly skill: string
  readonly title: string
  readonly description: string
  readonly optional: boolean
}

export interface ReferenceLink {
  readonly path: string
  /** The link's text where the returned sections link to it. */
  readonly text: string
}

export interface Instructions {
  readonly skill: string
  readonly title: string
  readonly intensity: Intensity
  readonly params: Readonly<Record<string, ScalarValue>>
  /** `## 通用`, the intensity's section, `## 结果` and `## 结束条件`, with the parameters filled in. */
  readonly text: string
  readonly subSteps: readonly SubStep[]
  readonly references: readonly ReferenceLink[]
}

/** Replaces each `{{name}}` with its value; `\{{` is a literal `{{` (skill format, 3.5). */
export function fillParams(text: string, params: Readonly<Record<string, ScalarValue>>): string {
  return text.replace(/(\\?)\{\{([^}]*)\}\}/g, (match, escape: string, name: string) => {
    if (escape === '\\') return match.slice(1)
    const value = params[name.trim()]
    return value === undefined ? match : String(value)
  })
}

const LINK = /\[([^\]]*)\]\(\s*<?(references\/[^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g

function referenceLinks(text: string): ReferenceLink[] {
  const links: ReferenceLink[] = []
  for (const line of scan(text.split('\n'), 1)) {
    if (line.code) continue
    const plain = line.text.replace(/(`+)[^`]*?\1/g, (span) => ' '.repeat(span.length))
    for (const match of plain.matchAll(LINK)) {
      const path = match[2]!
      if (!links.some((link) => link.path === path)) links.push({ path, text: match[1]! })
    }
  }
  return links
}

function sectionsFor(skill: Skill, titles: readonly string[]): string {
  return titles
    .map((title) => skill.sections.find((section) => section.title === title))
    .filter((section) => section !== undefined)
    .map((section) => `## ${section.title}\n\n${section.text}`)
    .join('\n\n')
}

function render(
  skill: Skill,
  intensity: Intensity,
  params: Readonly<Record<string, ScalarValue>>,
  titles: readonly string[],
  lookup: SkillLookup,
): Instructions {
  if (!skill.intensities.includes(intensity)) {
    refuse(
      'intensity_not_supported',
      `${skill.key} 只支持 ${skill.intensities.join('、')}，不支持 ${intensity}`,
    )
  }
  const text = fillParams(sectionsFor(skill, titles), params)
  return {
    skill: skill.key,
    title: skill.title,
    intensity,
    params,
    text,
    subSteps: skill.steps.map((step) => {
      const used = lookup(step.use.key)
      return {
        id: step.id,
        skill: step.use.key,
        title: used?.title ?? step.use.key,
        description: used?.description ?? '',
        optional: step.optional,
      }
    }),
    references: referenceLinks(text).filter((link) =>
      skill.references.some((reference) => reference.path === link.path),
    ),
  }
}

/** What `workflow_next` returns for a lesson at one intensity. */
export function lessonInstructions(
  lesson: Skill,
  intensity: Intensity,
  params: Readonly<Record<string, ScalarValue>>,
  lookup: SkillLookup,
): Instructions {
  return render(lesson, intensity, params, [COMMON, intensity, RESULT, DONE_WHEN], lookup)
}

/** One sub-step of a lesson, at the lesson's intensity, with the values the lesson passes it. */
export function subStepInstructions(
  lesson: Skill,
  stepId: string,
  intensity: Intensity,
  lessonParams: Readonly<Record<string, ScalarValue>>,
  lookup: SkillLookup,
): Instructions {
  const step = lesson.steps.find((candidate) => candidate.id === stepId)
  if (step === undefined) {
    refuse(
      'unknown_sub_step',
      `${lesson.key} 没有子步骤 "${stepId}"；有 ${lesson.steps.map((candidate) => candidate.id).join('、') || '（无）'}`,
    )
  }
  const action = lookup(step.use.key)
  if (action === undefined) refuse('skill_not_found', `没有技能 ${step.use.key}`)
  const params: Record<string, ScalarValue> = {}
  for (const spec of action.params) params[spec.name] = spec.default
  for (const assignment of step.params) {
    const forwarded =
      assignment.forward === undefined ? undefined : lessonParams[assignment.forward]
    params[assignment.name] = forwarded ?? assignment.value
  }
  return render(action, intensity, params, [COMMON, intensity, DONE_WHEN], lookup)
}

/** A reference's whole text, from the skill that holds it. */
export function referenceText(skill: Skill, path: string): string {
  const reference = skill.references.find((candidate) => candidate.path === path)
  if (reference === undefined) {
    refuse(
      'unknown_reference',
      `${skill.key} 没有附件 ${path}；有 ${skill.references.map((candidate) => candidate.path).join('、') || '（无）'}`,
    )
  }
  return reference.text
}
