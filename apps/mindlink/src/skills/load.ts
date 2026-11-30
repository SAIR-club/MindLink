import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SkillInput, SkillSource } from '@mindlink/skills'

/**
 * Reads a directory of skills, one subdirectory per skill, into inputs for `checkSkills`.
 *
 * Every file is read as bytes and nothing else is done with it, so the parser sees exactly what is on disk, files it
 * does not allow included. Files directly in `dir` belong to no skill and are skipped.
 */
export async function loadSkillDirectory(dir: string, source: SkillSource): Promise<SkillInput[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    },
  )
  const inputs: SkillInput[] = []
  for (const entry of entries
    .filter((candidate) => candidate.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name))) {
    const files = new Map<string, Uint8Array>()
    await collect(join(dir, entry.name), '', files)
    inputs.push({ source, name: entry.name, files })
  }
  return inputs
}

async function collect(dir: string, prefix: string, files: Map<string, Uint8Array>): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = prefix + entry.name
    if (entry.isDirectory()) await collect(join(dir, entry.name), `${path}/`, files)
    else if (entry.isFile()) files.set(path, await readFile(join(dir, entry.name)))
    else files.set(path, new Uint8Array())
  }
}
