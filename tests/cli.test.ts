import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SERVE = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'apps',
  'workbench',
  'dist',
  'serve.js',
)

function runCli(...args: string[]): {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
} {
  const env = { ...process.env }
  delete env['EPISTEME_USERS']
  const result = spawnSync(process.execPath, [SERVE, ...args], {
    encoding: 'utf8',
    env,
  })
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  }
}

describe('workbench CLI (serve.js)', () => {
  it('prints usage with --help or -h', () => {
    for (const flag of ['--help', '-h']) {
      const res = runCli(flag)
      expect(res.status).toBe(0)
      expect(res.stdout).toContain('MindLink · 学习工作台')
      expect(res.stdout).not.toContain('EPISTEME · 学习工作台')
      expect(res.stdout).toContain('pnpm workbench')
    }
  })

  it('refuses --shared without a users file', () => {
    const res = runCli('--shared')
    expect(res.status).toBe(1)
    expect(res.stderr).toContain('多人使用需要用户文件')
  })

  it('refuses add-person without a name or users file', () => {
    const res = runCli('add-person')
    expect(res.status).toBe(1)
    expect(res.stderr).toContain('add-person')
  })

  it('refuses export without file and import without --graph', () => {
    const exported = runCli('export')
    expect(exported.status).toBe(1)
    expect(exported.stderr).toContain('pnpm workbench export')

    const imported = runCli('import', 'backup.json')
    expect(imported.status).toBe(1)
    expect(imported.stderr).toContain('pnpm workbench import')
  })
})
