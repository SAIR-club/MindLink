import { describe, expect, it } from 'vitest'
import {
  browserCommand,
  epistemeSetupReason,
  installReason,
  needsBuild,
  nodeSatisfies,
  parseStartArgs,
  pnpmCommand,
  readyUrl,
} from '../scripts/start-plan.mjs'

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
      passthrough: ['--port', '4398', '--graph', 'C:\\My Notes\\g.db'],
    })
    expect(parseStartArgs(['--', '-p', '4323'])).toEqual({
      open: true,
      help: false,
      passthrough: ['-p', '4323'],
    })
    expect(parseStartArgs(['-h']).help).toBe(true)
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
  })
})

describe('needsBuild', () => {
  it('skips the build only for the same clean source with outputs in place', () => {
    expect(needsBuild({ key: 'k', stampedKey: 'k', outputsExist: true })).toBe(false)
    expect(needsBuild({ key: 'k', stampedKey: 'k', outputsExist: false })).toBe(true)
    expect(needsBuild({ key: 'k2', stampedKey: 'k', outputsExist: true })).toBe(true)
    expect(needsBuild({ key: undefined, stampedKey: undefined, outputsExist: true })).toBe(true)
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
