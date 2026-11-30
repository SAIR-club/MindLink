/**
 * The skill format (MindLink#5 successor): what a parsed skill is, and every way one can be wrong.
 *
 * A skill is declarative content and nothing else (MindLink spec, D7). These types describe what the parser reads out
 * of a skill's files; nothing here runs anything a skill contains.
 */

/** Where a skill was loaded from. A reference without a prefix means a built-in skill. */
export type SkillSource = 'builtin' | 'course' | 'user'

export const SKILL_SOURCES: readonly SkillSource[] = ['builtin', 'course', 'user']

/** How large a learning design is, lowest first. A skill may only use skills of a strictly lower level. */
export type SkillLevel = 'action' | 'technique' | 'lesson' | 'module' | 'flow'

export const SKILL_LEVELS: readonly SkillLevel[] = [
  'action',
  'technique',
  'lesson',
  'module',
  'flow',
]

/** How much of the answer a skill gives: tell it, hint at it, or only ask. */
export type Intensity = 'tell' | 'hint' | 'ask'

export const INTENSITIES: readonly Intensity[] = ['tell', 'hint', 'ask']

export type Cost = 'low' | 'medium' | 'high'

export type Orchestration = 'fixed' | 'agent'

/** How a skill is played when an app runs it as an interactive segment. Apps that do not run it ignore this. */
export type PlayInteraction = 'tell' | 'dialog' | 'practice' | 'report'

export const PLAY_INTERACTIONS: readonly PlayInteraction[] = [
  'tell',
  'dialog',
  'practice',
  'report',
]

export type QuestionKind = 'choice' | 'cloze' | 'short'

/** How an interactive app plays one teaching skill. */
export interface SegmentPlay {
  readonly interaction: PlayInteraction
  /** This skill's share of the time for the unit it belongs to. */
  readonly weight: number
  /** Added to the app's system prompt. The app's own rules on evidence still come first. */
  readonly instruction?: string
  /** What a dialog opens with. */
  readonly opening?: string
  readonly maxRounds?: number
  readonly kinds?: readonly QuestionKind[]
}

/** How an interactive app lays out one flow over the units its plan has. */
export interface FlowPlay {
  readonly interaction: 'flow'
  /** Skills played once, at the start. */
  readonly opening: readonly string[]
  /** Skills played for each unit of the plan. */
  readonly perFocus: readonly string[]
  /** Skills played once, at the end. */
  readonly closing: readonly string[]
  /** How many minutes one unit takes, which decides how many fit in the time. */
  readonly minutesPerFocus: number
  /** Whether a unit the person already understands starts out skipped. */
  readonly skipsUnderstood: boolean
}

/** Optional presentation metadata an interactive app can use to play a skill. */
export type PlaySpec = SegmentPlay | FlowPlay

/** The format versions this build reads, and the one it writes. */
export interface FormatPolicy {
  readonly supported: readonly number[]
  readonly latest: number
}

export const FORMAT_POLICY: FormatPolicy = Object.freeze({ supported: [1, 2], latest: 2 })

/** A position in a skill's file, 1-based. */
export interface Position {
  readonly line: number
  readonly column: number
}

export interface Located<T> extends Position {
  readonly value: T
}

/** A reference to another skill, as written and as resolved to a full name such as `builtin:guide`. */
export interface SkillRef extends Position {
  readonly written: string
  readonly source: SkillSource
  readonly name: string
  /** `<source>:<name>`. */
  readonly key: string
}

/** The type of a parameter or a result field. */
export type ValueSpec =
  | { readonly type: 'enum'; readonly values: readonly string[] }
  | { readonly type: 'boolean' }
  | { readonly type: 'integer'; readonly min: number; readonly max: number }

export type ScalarValue = string | number | boolean

export type ParamSpec = ValueSpec & {
  readonly name: string
  readonly default: ScalarValue
  readonly label?: string
  readonly line: number
}

/** When a result field must be reported. */
export type Requirement =
  | { readonly kind: 'always' }
  | { readonly kind: 'optional' }
  | { readonly kind: 'when'; readonly field: string; readonly values: readonly string[] }

export type ResultFieldSpec = ValueSpec & {
  readonly name: string
  readonly requirement: Requirement
  readonly label?: string
  readonly line: number
}

/** A value given to a parameter: a literal, or (inside a lesson) the lesson's own parameter passed on. */
export interface ParamAssignment extends Position {
  readonly name: string
  readonly value: ScalarValue
  /** Set when the value is `"{{name}}"`: the lesson parameter it forwards. */
  readonly forward?: string
}

export interface StepOverride extends Position {
  readonly stepId: string
  readonly intensity?: Located<Intensity>
  readonly params: readonly ParamAssignment[]
}

/** One use of a lower-level skill. */
export interface Step {
  readonly id: string
  readonly line: number
  readonly use: SkillRef
  readonly intensity?: Located<Intensity>
  readonly params: readonly ParamAssignment[]
  readonly overrides: readonly StepOverride[]
  readonly optional: boolean
}

/** A `## ` section of a main file. `text` is everything under the heading, verbatim. */
export interface Section {
  readonly title: string
  readonly line: number
  readonly text: string
}

export interface Reference {
  readonly path: string
  readonly text: string
}

export interface ExampleTurn {
  readonly role: 'learner' | 'agent' | 'tool'
  readonly tool?: string
  readonly line: number
  readonly text: string
}

export interface Example {
  readonly path: string
  readonly intensity?: Intensity
  readonly params: readonly ParamAssignment[]
  readonly result: readonly (Position & { readonly name: string; readonly value: ScalarValue })[]
  readonly turns: readonly ExampleTurn[]
}

/** A skill as read from its files. */
export interface Skill {
  readonly source: SkillSource
  readonly name: string
  /** `<source>:<name>`. */
  readonly key: string
  /** The main file's name, `SKILL.md`. */
  readonly mainFile: string
  readonly format: number
  readonly level: SkillLevel
  readonly title: string
  readonly description: string
  readonly origin?: string
  readonly originDigest?: string
  readonly dimensions: readonly Located<string>[]
  /** In declared order; the first is the skill's default. */
  readonly intensities: readonly Intensity[]
  readonly tools: readonly Located<string>[]
  readonly steps: readonly Step[]
  readonly params: readonly ParamSpec[]
  readonly result: readonly ResultFieldSpec[]
  readonly cost?: Cost
  readonly orchestration?: Orchestration
  readonly play?: PlaySpec
  readonly sections: readonly Section[]
  readonly references: readonly Reference[]
  readonly examples: readonly Example[]
}

export interface SkillInput {
  readonly source: SkillSource
  /** The directory or record name. */
  readonly name: string
  readonly files: ReadonlyMap<string, string | Uint8Array>
}

export const SKILL_ISSUE_CODES = [
  // files and directories
  'missing-main-file',
  'both-main-files',
  'forbidden-file',
  'file-too-large',
  'encoding',
  'dir-name-mismatch',
  // frontmatter
  'frontmatter-missing',
  'frontmatter-syntax',
  'unknown-field',
  'field-not-allowed',
  'missing-field',
  'field-type',
  'field-format',
  'level-file-mismatch',
  // format version
  'format-too-new',
  'format-unsupported',
  'format-outdated',
  // dimensions, tools, references
  'unknown-dimension',
  'unknown-tool',
  'unknown-source',
  'unknown-skill',
  'source-not-visible',
  'level-not-lower',
  'cycle',
  // intensities
  'unknown-intensity',
  'intensity-not-supported',
  'intensity-not-covered',
  'intensity-section-missing',
  'intensity-section-extra',
  // body
  'unknown-section',
  'duplicate-section',
  'section-missing',
  'section-not-allowed',
  'section-empty',
  'content-before-section',
  'unknown-param-ref',
  'broken-link',
  'unlinked-reference',
  'nested-reference-link',
  // steps, parameters, results
  'duplicate-step-id',
  'unknown-override-step',
  'unknown-param',
  'param-value',
  'param-default',
  'result-field',
  'required-when',
  // examples
  'example-format',
  'example-intensity',
  'example-result',
  'example-tool',
  'example-missing',
  // registry
  'duplicate-id',
  'shadows-builtin',
] as const

export type SkillIssueCode = (typeof SKILL_ISSUE_CODES)[number]

/** The dimensions and tools a skill may name. Passed in, so the format knows neither. */
export interface SkillVocabulary {
  readonly dimensions: Iterable<string>
  readonly tools: Iterable<string>
}

/** One thing wrong with a skill. Returned as a value, never thrown. */
export interface SkillIssue {
  readonly code: SkillIssueCode
  /** `<source>:<name>/<path in the skill>`, for example `builtin:guide/SKILL.md`. */
  readonly file: string
  /** 1-based. Absent only for whole-file problems, such as a missing or forbidden file. */
  readonly line?: number
  readonly column?: number
  /** In Simplified Chinese: what is wrong and how to fix it. */
  readonly message: string
  /** Other places involved: the other skill with the same name, the rest of a cycle. */
  readonly related?: readonly { readonly file: string; readonly line: number }[]
}
