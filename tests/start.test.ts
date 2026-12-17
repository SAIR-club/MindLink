import { mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  browserCommand,
  buildReason,
  epistemeSetupReason,
  fingerprint,
  installReason,
  listInputs,
  nodeSatisfies,
  outputState,
  parseStartArgs,
  pnpmCommand,
  pnpmFromUserAgent,
  readyUrl,
} from '../scripts/start-plan.mjs'
import { removeDirSync } from './fs.js'

/** The decisions behind `pnpm start`, without installing, building or starting anything. */

const REF = '21c0ff7c2315873c1d292fae8e1ef1a62f91e4ce'

describe('nodeSatisfies', () => {
  it('compares against a >= range', () => {
    expect(nodeSatisfies('v22.0.0', '>=22')).toBe(true)
    expect(nodeSatisfies('v24.3.1', '>=22')).toBe(true)
    expect(nodeSatisfies('v20.18.0', '>=22')).toBe(false)
    expect(nodeSatisfies('v22.11.0', '>=22.12')).toBe(false)
    expect(nodeSatisfies('v22.12.0', '>=22.12.0')).toBe(true)
  })

  it('lets through a range it does not understand', () => {
    expect(nodeSatisfies('v18.0.0', '^22 || ^24')).toBe(true)
    expect(nodeSatisfies('v18.0.0', undefined)).toBe(true)
  })
})

describe('parseStartArgs', () => {
  it('keeps its own options and passes the rest to the workbench', () => {
    expect(
      parseStartArgs(['--no-open', '--port', '4398', '--graph', 'C:\\My Notes\\g.db']),
    ).toEqual({
      open: false,
      help: false,
      rebuild: false,
      passthrough: ['--port', '4398', '--graph', 'C:\\My Notes\\g.db'],
    })
    expect(parseStartArgs(['--', '-p', '4323'])).toEqual({
      open: true,
      help: false,
      rebuild: false,
      passthrough: ['-p', '4323'],
    })
    expect(parseStartArgs(['-h']).help).toBe(true)
    expect(parseStartArgs(['--rebuild', '--port', '4323'])).toMatchObject({
      rebuild: true,
      passthrough: ['--port', '4323'],
    })
  })
})

describe('epistemeSetupReason', () => {
  it('sets up Episteme only when it is missing, elsewhere or unbuilt', () => {
    expect(epistemeSetupReason({ exists: true, head: REF, ref: REF, built: true })).toBeUndefined()
    expect(
      epistemeSetupReason({ exists: false, head: undefined, ref: REF, built: false }),
    ).toContain('不存在')
    expect(
      epistemeSetupReason({ exists: true, head: '07cee6e556a4', ref: REF, built: true }),
    ).toContain('07cee6e')
    expect(
      epistemeSetupReason({ exists: true, head: undefined, ref: REF, built: true }),
    ).toBeDefined()
    expect(epistemeSetupReason({ exists: true, head: REF, ref: REF, built: false })).toContain(
      '构建',
    )
    expect(
      epistemeSetupReason({ exists: true, head: REF, ref: REF, built: true, force: true }),
    ).toBe('--rebuild')
  })
})

describe('installReason', () => {
  it('installs only when node_modules is missing or the lockfile changed', () => {
    expect(
      installReason({ hasNodeModules: true, lockHash: 'a', stampedLockHash: 'a' }),
    ).toBeUndefined()
    expect(
      installReason({ hasNodeModules: false, lockHash: 'a', stampedLockHash: 'a' }),
    ).toBeDefined()
    expect(installReason({ hasNodeModules: true, lockHash: 'b', stampedLockHash: 'a' })).toContain(
      'pnpm-lock.yaml',
    )
    expect(
      installReason({ hasNodeModules: true, lockHash: 'a', stampedLockHash: undefined }),
    ).toBeDefined()
    expect(
      installReason({ hasNodeModules: true, lockHash: 'a', stampedLockHash: 'a', force: true }),
    ).toBe('--rebuild')
  })
})

describe('build inputs', () => {
  let root = ''
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  const key = () => fingerprint(root, listInputs(root, ['package.json', 'app'], ['app/web']))

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'mindlink-start-'))
    put('package.json', '{}')
    put('app/src/a.ts', 'export const a = 1\n')
    put('app/src/b.ts', 'export const b = 2\n')
    put('app/tsconfig.json', '{}')
  })
  afterEach(() => removeDirSync(root))

  it('lists source and config as sorted / paths, without outputs, packages or excluded folders', () => {
    put('app/dist/serve.js', '')
    put('app/node_modules/x/index.js', '')
    put('app/tsconfig.tsbuildinfo', '')
    put('app/web/src/main.ts', '')
    expect(listInputs(root, ['package.json', 'app', 'missing'], ['app/web'])).toEqual([
      'app/src/a.ts',
      'app/src/b.ts',
      'app/tsconfig.json',
      'package.json',
    ])
    expect(listInputs(root, ['app\\src'])).toEqual(['app/src/a.ts', 'app/src/b.ts'])
  })

  it('changes with any edit, new, deleted or renamed file, and with nothing else', () => {
    const before = key()
    put('app/dist/serve.js', 'built')
    put('app/web/src/main.ts', 'excluded')
    put('app/src/a.ts', 'export const a = 1\n')
    utimesSync(join(root, 'app/src/b.ts'), new Date(), new Date(Date.now() + 60_000))
    expect(key()).toBe(before)

    put('app/src/a.ts', 'export const a = 3\n')
    const edited = key()
    expect(edited).not.toBe(before)
    put('app/src/a.ts', 'export const a = 1\n')
    expect(key()).toBe(before)

    put('app/src/c.ts', '')
    expect(key()).not.toBe(before)
    rmSync(join(root, 'app/src/c.ts'))
    expect(key()).toBe(before)

    renameSync(join(root, 'app/src/b.ts'), join(root, 'app/src/z.ts'))
    expect(key()).not.toBe(before)
    renameSync(join(root, 'app/src/z.ts'), join(root, 'app/src/b.ts'))
    rmSync(join(root, 'app/tsconfig.json'))
    expect(key()).not.toBe(before)
  })

  it('records the outputs, and tells a rebuild by hand or a missing output', () => {
    put('dist/serve.js', 'one')
    const first = outputState(root, ['dist/serve.js'])
    expect(first).toContain('dist/serve.js@')
    utimesSync(join(root, 'dist/serve.js'), new Date(), new Date(Date.now() + 60_000))
    expect(outputState(root, ['dist/serve.js'])).not.toBe(first)
    expect(outputState(root, ['dist/serve.js', 'dist/index.html'])).toBeUndefined()
  })
})

describe('buildReason', () => {
  const done = { key: 'k', outputs: 'o', stampedKey: 'k', stampedOutputs: 'o' }
  it('skips a build only for the same inputs with the outputs it left', () => {
    expect(buildReason(done)).toBeUndefined()
    expect(buildReason({ ...done, key: 'k2' })).toContain('变了')
    expect(buildReason({ ...done, outputs: undefined })).toContain('还没有构建')
    expect(buildReason({ ...done, outputs: 'o2' })).toContain('别处')
    expect(buildReason({ key: 'k', outputs: 'o' })).toContain('记录')
    expect(buildReason({ ...done, force: true })).toBe('--rebuild')
  })
})

describe('pnpmFromUserAgent', () => {
  it('reads the version pnpm passes to its scripts', () => {
    expect(pnpmFromUserAgent('pnpm/11.5.0 npm/? node/v22.23.5 win32 x64')).toBe('11.5.0')
    expect(pnpmFromUserAgent('npm/10.9.0 node/v22.23.5 linux x64 workspaces/false')).toBeUndefined()
    expect(pnpmFromUserAgent(undefined)).toBeUndefined()
  })
})

describe('pnpmCommand', () => {
  it('runs pnpm through a shell only on Windows, where it is a .cmd shim', () => {
    expect(pnpmCommand('win32', ['install'])).toEqual({
      command: 'pnpm install',
      args: [],
      shell: true,
    })
    expect(pnpmCommand('linux', ['build'])).toEqual({
      command: 'pnpm',
      args: ['build'],
      shell: false,
    })
  })
})

describe('browserCommand', () => {
  const url = 'http://127.0.0.1:4322/'

  it('opens the page with each platform’s own command', () => {
    expect(browserCommand('win32', url)).toEqual({
      command: 'cmd.exe',
      args: ['/d', '/s', '/c', `"start "" "${url}""`],
      windowsVerbatimArguments: true,
    })
    expect(browserCommand('darwin', url)).toEqual({ command: 'open', args: [url] })
    expect(browserCommand('linux', url)).toEqual({ command: 'xdg-open', args: [url] })
  })

  it('refuses anything that could reach the shell as more than an address', () => {
    expect(browserCommand('win32', 'http://127.0.0.1:4322/" & calc & "')).toBeUndefined()
    expect(browserCommand('win32', 'file:///C:/x')).toBeUndefined()
  })
})

describe('readyUrl', () => {
  it('reads the address the workbench prints once it listens', () => {
    expect(readyUrl('  打开：http://127.0.0.1:4398/')).toBe('http://127.0.0.1:4398/')
    expect(readyUrl('  登录页：http://127.0.0.1:4398/#/login')).toBeUndefined()
  })
})
