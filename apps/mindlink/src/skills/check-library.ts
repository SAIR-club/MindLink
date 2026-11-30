#!/usr/bin/env node
import { relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { learnStateDimensions } from '@episteme/domain-learn'
import { loadSkillDirectory } from './load.js'
import { checkSkills } from '@mindlink/skills'
import { skillToolNames } from './tools.js'
import type { SkillIssue } from '@mindlink/skills'

/**
 * `pnpm modules:check`: checks every built-in skill in the repository's `skills/` directory.
 *
 * Prints each issue with the skill's real path and line, and exits 1 if there is any.
 */

export const LIBRARY = fileURLToPath(new URL('../../../../skills/', import.meta.url))

export interface LibraryCheck {
  readonly skills: number
  readonly issues: readonly SkillIssue[]
}

export async function checkLibrary(dir: string = LIBRARY): Promise<LibraryCheck> {
  const inputs = await loadSkillDirectory(dir, 'builtin')
  const { issues } = checkSkills(inputs, {
    dimensions: learnStateDimensions.map((dimension) => dimension.id),
    tools: skillToolNames,
  })
  return { skills: inputs.length, issues }
}

/** An issue as a line an editor can jump to: `path:line:column code message`. */
export function formatIssue(issue: SkillIssue, dir: string = LIBRARY): string {
  const path = relative(process.cwd(), `${dir}${issue.file.replace(/^builtin:/, '')}`)
    .split(sep)
    .join('/')
  const at =
    issue.line === undefined
      ? ''
      : `:${issue.line}${issue.column === undefined ? '' : `:${issue.column}`}`
  return `${path}${at} ${issue.code} ${issue.message}`
}

async function main(): Promise<void> {
  const { skills, issues } = await checkLibrary()
  for (const issue of issues) process.stderr.write(`${formatIssue(issue)}\n`)
  if (issues.length > 0) {
    process.stderr.write(`${issues.length} 个问题，${skills} 个内置技能\n`)
    process.exitCode = 1
  } else {
    process.stdout.write(`${skills} 个内置技能全部通过校验\n`)
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
