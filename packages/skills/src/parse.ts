import {
  isExternal,
  linksOf,
  paramRefsOf,
  partsAt,
  scan,
  splitFrontmatter,
  textOf,
  type MarkdownLine,
} from './markdown.js'
import {
  SKILL_LEVELS,
  SKILL_SOURCES,
  INTENSITIES,
  PLAY_INTERACTIONS,
  type PlayInteraction,
  type PlaySpec,
  type QuestionKind,
  type Skill,
  type SkillInput,
  type SkillIssue,
  type SkillIssueCode,
  type SkillLevel,
  type SkillRef,
  type SkillSource,
  type Cost,
  type Example,
  type ExampleTurn,
  type FormatPolicy,
  type Intensity,
  type Located,
  type Orchestration,
  type ParamAssignment,
  type ParamSpec,
  type Position,
  type Requirement,
  type ResultFieldSpec,
  type ScalarValue,
  type Section,
  type Step,
  type StepOverride,
  type ValueSpec,
} from './types.js'
import { parseYaml, type YamlEntry, type YamlMap, type YamlNode, type YamlScalar } from './yaml.js'

/**
 * Reads one skill from its files and checks everything that needs no other skill (skill format, sections 2–4 and 8).
 *
 * Checks that need other skills, such as whether a reference exists or is of a lower level, are the registry's.
 * The skill comes back whenever its frontmatter could be read, so those checks can still run and one pass reports as
 * much as it can.
 */

export interface ParsedSkill {
  readonly skill?: Skill
  readonly issues: readonly SkillIssue[]
}

export interface ParseContext {
  readonly dimensions: ReadonlySet<string>
  readonly tools: ReadonlySet<string>
  readonly formats: FormatPolicy
}

const SKILL_FILE = 'SKILL.md'
/** Older libraries wrote teaching skills to `BLOCK.md` and composed skills to `WORKFLOW.md`; both still read. */
const LEGACY_TEACHING_FILE = 'BLOCK.md'
const LEGACY_COMPOSED_FILE = 'WORKFLOW.md'
const MAIN_FILES = [SKILL_FILE, LEGACY_TEACHING_FILE, LEGACY_COMPOSED_FILE] as const
const FILE_NAME = /^[a-z0-9][a-z0-9-]*\.md$/
const MAX_MAIN_LINES = 500
const MAX_FILE_BYTES = 64 * 1024
const MAX_SKILL_BYTES = 256 * 1024

const NAME = /^[a-z][a-z0-9-]{0,63}$/
const FIELD_NAME = /^[a-z][a-z0-9_]{0,31}$/
const ENUM_VALUE = /^[a-z][a-z0-9-]*$/
const TOOL_NAME = /^[a-z][a-z0-9_]*$/
const REF = /^(?:([a-z][a-z0-9]*):)?([a-z][a-z0-9-]{0,63})$/
const FORWARD = /^\{\{\s*([^}]*?)\s*\}\}$/
const QUESTION_KINDS = ['choice', 'cloze', 'short'] as const

const TEACHING_SECTIONS = ['通用', 'tell', 'hint', 'ask', '结果', '结束条件'] as const
const COMPOSED_SECTIONS = ['说明', '编排说明'] as const

/** Which top-level fields each level requires and allows. `name` and `description` also accept their old names. */
const FIELDS: Record<
  SkillLevel,
  { readonly required: readonly string[]; readonly optional: readonly string[] }
> = {
  action: {
    required: ['format', 'level', 'title', 'intensities'],
    optional: [
      'origin',
      'origin_digest',
      'dimensions',
      'tools',
      'params',
      'play',
      'name',
      'id',
      'description',
      'summary',
    ],
  },
  technique: {
    required: ['format', 'level', 'title', 'description', 'intensities', 'uses'],
    optional: [
      'origin',
      'origin_digest',
      'dimensions',
      'tools',
      'params',
      'play',
      'name',
      'id',
      'summary',
      'steps',
    ],
  },
  lesson: {
    required: [
      'format',
      'level',
      'title',
      'description',
      'dimensions',
      'intensities',
      'result',
      'cost',
    ],
    optional: [
      'origin',
      'origin_digest',
      'tools',
      'steps',
      'uses',
      'params',
      'play',
      'name',
      'id',
      'summary',
    ],
  },
  module: {
    required: ['format', 'level', 'title', 'description', 'uses'],
    optional: ['origin', 'origin_digest', 'play', 'name', 'id', 'summary', 'steps'],
  },
  flow: {
    required: ['format', 'level', 'title', 'description', 'uses', 'orchestration'],
    optional: ['origin', 'origin_digest', 'play', 'name', 'id', 'summary', 'steps'],
  },
}

const ALL_FIELDS = new Set(
  Object.values(FIELDS).flatMap((level) => [...level.required, ...level.optional]),
)
/** The levels a level is also written as, by the format before this one. */
const LEVEL_ALIASES: Readonly<Record<string, SkillLevel>> = {
  action: 'action',
  technique: 'technique',
  lesson: 'lesson',
  module: 'module',
  flow: 'flow',
  primitive: 'action',
  activity: 'lesson',
  fragment: 'module',
  workflow: 'flow',
}

/** Old levels and the file each one had to live in. */
const LEGACY_LEVEL_FILES: Readonly<Record<SkillLevel, string>> = {
  action: LEGACY_TEACHING_FILE,
  technique: LEGACY_TEACHING_FILE,
  lesson: LEGACY_TEACHING_FILE,
  module: LEGACY_COMPOSED_FILE,
  flow: LEGACY_COMPOSED_FILE,
}

const LEVEL_NAMES: Record<SkillLevel, string> = {
  action: '动作技能',
  technique: '技巧技能',
  lesson: '学习环节',
  module: '模块',
  flow: '流程',
}

/** Levels that are played as one interactive teaching unit, with intensity sections and examples. */
const isTeaching = (level: SkillLevel): boolean =>
  level === 'action' || level === 'technique' || level === 'lesson'

/** A reference as written in `use:`, resolved to its source; `undefined` with a reason when it cannot be. */
export function parseRef(
  written: string,
):
  | { readonly ok: true; readonly source: SkillSource; readonly name: string }
  | { readonly ok: false; readonly code: SkillIssueCode; readonly message: string } {
  const match = REF.exec(written)
  if (match === null) {
    return {
      ok: false,
      code: 'field-format',
      message: `"${written}" 不是合法的技能引用；写成 guide、course:名字 或 user:名字`,
    }
  }
  const prefix = match[1]
  if (prefix !== undefined && !(SKILL_SOURCES as readonly string[]).includes(prefix)) {
    return {
      ok: false,
      code: 'unknown-source',
      message: `不认识的来源 "${prefix}:"；只有 builtin:、course:、user:`,
    }
  }
  return { ok: true, source: (prefix ?? 'builtin') as SkillSource, name: match[2]! }
}

/** Checks a value against a parameter or result field's type. Returns what is wrong, or `undefined`. */
export function valueProblem(spec: ValueSpec, value: YamlScalar['value']): string | undefined {
  switch (spec.type) {
    case 'boolean':
      return typeof value === 'boolean' ? undefined : '应该是 true 或 false'
    case 'integer':
      if (typeof value !== 'number') return '应该是整数'
      return value < spec.min || value > spec.max
        ? `应该在 ${spec.min} 到 ${spec.max} 之间`
        : undefined
    case 'enum':
      return typeof value === 'string' && spec.values.includes(value)
        ? undefined
        : `应该是 ${spec.values.join(' / ')} 之一`
  }
}

/** A string, integer or boolean: what a parameter or result field can hold. A float or an empty value is neither. */
const isPlain = (value: YamlScalar['value']): value is ScalarValue =>
  value !== null && typeof value !== 'object'

const describe = (node: YamlNode): string =>
  node.kind === 'mapping'
    ? '映射'
    : node.kind === 'sequence'
      ? '列表'
      : node.value === null
        ? '空值'
        : typeof node.value === 'object'
          ? '浮点数'
          : typeof node.value === 'string'
            ? '字符串'
            : typeof node.value === 'number'
              ? '整数'
              : '布尔值'

class SkillReader {
  readonly issues: SkillIssue[] = []
  private readonly prefix: string

  constructor(
    private readonly input: SkillInput,
    readonly context: ParseContext,
  ) {
    this.prefix = `${input.source}:${input.name}/`
  }

  file(path: string): string {
    return this.prefix + path
  }

  add(
    code: SkillIssueCode,
    path: string,
    at: Partial<Position> | undefined,
    message: string,
  ): void {
    this.issues.push({
      code,
      file: this.file(path),
      ...(at?.line === undefined ? {} : { line: at.line }),
      ...(at?.column === undefined ? {} : { column: at.column }),
      message,
    })
  }

  read(): Skill | undefined {
    const texts = this.decode()
    const present = MAIN_FILES.filter((name) => texts.has(name))
    if (present.length > 1) {
      this.add(
        'both-main-files',
        present[1]!,
        undefined,
        `一个技能只能有 ${SKILL_FILE}、${LEGACY_TEACHING_FILE} 或 ${LEGACY_COMPOSED_FILE} 中的一个主文件`,
      )
      return undefined
    }
    if (present.length === 0) {
      if (!this.issues.some((issue) => issue.code === 'encoding')) {
        this.issues.push({
          code: 'missing-main-file',
          file: this.prefix,
          message: `目录里没有 ${SKILL_FILE}`,
        })
      }
      return undefined
    }
    const mainFile = present[0]!
    const references = [...texts].filter(([path]) => path.startsWith('references/'))
    const examples = [...texts].filter(([path]) => path.startsWith('examples/'))
    return this.main(mainFile, texts.get(mainFile)!, references, examples)
  }

  /** Decodes every file, and reports the ones that are not allowed or too large. */
  private decode(): Map<string, string> {
    const texts = new Map<string, string>()
    let total = 0
    for (const [path, content] of this.input.files) {
      const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content
      total += bytes.length
      const allowed =
        MAIN_FILES.includes(path as (typeof MAIN_FILES)[number]) ||
        (/^(references|examples)\/[^/]+$/.test(path) &&
          FILE_NAME.test(path.slice(path.indexOf('/') + 1)))
      if (!allowed) {
        this.add(
          'forbidden-file',
          path,
          undefined,
          '技能目录里只能有 SKILL.md、references/*.md 和 examples/*.md；不能有脚本、其他文件或子目录，文件名只用小写字母、数字和 -',
        )
        continue
      }
      let text: string
      try {
        text =
          typeof content === 'string'
            ? content
            : new TextDecoder('utf-8', { fatal: true }).decode(content)
      } catch {
        this.add('encoding', path, undefined, '文件不是 UTF-8 编码')
        continue
      }
      if (text.startsWith('﻿')) {
        this.add('encoding', path, undefined, '文件开头有 BOM；请保存为不带 BOM 的 UTF-8')
        continue
      }
      if (
        !MAIN_FILES.includes(path as (typeof MAIN_FILES)[number]) &&
        bytes.length > MAX_FILE_BYTES
      ) {
        this.add(
          'file-too-large',
          path,
          undefined,
          `附件和示例不能超过 ${MAX_FILE_BYTES / 1024} KB`,
        )
      }
      texts.set(path, text.replace(/\r\n?/g, '\n'))
    }
    if (total > MAX_SKILL_BYTES) {
      this.issues.push({
        code: 'file-too-large',
        file: this.prefix,
        message: `整个技能不能超过 ${MAX_SKILL_BYTES / 1024} KB`,
      })
    }
    return texts
  }

  private main(
    mainFile: string,
    text: string,
    references: readonly (readonly [string, string])[],
    examples: readonly (readonly [string, string])[],
  ): Skill | undefined {
    const allLines = text.split('\n')
    if (allLines.length > MAX_MAIN_LINES) {
      this.add(
        'file-too-large',
        mainFile,
        { line: MAX_MAIN_LINES + 1 },
        `主文件不能超过 ${MAX_MAIN_LINES} 行；把资料移到 references/`,
      )
    }
    const split = splitFrontmatter(text)
    if (split === undefined) {
      this.add(
        'frontmatter-missing',
        mainFile,
        { line: 1 },
        '文件必须以 --- 开头的 frontmatter 开始，并以 --- 结束',
      )
      return undefined
    }
    const parsed = parseYaml(split.frontmatter, split.frontmatterLine)
    if (!parsed.ok) {
      this.add('frontmatter-syntax', mainFile, parsed.error, parsed.error.message)
      return undefined
    }
    const fields = new FieldReader(this, mainFile, parsed.value)

    // The format decides how to read everything else, so it comes first.
    const format = fields.integer('format')
    const { formats } = this.context
    if (format !== undefined) {
      if (format.value > formats.latest) {
        this.add(
          'format-too-new',
          mainFile,
          format,
          `格式 ${format.value} 比本版本支持的 ${formats.latest} 新；请升级 MindLink`,
        )
        return undefined
      }
      if (!formats.supported.includes(format.value)) {
        this.add(
          'format-unsupported',
          mainFile,
          format,
          `不支持格式 ${format.value}；本版本支持 ${formats.supported.join('、')}`,
        )
        return undefined
      }
      if (this.input.source === 'builtin' && format.value < formats.latest) {
        this.add(
          'format-outdated',
          mainFile,
          format,
          `内置技能必须是最新格式 ${formats.latest}；请把文件升级到新格式`,
        )
      }
    }

    const levelValue = fields.string('level')
    const level = levelValue === undefined ? undefined : LEVEL_ALIASES[levelValue.value]
    if (levelValue !== undefined && level === undefined) {
      this.add(
        'field-format',
        mainFile,
        levelValue,
        `level 应该是 ${SKILL_LEVELS.join(' / ')} 之一，不是 "${levelValue.value}"`,
      )
    }
    const expectedFile = level === undefined ? undefined : LEGACY_LEVEL_FILES[level]
    const mismatch = level !== undefined && mainFile !== SKILL_FILE && mainFile !== expectedFile
    if (mismatch) {
      this.add(
        'level-file-mismatch',
        mainFile,
        levelValue,
        `${LEVEL_NAMES[level]}在旧格式里应该写在 ${expectedFile} 里；新格式统一写 ${SKILL_FILE}`,
      )
    }
    fields.checkKeys(level === undefined || mismatch ? undefined : level)

    const name = fields.string('name') ?? fields.string('id')
    if (name === undefined) {
      this.add('missing-field', mainFile, { line: 1, column: 1 }, '缺少必填字段 "name"')
    } else if (!NAME.test(name.value)) {
      this.add(
        'field-format',
        mainFile,
        name,
        'name 只能有小写字母、数字和 -，以字母开头，最多 64 个字符',
      )
    } else if (name.value !== this.input.name) {
      this.add(
        'dir-name-mismatch',
        mainFile,
        name,
        `name "${name.value}" 和所在目录（或记录）的名字 "${this.input.name}" 不同`,
      )
    }
    const title = fields.text('title', 40)
    const description = fields.text('description', 200) ?? fields.text('summary', 200)
    if (description === undefined) {
      this.add('missing-field', mainFile, { line: 1, column: 1 }, '缺少必填字段 "description"')
    }
    const origin = fields.string('origin')
    if (
      origin !== undefined &&
      !/^(builtin|course|user):[a-z][a-z0-9-]{0,63}$/.test(origin.value)
    ) {
      this.add('field-format', mainFile, origin, 'origin 要写完整 id，例如 builtin:guide')
    }
    const digest = fields.string('origin_digest')
    if (digest !== undefined) {
      if (!/^sha256:[0-9a-f]{64}$/.test(digest.value)) {
        this.add(
          'field-format',
          mainFile,
          digest,
          'origin_digest 写成 sha256: 加 64 位小写十六进制',
        )
      } else if (origin === undefined) {
        this.add('field-format', mainFile, digest, '有 origin_digest 时必须同时写 origin')
      }
    }

    if (level === undefined || mismatch) return undefined

    const teaching = isTeaching(level)
    const params = teaching ? fields.params() : []
    const skill: Skill = {
      source: this.input.source,
      name: this.input.name,
      key: `${this.input.source}:${this.input.name}`,
      mainFile,
      format: format?.value ?? formats.latest,
      level,
      title: title ?? '',
      description: description ?? '',
      ...(origin === undefined ? {} : { origin: origin.value }),
      ...(digest === undefined ? {} : { originDigest: digest.value }),
      dimensions: teaching ? fields.dimensions() : [],
      intensities: teaching ? fields.intensities() : [],
      tools: teaching ? fields.tools() : [],
      steps: fields.steps(level),
      params,
      result: level === 'lesson' ? fields.result() : [],
      ...(level === 'lesson'
        ? optional('cost', fields.oneOf<Cost>('cost', ['low', 'medium', 'high'])?.value)
        : {}),
      ...(level === 'flow'
        ? optional(
            'orchestration',
            fields.oneOf<Orchestration>('orchestration', ['fixed', 'agent'])?.value,
          )
        : {}),
      ...optional('play', fields.play()),
      sections: [],
      references: references.map(([path, text]) => ({ path, text })),
      examples: [],
    }
    const sections = this.body(skill, split.body, allLines.length)
    if (!teaching) {
      for (const [path] of examples) {
        this.add('forbidden-file', path, undefined, '模块和流程没有示例对话；请删除 examples/')
      }
    }
    const examplesRead = (teaching ? examples : []).map(([path, text]) =>
      this.example(skill, path, text),
    )
    this.references(mainFile, split.body, references)
    if (this.input.source === 'builtin' && teaching) {
      for (const intensity of skill.intensities) {
        if (!examplesRead.some((example) => example.intensity === intensity)) {
          this.add(
            'example-missing',
            mainFile,
            fields.positionOf('intensities'),
            `内置技能的每一档都要有示例对话；缺少 ${intensity} 的示例`,
          )
        }
      }
    }
    return { ...skill, sections, examples: examplesRead }
  }

  private body(skill: Skill, body: readonly MarkdownLine[], lastLine: number): Section[] {
    const mainFile = skill.mainFile
    const teaching = isTeaching(skill.level)
    const allowed: readonly string[] = teaching ? TEACHING_SECTIONS : COMPOSED_SECTIONS
    const { preamble, parts } = partsAt(body, 2)
    let sawTitle = false
    for (const line of preamble) {
      if (line.text.trim() === '') continue
      const isTitle = !line.code && /^ {0,3}# /.test(line.text)
      if (isTitle && !sawTitle) {
        sawTitle = true
        continue
      }
      this.add(
        'content-before-section',
        mainFile,
        { line: line.line },
        '第一个 ## 小节之前只能有一个 # 标题',
      )
      break
    }
    const sections: Section[] = []
    for (const part of parts) {
      const { title, line } = part.heading
      if (!allowed.includes(title)) {
        this.add(
          'unknown-section',
          mainFile,
          { line },
          `不认识的小节 "## ${title}"；只能是 ${allowed.map((name) => `## ${name}`).join('、')}`,
        )
        continue
      }
      if (sections.some((section) => section.title === title)) {
        this.add('duplicate-section', mainFile, { line }, `小节 "## ${title}" 出现了两次`)
        continue
      }
      const text = textOf(part.lines)
      if (text === '') this.add('section-empty', mainFile, { line }, `小节 "## ${title}" 没有内容`)
      sections.push({ title, line, text })
    }
    const has = (title: string): Section | undefined =>
      sections.find((section) => section.title === title)
    const end = { line: lastLine }

    if (teaching) {
      for (const intensity of INTENSITIES) {
        const section = has(intensity)
        if (skill.intensities.includes(intensity) && section === undefined) {
          this.add(
            'intensity-section-missing',
            mainFile,
            end,
            `支持 ${intensity}，但缺少 "## ${intensity}" 小节`,
          )
        } else if (!skill.intensities.includes(intensity) && section !== undefined) {
          this.add(
            'intensity-section-extra',
            mainFile,
            section,
            `intensities 里没有 ${intensity}，不能有 "## ${intensity}" 小节`,
          )
        }
      }
      if (has('结束条件') === undefined)
        this.add('section-missing', mainFile, end, '缺少 "## 结束条件" 小节')
      const result = has('结果')
      if (skill.level !== 'lesson' && result !== undefined) {
        this.add(
          'section-not-allowed',
          mainFile,
          result,
          `${LEVEL_NAMES[skill.level]}没有结果字段，不能有 "## 结果" 小节`,
        )
      } else if (skill.level === 'lesson' && skill.result.length > 0 && result === undefined) {
        this.add('section-missing', mainFile, end, '声明了结果字段，缺少 "## 结果" 小节')
      }
    } else {
      const orchestration = has('编排说明')
      if (
        skill.level === 'flow' &&
        skill.orchestration === 'agent' &&
        orchestration === undefined
      ) {
        this.add('section-missing', mainFile, end, 'agent 编排的流程缺少 "## 编排说明" 小节')
      } else if (
        orchestration !== undefined &&
        !(skill.level === 'flow' && skill.orchestration === 'agent')
      ) {
        this.add(
          'section-not-allowed',
          mainFile,
          orchestration,
          '只有 orchestration: agent 的流程才有 "## 编排说明"',
        )
      }
    }

    const names = new Set(skill.params.map((param) => param.name))
    for (const ref of paramRefsOf(body)) {
      if (!names.has(ref.name)) {
        this.add(
          'unknown-param-ref',
          mainFile,
          ref,
          `{{${ref.name}}} 没有在 params 里声明；要写字面的 {{ 请写 \\{{`,
        )
      }
    }
    return sections
  }

  private references(
    mainFile: string,
    body: readonly MarkdownLine[],
    references: readonly (readonly [string, string])[],
  ): void {
    const present = new Set(references.map(([path]) => path))
    const linked = new Set<string>()
    for (const link of linksOf(body)) {
      if (isExternal(link.target)) continue
      const target = link.target.replace(/#.*$/, '')
      if (/^references\/[^/]+\.md$/.test(target) && present.has(target)) {
        linked.add(target)
      } else {
        this.add(
          'broken-link',
          mainFile,
          link,
          `链接 "${link.target}" 指向的附件不存在；附件写成 references/名字.md`,
        )
      }
    }
    for (const [path, text] of references) {
      if (!linked.has(path))
        this.add(
          'unlinked-reference',
          path,
          undefined,
          `附件没有被 ${mainFile} 链接；请在正文里链接它，或删除它`,
        )
      for (const link of linksOf(scan(text.split('\n'), 1))) {
        if (!isExternal(link.target)) {
          this.add(
            'nested-reference-link',
            path,
            link,
            '附件之间不能互相链接；请从主文件直接链接每个附件',
          )
        }
      }
    }
  }

  private example(skill: Skill, path: string, text: string): Example {
    const split = splitFrontmatter(text)
    const empty: Example = { path, params: [], result: [], turns: [] }
    if (split === undefined) {
      this.add(
        'example-format',
        path,
        { line: 1 },
        '示例必须以 frontmatter 开始（写 intensity 和 result）',
      )
      return empty
    }
    const parsed = parseYaml(split.frontmatter, split.frontmatterLine)
    if (!parsed.ok) {
      this.add('frontmatter-syntax', path, parsed.error, parsed.error.message)
      return empty
    }
    const fields = new FieldReader(this, path, parsed.value)
    fields.checkExampleKeys(skill.level === 'lesson')
    const written = fields.oneOf<Intensity>('intensity', INTENSITIES, 'unknown-intensity')
    if (written !== undefined && !skill.intensities.includes(written.value)) {
      this.add(
        'example-intensity',
        path,
        written,
        `技能不支持 ${written.value}；只支持 ${skill.intensities.join('、')}`,
      )
    }
    const params = fields.assignments(fields.entry('params'))
    for (const assignment of params) {
      const spec = skill.params.find((param) => param.name === assignment.name)
      if (spec === undefined) {
        this.add('unknown-param', path, assignment, `技能没有参数 "${assignment.name}"`)
        continue
      }
      const problem =
        assignment.forward === undefined
          ? valueProblem(spec, assignment.value)
          : '示例里要写具体的值'
      if (problem !== undefined)
        this.add('param-value', path, assignment, `参数 ${assignment.name} ${problem}`)
    }
    const result = this.exampleResult(skill, path, fields)
    const turns = this.turns(path, split.body)
    return {
      path,
      ...(written === undefined ? {} : { intensity: written.value }),
      params,
      result,
      turns,
    }
  }

  private exampleResult(skill: Skill, path: string, fields: FieldReader): Example['result'] {
    const entry = fields.entry('result')
    if (entry === undefined || skill.level !== 'lesson') return []
    if (entry.value.kind !== 'mapping') {
      this.add('field-type', path, entry.value, `result 应该是映射，而不是${describe(entry.value)}`)
      return []
    }
    const values: (Position & { name: string; value: ScalarValue })[] = []
    for (const field of entry.value.entries) {
      const spec = skill.result.find((candidate) => candidate.name === field.key)
      if (spec === undefined) {
        this.add('example-result', path, field, `技能没有结果字段 "${field.key}"`)
        continue
      }
      if (field.value.kind !== 'scalar') {
        this.add('example-result', path, field.value, `结果字段 ${field.key} 应该是单个值`)
        continue
      }
      const problem = valueProblem(spec, field.value.value)
      if (problem !== undefined)
        this.add('example-result', path, field.value, `结果字段 ${field.key} ${problem}`)
      if (!isPlain(field.value.value)) continue
      values.push({
        name: field.key,
        value: field.value.value,
        line: field.line,
        column: field.column,
      })
    }
    const given = new Map(values.map((value) => [value.name, value]))
    for (const spec of skill.result) {
      const required =
        spec.requirement.kind === 'always' ||
        (spec.requirement.kind === 'when' &&
          spec.requirement.values.includes(String(given.get(spec.requirement.field)?.value)))
      const forbidden =
        spec.requirement.kind === 'when' &&
        !spec.requirement.values.includes(String(given.get(spec.requirement.field)?.value))
      if (required && !given.has(spec.name)) {
        this.add('example-result', path, entry, `缺少结果字段 ${spec.name}`)
      } else if (forbidden && given.has(spec.name)) {
        const requirement = spec.requirement
        this.add(
          'example-result',
          path,
          given.get(spec.name),
          `${requirement.field} 不是 ${requirement.values.join(' / ')} 时不能报 ${spec.name}`,
        )
      }
    }
    return values
  }

  private turns(path: string, body: readonly MarkdownLine[]): ExampleTurn[] {
    const { preamble, parts } = partsAt(body, 3)
    const stray = preamble.find((line) => line.text.trim() !== '')
    if (stray !== undefined) {
      this.add('example-format', path, { line: stray.line }, '第一个 ### 标题之前不能有内容')
    }
    const turns: ExampleTurn[] = []
    for (const part of parts) {
      const { title, line } = part.heading
      const tool = /^tool[ \t]+([^ \t]+)$/.exec(title)
      for (const inner of part.lines) {
        if (inner.code) continue
        const heading = /^ {0,3}(#{1,6})[ \t]/.exec(inner.text)
        if (heading !== null && heading[1]!.length < 3) {
          this.add(
            'example-format',
            path,
            { line: inner.line },
            '示例里只能用 ### learner、### agent、### tool 名字 这三种标题',
          )
        }
      }
      const text = textOf(part.lines)
      if (title === 'learner' || title === 'agent') {
        turns.push({ role: title, line, text })
      } else if (tool !== null) {
        if (!part.lines.some((inner) => inner.code)) {
          this.add('example-format', path, { line }, '### tool 下面要用一个代码块写工具返回的内容')
        }
        turns.push({ role: 'tool', tool: tool[1]!, line, text })
      } else {
        this.add(
          'example-format',
          path,
          { line },
          `不认识的标题 "### ${title}"；只能是 learner、agent 或 tool 名字`,
        )
      }
    }
    if (parts.length === 0 && stray === undefined) {
      this.add('example-format', path, { line: body[0]?.line ?? 1 }, '示例里没有对话')
    }
    return turns
  }
}

function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V }
}

/** Reads typed fields out of one frontmatter mapping, reporting what is missing or of the wrong type. */
class FieldReader {
  private readonly entries: Map<string, YamlEntry>

  constructor(
    private readonly reader: SkillReader,
    private readonly path: string,
    private readonly map: YamlMap,
  ) {
    this.entries = new Map(map.entries.map((entry) => [entry.key, entry]))
  }

  entry(key: string): YamlEntry | undefined {
    return this.entries.get(key)
  }

  positionOf(key: string): Position {
    const entry = this.entries.get(key)
    return entry === undefined ? { line: 1, column: 1 } : entry
  }

  private add(code: SkillIssueCode, at: Partial<Position> | undefined, message: string): void {
    this.reader.add(code, this.path, at, message)
  }

  /** Reports unknown and misplaced fields, and missing required ones. Without a level, only the common fields. */
  checkKeys(level: SkillLevel | undefined): void {
    const spec = level === undefined ? undefined : FIELDS[level]
    const allowed =
      spec === undefined ? new Set(ALL_FIELDS) : new Set([...spec.required, ...spec.optional])
    for (const entry of this.map.entries) {
      if (!ALL_FIELDS.has(entry.key)) {
        this.add('unknown-field', entry, `不认识的字段 "${entry.key}"`)
      } else if (!allowed.has(entry.key)) {
        this.add('field-not-allowed', entry, `${LEVEL_NAMES[level!]}不能有字段 "${entry.key}"`)
      }
    }
    const required = spec?.required ?? ['format', 'level', 'title']
    for (const key of required) {
      const present =
        this.entries.has(key) ||
        (key === 'uses' && this.entries.has('steps')) ||
        (key === 'description' && this.entries.has('summary')) ||
        (key === 'name' && this.entries.has('id'))
      if (!present) this.add('missing-field', { line: 1, column: 1 }, `缺少必填字段 "${key}"`)
    }
  }

  checkExampleKeys(isLesson: boolean): void {
    for (const entry of this.map.entries) {
      if (!['intensity', 'params', 'result'].includes(entry.key)) {
        this.add('unknown-field', entry, `示例里不认识的字段 "${entry.key}"`)
      } else if (entry.key === 'result' && !isLesson) {
        this.add('field-not-allowed', entry, '只有学习环节有结果字段，示例里不能写 result')
      }
    }
    if (!this.entries.has('intensity')) {
      this.add('missing-field', { line: 1, column: 1 }, '示例必须写 intensity')
    }
    if (isLesson && !this.entries.has('result')) {
      this.add('missing-field', { line: 1, column: 1 }, '学习环节的示例必须写 result')
    }
  }

  private scalar(key: string): YamlScalar | undefined {
    const entry = this.entries.get(key)
    if (entry === undefined) return undefined
    if (entry.value.kind !== 'scalar') {
      this.add('field-type', entry.value, `${key} 应该是单个值，而不是${describe(entry.value)}`)
      return undefined
    }
    return entry.value
  }

  integer(key: string): Located<number> | undefined {
    const node = this.scalar(key)
    if (node === undefined) return undefined
    if (typeof node.value !== 'number') {
      this.add('field-type', node, `${key} 应该是整数，而不是${describe(node)}`)
      return undefined
    }
    return { value: node.value, line: node.line, column: node.column }
  }

  string(key: string): Located<string> | undefined {
    const node = this.scalar(key)
    if (node === undefined) return undefined
    if (typeof node.value !== 'string') {
      this.add(
        'field-type',
        node,
        `${key} 应该是字符串，而不是${describe(node)}；数字或 true / false 作为文字时请加引号`,
      )
      return undefined
    }
    return { value: node.value, line: node.line, column: node.column }
  }

  text(key: string, max: number): string | undefined {
    const value = this.string(key)
    if (value === undefined) return undefined
    // A skill scalar (`summary: >`) ends with a newline that belongs to its layout, not to the text.
    const text = value.value.replace(/\n+$/, '')
    const length = [...text].length
    if (length === 0 || length > max || text.includes('\n')) {
      this.add(
        'field-format',
        value,
        `${key} 应该是 1 到 ${max} 个字符的一行文字，现在是 ${length} 个`,
      )
    }
    return text
  }

  oneOf<T extends string>(
    key: string,
    values: readonly T[],
    code: SkillIssueCode = 'field-format',
  ): Located<T> | undefined {
    const value = this.string(key)
    if (value === undefined) return undefined
    if (!(values as readonly string[]).includes(value.value)) {
      this.add(code, value, `${key} 应该是 ${values.join(' / ')} 之一，不是 "${value.value}"`)
      return undefined
    }
    return value as Located<T>
  }

  /** A list of strings, with duplicates reported. */
  private list(key: string): Located<string>[] {
    const entry = this.entries.get(key)
    if (entry === undefined) return []
    if (entry.value.kind !== 'sequence') {
      this.add('field-type', entry.value, `${key} 应该是列表，而不是${describe(entry.value)}`)
      return []
    }
    const out: Located<string>[] = []
    for (const item of entry.value.items) {
      if (item.kind !== 'scalar' || typeof item.value !== 'string') {
        this.add('field-type', item, `${key} 里的每一项都应该是字符串`)
        continue
      }
      if (out.some((seen) => seen.value === item.value)) {
        this.add('field-format', item, `${key} 里 "${item.value}" 重复了`)
        continue
      }
      out.push({ value: item.value, line: item.line, column: item.column })
    }
    return out
  }

  dimensions(): Located<string>[] {
    const dimensions = this.list('dimensions')
    for (const dimension of dimensions) {
      if (!this.reader.context.dimensions.has(dimension.value)) {
        this.add('unknown-dimension', dimension, `词汇表里没有维度 "${dimension.value}"`)
      }
    }
    return dimensions
  }

  intensities(): Intensity[] {
    const entry = this.entries.get('intensities')
    const list = this.list('intensities')
    if (entry !== undefined && entry.value.kind === 'sequence' && entry.value.items.length === 0) {
      this.add('field-format', entry.value, 'intensities 不能是空列表')
    }
    const out: Intensity[] = []
    for (const item of list) {
      if ((INTENSITIES as readonly string[]).includes(item.value)) out.push(item.value as Intensity)
      else this.add('unknown-intensity', item, `强度只有 tell / hint / ask，不是 "${item.value}"`)
    }
    return out
  }

  tools(): Located<string>[] {
    const tools = this.list('tools')
    for (const tool of tools) {
      if (!TOOL_NAME.test(tool.value)) {
        this.add('field-format', tool, `工具名 "${tool.value}" 只能有小写字母、数字和 _`)
      } else if (!this.reader.context.tools.has(tool.value)) {
        this.add('unknown-tool', tool, `没有注册工具 "${tool.value}"`)
      }
    }
    return tools
  }

  private mapOf(key: string): YamlMap | undefined {
    const entry = this.entries.get(key)
    if (entry === undefined) return undefined
    if (entry.value.kind !== 'mapping') {
      this.add('field-type', entry.value, `${key} 应该是映射，而不是${describe(entry.value)}`)
      return undefined
    }
    return entry.value
  }

  params(): ParamSpec[] {
    const map = this.mapOf('params')
    if (map === undefined) return []
    const out: ParamSpec[] = []
    for (const entry of map.entries) {
      if (!FIELD_NAME.test(entry.key)) {
        this.add(
          'field-format',
          entry,
          `参数名 "${entry.key}" 只能有小写字母、数字和 _，以字母开头，最多 32 个字符`,
        )
        continue
      }
      const spec = this.valueSpec(entry, 'param')
      if (spec === undefined) continue
      const fields = spec.fields
      const defaultEntry = fields.get('default')
      if (defaultEntry === undefined) {
        this.add('missing-field', entry, `参数 ${entry.key} 缺少 default`)
        continue
      }
      if (defaultEntry.value.kind !== 'scalar') {
        this.add('param-default', defaultEntry.value, `参数 ${entry.key} 的 default 应该是单个值`)
        continue
      }
      const problem = valueProblem(spec.spec, defaultEntry.value.value)
      if (problem !== undefined) {
        this.add('param-default', defaultEntry.value, `参数 ${entry.key} 的 default ${problem}`)
        continue
      }
      if (!isPlain(defaultEntry.value.value)) continue
      out.push({
        ...spec.spec,
        name: entry.key,
        default: defaultEntry.value.value,
        ...optional('label', spec.label),
        line: entry.line,
      })
    }
    return out
  }

  result(): ResultFieldSpec[] {
    const map = this.mapOf('result')
    if (map === undefined) return []
    const out: ResultFieldSpec[] = []
    const pending: {
      entry: YamlEntry
      field: string
      values: Located<string>[]
      spec: ResultFieldSpec
    }[] = []
    for (const entry of map.entries) {
      if (!FIELD_NAME.test(entry.key)) {
        this.add(
          'result-field',
          entry,
          `结果字段名 "${entry.key}" 只能有小写字母、数字和 _，以字母开头，最多 32 个字符`,
        )
        continue
      }
      const read = this.valueSpec(entry, 'result')
      if (read === undefined) continue
      const required = read.fields.get('required')
      const when = read.fields.get('required_when')
      let requirement: Requirement = { kind: 'optional' }
      let whenParts: { field: string; values: Located<string>[] } | undefined
      if (required !== undefined && when !== undefined) {
        this.add('required-when', when, 'required 和 required_when 只能写一个')
      } else if (required !== undefined) {
        if (required.value.kind !== 'scalar' || typeof required.value.value !== 'boolean') {
          this.add('field-type', required.value, 'required 应该是 true 或 false')
        } else if (required.value.value) {
          requirement = { kind: 'always' }
        }
      } else if (when !== undefined) {
        whenParts = this.requiredWhen(when)
        if (whenParts !== undefined) {
          requirement = {
            kind: 'when',
            field: whenParts.field,
            values: whenParts.values.map((value) => value.value),
          }
        }
      }
      const spec: ResultFieldSpec = {
        ...read.spec,
        name: entry.key,
        requirement,
        ...optional('label', read.label),
        line: entry.line,
      }
      out.push(spec)
      if (whenParts !== undefined && when !== undefined)
        pending.push({ entry: when, ...whenParts, spec })
    }
    for (const { entry, field, values } of pending) {
      const target = out.find((candidate) => candidate.name === field)
      if (target === undefined) {
        this.add('required-when', entry, `required_when 引用的结果字段 "${field}" 不存在`)
      } else if (target.type !== 'enum') {
        this.add('required-when', entry, `required_when 引用的结果字段 "${field}" 必须是 enum`)
      } else {
        for (const value of values) {
          if (!target.values.includes(value.value)) {
            this.add('required-when', value, `"${value.value}" 不是 ${field} 的取值`)
          }
        }
      }
    }
    return out
  }

  private requiredWhen(entry: YamlEntry): { field: string; values: Located<string>[] } | undefined {
    const node = entry.value
    if (node.kind !== 'mapping' || node.entries.length !== 1) {
      this.add('required-when', node, 'required_when 写成 { 字段名: [取值, …] }，只能有一个字段')
      return undefined
    }
    const only = node.entries[0]!
    if (only.value.kind !== 'sequence' || only.value.items.length === 0) {
      this.add('required-when', only.value, 'required_when 的取值应该是非空列表')
      return undefined
    }
    const values: Located<string>[] = []
    for (const item of only.value.items) {
      if (item.kind !== 'scalar' || typeof item.value !== 'string') {
        this.add('required-when', item, 'required_when 的取值应该是字符串')
        continue
      }
      values.push({ value: item.value, line: item.line, column: item.column })
    }
    return { field: only.key, values }
  }

  /** Reads the type part of a parameter or a result field. Semantic problems are `result-field` for results. */
  private valueSpec(
    entry: YamlEntry,
    kind: 'param' | 'result',
  ): { spec: ValueSpec; fields: Map<string, YamlEntry>; label?: string } | undefined {
    const node = entry.value
    const what = kind === 'param' ? `参数 ${entry.key}` : `结果字段 ${entry.key}`
    const semantic: SkillIssueCode = kind === 'param' ? 'field-format' : 'result-field'
    if (node.kind !== 'mapping') {
      this.add('field-type', node, `${what} 应该写成 { type: …, … } 的映射`)
      return undefined
    }
    const fields = new Map(node.entries.map((field) => [field.key, field]))
    const keys =
      kind === 'param'
        ? ['type', 'values', 'min', 'max', 'default', 'label']
        : ['type', 'values', 'min', 'max', 'required', 'required_when', 'label']
    for (const field of node.entries) {
      if (!keys.includes(field.key))
        this.add('unknown-field', field, `${what} 里不认识的键 "${field.key}"`)
    }
    const type = fields.get('type')
    if (type === undefined) {
      this.add('missing-field', entry, `${what} 缺少 type`)
      return undefined
    }
    if (
      type.value.kind !== 'scalar' ||
      typeof type.value.value !== 'string' ||
      !['enum', 'boolean', 'integer'].includes(type.value.value)
    ) {
      this.add('field-format', type.value, `${what} 的 type 只能是 enum、boolean 或 integer`)
      return undefined
    }
    const typeName = type.value.value as ValueSpec['type']
    for (const key of ['values', 'min', 'max'] as const) {
      const field = fields.get(key)
      const applies = key === 'values' ? typeName === 'enum' : typeName === 'integer'
      if (field !== undefined && !applies)
        this.add('field-not-allowed', field, `type 是 ${typeName} 时不能写 ${key}`)
    }
    let label: string | undefined
    const labelEntry = fields.get('label')
    if (labelEntry !== undefined) {
      if (labelEntry.value.kind !== 'scalar' || typeof labelEntry.value.value !== 'string') {
        this.add('field-type', labelEntry.value, 'label 应该是字符串')
      } else if (
        [...labelEntry.value.value].length < 1 ||
        [...labelEntry.value.value].length > 20
      ) {
        this.add('field-format', labelEntry.value, 'label 应该是 1 到 20 个字符')
      } else {
        label = labelEntry.value.value
      }
    }
    const withLabel = <S extends ValueSpec>(spec: S) => ({
      spec,
      fields,
      ...optional('label', label),
    })
    if (typeName === 'boolean') return withLabel({ type: 'boolean' })
    if (typeName === 'enum') {
      const values = fields.get('values')
      if (values === undefined) {
        this.add(
          kind === 'param' ? 'missing-field' : 'result-field',
          entry,
          `${what} 是 enum，缺少 values`,
        )
        return undefined
      }
      if (values.value.kind !== 'sequence' || values.value.items.length === 0) {
        this.add(semantic, values.value, `${what} 的 values 应该是非空列表`)
        return undefined
      }
      const list: string[] = []
      for (const item of values.value.items) {
        if (
          item.kind !== 'scalar' ||
          typeof item.value !== 'string' ||
          !ENUM_VALUE.test(item.value)
        ) {
          this.add(semantic, item, `${what} 的取值只能有小写字母、数字和 -，以字母开头`)
          return undefined
        }
        if (list.includes(item.value)) {
          this.add(semantic, item, `${what} 的取值 "${item.value}" 重复了`)
          return undefined
        }
        list.push(item.value)
      }
      return withLabel({ type: 'enum', values: list })
    }
    const bound = (key: 'min' | 'max'): number | undefined => {
      const field = fields.get(key)
      if (field === undefined) {
        this.add(
          kind === 'param' ? 'missing-field' : 'result-field',
          entry,
          `${what} 是 integer，缺少 ${key}`,
        )
        return undefined
      }
      if (field.value.kind !== 'scalar' || typeof field.value.value !== 'number') {
        this.add('field-type', field.value, `${what} 的 ${key} 应该是整数`)
        return undefined
      }
      return field.value.value
    }
    const min = bound('min')
    const max = bound('max')
    if (min === undefined || max === undefined) return undefined
    if (min > max || max - min > 100) {
      this.add(semantic, fields.get('max')!.value, `${what} 要求 min ≤ max，且范围不超过 100`)
      return undefined
    }
    return withLabel({ type: 'integer', min, max })
  }

  /** Values given to parameters, in a step, an override or an example. */
  assignments(entry: YamlEntry | undefined): ParamAssignment[] {
    if (entry === undefined) return []
    if (entry.value.kind !== 'mapping') {
      this.add('field-type', entry.value, `params 应该是映射，而不是${describe(entry.value)}`)
      return []
    }
    const out: ParamAssignment[] = []
    for (const field of entry.value.entries) {
      if (field.value.kind !== 'scalar') {
        this.add('field-type', field.value, `参数 ${field.key} 应该是单个值`)
        continue
      }
      const value = field.value.value
      const forward = typeof value === 'string' ? FORWARD.exec(value)?.[1] : undefined
      if (forward !== undefined && !FIELD_NAME.test(forward)) {
        this.add('field-format', field.value, `"{{${forward}}}" 不是合法的参数名`)
        continue
      }
      if (!isPlain(value)) {
        this.add(
          'field-type',
          field.value,
          `参数 ${field.key} 应该是单个值，而不是${describe(field.value)}`,
        )
        continue
      }
      out.push({
        name: field.key,
        value,
        ...optional('forward', forward),
        line: field.value.line,
        column: field.value.column,
      })
    }
    return out
  }

  /**
   * Optional presentation metadata for apps that play a skill.
   *
   * A teaching skill gets one segment: interaction, weight, optional prompt and question shape. A flow gets the
   * layout of its plan: opening, per-focus and closing skills, the minutes one focus takes, and whether understood
   * foci start out skipped.
   */
  play(): PlaySpec | undefined {
    const map = this.mapOf('play')
    if (map === undefined) return undefined
    const entries = new Map(map.entries.map((entry) => [entry.key, entry]))
    const interactionEntry = entries.get('interaction')
    if (interactionEntry === undefined) {
      this.add('missing-field', map, 'play 缺少 interaction')
      return undefined
    }
    if (
      interactionEntry.value.kind !== 'scalar' ||
      typeof interactionEntry.value.value !== 'string' ||
      ![...PLAY_INTERACTIONS, 'flow'].includes(interactionEntry.value.value)
    ) {
      this.add(
        'field-format',
        interactionEntry.value,
        `play.interaction 应该是 ${[...PLAY_INTERACTIONS, 'flow'].join(' / ')} 之一`,
      )
      return undefined
    }
    const interaction = interactionEntry.value.value as PlayInteraction | 'flow'
    const keys =
      interaction === 'flow'
        ? [
            'interaction',
            'opening',
            'per_focus',
            'closing',
            'minutes_per_focus',
            'skips_understood',
          ]
        : ['interaction', 'weight', 'instruction', 'opening', 'max_rounds', 'kinds']
    for (const entry of map.entries) {
      if (!keys.includes(entry.key)) {
        this.add('unknown-field', entry, `play 里不认识的键 "${entry.key}"`)
      }
    }
    const stringOf = (key: string): string | undefined => {
      const entry = entries.get(key)
      if (entry === undefined) return undefined
      if (entry.value.kind !== 'scalar' || typeof entry.value.value !== 'string') {
        this.add('field-type', entry.value, `play.${key} 应该是字符串`)
        return undefined
      }
      return entry.value.value
    }
    const integerOf = (key: string): number | undefined => {
      const entry = entries.get(key)
      if (entry === undefined) return undefined
      if (entry.value.kind !== 'scalar' || typeof entry.value.value !== 'number') {
        this.add('field-type', entry.value, `play.${key} 应该是整数`)
        return undefined
      }
      return entry.value.value
    }
    const listOf = (key: string): string[] => {
      const entry = entries.get(key)
      if (entry === undefined) return []
      if (entry.value.kind !== 'sequence') {
        this.add('field-type', entry.value, `play.${key} 应该是列表`)
        return []
      }
      const out: string[] = []
      for (const item of entry.value.items) {
        if (item.kind !== 'scalar' || typeof item.value !== 'string') {
          this.add('field-type', item, `play.${key} 里的每一项都应该是字符串`)
          continue
        }
        out.push(item.value)
      }
      return out
    }
    if (interaction === 'flow') {
      const minutes = integerOf('minutes_per_focus')
      if (minutes === undefined) {
        this.add('missing-field', map, 'play 缺少 minutes_per_focus')
      } else if (!Number.isInteger(minutes) || minutes < 1) {
        this.add('field-format', map, 'play.minutes_per_focus 应该是大于 0 的整数')
      }
      const skips = entries.get('skips_understood')
      let skipsUnderstood = false
      if (skips !== undefined) {
        if (skips.value.kind !== 'scalar' || typeof skips.value.value !== 'boolean') {
          this.add('field-type', skips.value, 'play.skips_understood 应该是 true 或 false')
        } else {
          skipsUnderstood = skips.value.value
        }
      }
      return {
        interaction: 'flow',
        opening: listOf('opening'),
        perFocus: listOf('per_focus'),
        closing: listOf('closing'),
        minutesPerFocus: minutes ?? 0,
        skipsUnderstood,
      }
    }
    const weightEntry = entries.get('weight')
    let weight = 1
    if (weightEntry !== undefined) {
      if (weightEntry.value.kind !== 'scalar' || typeof weightEntry.value.value !== 'number') {
        this.add('field-type', weightEntry.value, 'play.weight 应该是整数')
      } else if (!Number.isInteger(weightEntry.value.value) || weightEntry.value.value < 1) {
        this.add('field-format', weightEntry.value, 'play.weight 应该是大于 0 的整数')
      } else {
        weight = weightEntry.value.value
      }
    }
    const openingEntry = entries.get('opening')
    let opening: string | undefined
    if (openingEntry !== undefined) {
      if (openingEntry.value.kind !== 'scalar' || typeof openingEntry.value.value !== 'string') {
        this.add('field-type', openingEntry.value, 'play.opening 应该是字符串')
      } else {
        opening = openingEntry.value.value
      }
    }
    const roundsEntry = entries.get('max_rounds')
    let maxRounds: number | undefined
    if (roundsEntry !== undefined) {
      if (roundsEntry.value.kind !== 'scalar' || typeof roundsEntry.value.value !== 'number') {
        this.add('field-type', roundsEntry.value, 'play.max_rounds 应该是整数')
      } else if (
        !Number.isInteger(roundsEntry.value.value) ||
        roundsEntry.value.value < 1 ||
        roundsEntry.value.value > 10
      ) {
        this.add('field-format', roundsEntry.value, 'play.max_rounds 应该在 1 到 10 之间')
      } else {
        maxRounds = roundsEntry.value.value
      }
    }
    const kinds: QuestionKind[] = []
    const kindsEntry = entries.get('kinds')
    if (kindsEntry !== undefined) {
      if (kindsEntry.value.kind !== 'sequence') {
        this.add('field-type', kindsEntry.value, 'play.kinds 应该是列表')
      } else {
        for (const item of kindsEntry.value.items) {
          if (
            item.kind !== 'scalar' ||
            typeof item.value !== 'string' ||
            !(QUESTION_KINDS as readonly string[]).includes(item.value)
          ) {
            this.add(
              'field-format',
              item,
              `play.kinds 里的值应该是 ${QUESTION_KINDS.join(' / ')} 之一`,
            )
            continue
          }
          kinds.push(item.value as QuestionKind)
        }
      }
    }
    return {
      interaction,
      weight,
      ...optional('instruction', stringOf('instruction')),
      ...optional('opening', opening),
      ...optional('maxRounds', maxRounds),
      ...(kinds.length === 0 ? {} : { kinds }),
    }
  }

  steps(level: SkillLevel): Step[] {
    const entry = this.entries.get('uses') ?? this.entries.get('steps')
    if (entry === undefined || level === 'action') return []
    if (entry.value.kind !== 'sequence') {
      this.add('field-type', entry.value, `uses 应该是列表，而不是${describe(entry.value)}`)
      return []
    }
    if (entry.value.items.length === 0 && level !== 'lesson') {
      this.add('field-format', entry.value, 'uses 不能是空列表')
    }
    const steps: Step[] = []
    for (const item of entry.value.items) {
      if (item.kind !== 'mapping') {
        this.add('field-type', item, '每一步都写成 "use: 技能" 的映射')
        continue
      }
      const step = this.step(item, level)
      if (step === undefined) continue
      const earlier = steps.find((seen) => seen.id === step.id)
      if (earlier !== undefined) {
        this.add(
          'duplicate-step-id',
          { line: step.line, column: 1 },
          `步骤 id "${step.id}" 重复了（第 ${earlier.line} 行）；同一个技能出现多次时请用 id 区分`,
        )
        continue
      }
      steps.push(step)
    }
    return steps
  }

  private step(item: YamlMap, level: SkillLevel): Step | undefined {
    const fields = new Map(item.entries.map((field) => [field.key, field]))
    for (const field of item.entries) {
      if (!['use', 'id', 'intensity', 'params', 'overrides', 'optional'].includes(field.key)) {
        this.add('unknown-field', field, `步骤里不认识的键 "${field.key}"`)
      } else if (
        (level === 'lesson' || level === 'technique') &&
        (field.key === 'intensity' || field.key === 'overrides')
      ) {
        this.add(
          'field-not-allowed',
          field,
          `学习环节和技巧的子步骤跟随自己的强度，不能写 ${field.key}`,
        )
      }
    }
    const use = fields.get('use')
    if (use === undefined) {
      this.add('missing-field', item, '步骤缺少 use')
      return undefined
    }
    if (use.value.kind !== 'scalar' || typeof use.value.value !== 'string') {
      this.add('field-type', use.value, 'use 应该是技能的名字')
      return undefined
    }
    const parsed = parseRef(use.value.value)
    if (!parsed.ok) {
      this.add(parsed.code, use.value, parsed.message)
      return undefined
    }
    const ref: SkillRef = {
      written: use.value.value,
      source: parsed.source,
      name: parsed.name,
      key: `${parsed.source}:${parsed.name}`,
      line: use.value.line,
      column: use.value.column,
    }
    let id = parsed.name
    const idEntry = fields.get('id')
    if (idEntry !== undefined) {
      if (
        idEntry.value.kind !== 'scalar' ||
        typeof idEntry.value.value !== 'string' ||
        !NAME.test(idEntry.value.value)
      ) {
        this.add('field-format', idEntry.value, '步骤 id 只能有小写字母、数字和 -，以字母开头')
      } else {
        id = idEntry.value.value
      }
    }
    const intensity =
      level === 'lesson' || level === 'technique'
        ? undefined
        : this.intensityOf(fields.get('intensity'))
    const optionalEntry = fields.get('optional')
    let isOptional = false
    if (optionalEntry !== undefined) {
      if (optionalEntry.value.kind !== 'scalar' || typeof optionalEntry.value.value !== 'boolean') {
        this.add('field-type', optionalEntry.value, 'optional 应该是 true 或 false')
      } else {
        isOptional = optionalEntry.value.value
      }
    }
    const overrides: StepOverride[] = []
    const overridesEntry =
      level === 'lesson' || level === 'technique' ? undefined : fields.get('overrides')
    if (overridesEntry !== undefined) {
      if (overridesEntry.value.kind !== 'mapping') {
        this.add(
          'field-type',
          overridesEntry.value,
          'overrides 写成 { 模块里的步骤 id: { intensity, params } }',
        )
      } else {
        for (const override of overridesEntry.value.entries) {
          if (override.value.kind !== 'mapping') {
            this.add('field-type', override.value, `overrides.${override.key} 应该是映射`)
            continue
          }
          const inner = new Map(override.value.entries.map((field) => [field.key, field]))
          for (const field of override.value.entries) {
            if (field.key !== 'intensity' && field.key !== 'params') {
              this.add(
                'unknown-field',
                field,
                `overrides 里只能写 intensity 和 params，不能写 "${field.key}"`,
              )
            }
          }
          const overrideIntensity = this.intensityOf(inner.get('intensity'))
          overrides.push({
            stepId: override.key,
            line: override.line,
            column: override.column,
            ...optional('intensity', overrideIntensity),
            params: this.assignments(inner.get('params')),
          })
        }
      }
    }
    return {
      id,
      line: item.line,
      use: ref,
      ...optional('intensity', intensity),
      params: this.assignments(fields.get('params')),
      overrides,
      optional: isOptional,
    }
  }

  private intensityOf(entry: YamlEntry | undefined): Located<Intensity> | undefined {
    if (entry === undefined) return undefined
    if (entry.value.kind !== 'scalar' || typeof entry.value.value !== 'string') {
      this.add('field-type', entry.value, 'intensity 应该是 tell、hint 或 ask')
      return undefined
    }
    if (!(INTENSITIES as readonly string[]).includes(entry.value.value)) {
      this.add(
        'unknown-intensity',
        entry.value,
        `强度只有 tell / hint / ask，不是 "${entry.value.value}"`,
      )
      return undefined
    }
    return {
      value: entry.value.value as Intensity,
      line: entry.value.line,
      column: entry.value.column,
    }
  }
}

export function parseSkill(input: SkillInput, context: ParseContext): ParsedSkill {
  const reader = new SkillReader(input, context)
  const skill = reader.read()
  return { ...(skill === undefined ? {} : { skill }), issues: reader.issues }
}

export { LEVEL_NAMES }
