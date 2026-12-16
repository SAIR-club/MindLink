/**
 * The decisions `scripts/start.mjs` makes, as plain functions, so they can be tested without installing, building or
 * starting anything. Only `listInputs`, `fingerprint` and `outputState` read files; none of them writes.
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Whether a Node.js version meets the `engines.node` range. Only `>=X`, `>=X.Y` and `>=X.Y.Z` are understood; any
 * other range is let through, because a wrong refusal would block a machine that works.
 *
 * @param {string} version like `v22.11.0`
 * @param {string | undefined} range like `>=22`
 * @returns {boolean}
 */
export function nodeSatisfies(version, range) {
  const wanted = /^\s*>=\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?\s*$/.exec(range ?? '')
  if (wanted === null) return true
  const have = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version)
  if (have === null) return true
  for (let i = 1; i <= 3; i += 1) {
    const a = Number(have[i])
    const b = Number(wanted[i] ?? 0)
    if (a !== b) return a > b
  }
  return true
}

/**
 * Splits the start command's own options from those passed on to the workbench.
 *
 * @param {readonly string[]} argv the arguments after the script
 * @returns {{ open: boolean, help: boolean, rebuild: boolean, passthrough: string[] }}
 */
export function parseStartArgs(argv) {
  let open = true
  let help = false
  let rebuild = false
  const passthrough = []
  for (const arg of argv) {
    if (arg === '--no-open') open = false
    else if (arg === '--rebuild') rebuild = true
    else if (arg === '--help' || arg === '-h') help = true
    else if (arg !== '--') passthrough.push(arg)
  }
  return { open, help, rebuild, passthrough }
}

/**
 * Why `../Episteme` has to be set up, or `undefined` when it is already at the pinned commit and built.
 *
 * @param {{ exists: boolean, head: string | undefined, ref: string, built: boolean, force?: boolean }} state
 * @returns {string | undefined}
 */
export function epistemeSetupReason({ exists, head, ref, built, force = false }) {
  if (!exists) return '../Episteme 还不存在'
  if (force) return '--rebuild'
  if (head === undefined) return '读不出 ../Episteme 当前的提交'
  if (head !== ref) return `../Episteme 现在是 ${head.slice(0, 7)}，需要 ${ref.slice(0, 7)}`
  if (!built) return '../Episteme 还没有构建'
  return undefined
}

/**
 * Why dependencies have to be installed, or `undefined` when nothing changed since the last start.
 *
 * @param {{ hasNodeModules: boolean, lockHash: string, stampedLockHash: string | undefined, force?: boolean }} state
 * @returns {string | undefined}
 */
export function installReason({ hasNodeModules, lockHash, stampedLockHash, force = false }) {
  if (!hasNodeModules) return '还没有安装依赖'
  if (force) return '--rebuild'
  if (stampedLockHash === undefined) return '没有上次安装的记录'
  if (stampedLockHash !== lockHash) return 'pnpm-lock.yaml 变了'
  return undefined
}

/** Folders never read as build input: outputs, caches and installed packages. */
const SKIPPED = new Set(['node_modules', 'dist', 'coverage', '.git', '.cache'])

/**
 * The files under `paths` (files or folders, relative to `root`), as sorted `/`-separated paths relative to `root`,
 * so the list is the same on Windows. Build outputs (`dist`, `*.tsbuildinfo`) and installed packages are left out, and
 * so is anything under a path in `exclude`. A path that does not exist is left out too: `fingerprint` still tells it
 * apart, because the list it is part of changes.
 *
 * @param {string} root
 * @param {readonly string[]} paths
 * @param {readonly string[]} [exclude]
 * @returns {string[]}
 */
export function listInputs(root, paths, exclude = []) {
  const skip = new Set(exclude.map((path) => path.replaceAll('\\', '/')))
  const found = []
  const visit = (rel) => {
    if (skip.has(rel)) return
    let stat
    try {
      stat = statSync(join(root, rel))
    } catch {
      return
    }
    if (stat.isFile()) {
      if (!rel.endsWith('.tsbuildinfo')) found.push(rel)
      return
    }
    if (!stat.isDirectory()) return
    for (const entry of readdirSync(join(root, rel), { withFileTypes: true })) {
      if (entry.isDirectory() ? !SKIPPED.has(entry.name) : entry.isFile())
        visit(`${rel}/${entry.name}`)
    }
  }
  for (const path of paths) visit(path.replaceAll('\\', '/'))
  return [...new Set(found)].sort()
}

/**
 * A hash of the files' paths and contents. Any edit, new file, deleted or renamed file gives another hash; saving a
 * file unchanged, or checking out the same content again, does not.
 *
 * @param {string} root
 * @param {readonly string[]} files `/`-separated paths relative to `root`, as `listInputs` gives them
 * @returns {string}
 */
export function fingerprint(root, files) {
  const hash = createHash('sha256')
  for (const file of files) {
    hash.update(`${file}\0`)
    hash.update(
      createHash('sha256')
        .update(readFileSync(join(root, file)))
        .digest('hex'),
    )
    hash.update('\n')
  }
  return hash.digest('hex')
}

/**
 * The build outputs as they are now (each path with its modification time), or `undefined` when one is missing. A
 * build run by hand afterwards changes it, so the next start does not trust a stamp written for other outputs.
 *
 * @param {string} root
 * @param {readonly string[]} files
 * @returns {string | undefined}
 */
export function outputState(root, files) {
  const parts = []
  for (const file of files) {
    try {
      parts.push(`${file}@${statSync(join(root, file)).mtimeMs}`)
    } catch {
      return undefined
    }
  }
  return parts.join(' ')
}

/**
 * Why one part of the build (the service, or the web page) has to run, or `undefined` when its inputs hash to what
 * the last build by `pnpm start` recorded and its outputs are still the ones that build left.
 *
 * @param {{ key: string, outputs: string | undefined, stampedKey?: string, stampedOutputs?: string, force?: boolean }} state
 * @returns {string | undefined}
 */
export function buildReason({ key, outputs, stampedKey, stampedOutputs, force = false }) {
  if (force) return '--rebuild'
  if (outputs === undefined) return '还没有构建'
  if (stampedKey === undefined) return '没有上次构建的记录'
  if (stampedKey !== key) return '代码或配置变了'
  if (stampedOutputs !== outputs) return '构建产物在别处被改过'
  return undefined
}

/**
 * How to run pnpm. On Windows pnpm is a `.cmd` shim, which Node starts only through a shell, so it runs as one shell
 * command built from fixed words; everywhere else it starts directly.
 *
 * @param {string} platform `process.platform`
 * @param {readonly string[]} args fixed words, never user input
 * @returns {{ command: string, args: string[], shell: boolean }}
 */
export function pnpmCommand(platform, args) {
  return platform === 'win32'
    ? { command: ['pnpm', ...args].join(' '), args: [], shell: true }
    : { command: 'pnpm', args: [...args], shell: false }
}

/**
 * How to open an address in the default browser, or `undefined` when the address is not a plain local web address
 * that is safe to hand to a shell.
 *
 * @param {string} platform `process.platform`
 * @param {string} url
 * @returns {{ command: string, args: string[], windowsVerbatimArguments?: boolean } | undefined}
 */
export function browserCommand(platform, url) {
  if (!/^https?:\/\/[A-Za-z0-9.\-[\]:]+(?:\/[A-Za-z0-9._~\-/#]*)?$/.test(url)) return undefined
  if (platform === 'win32') {
    // `start` is a command of cmd.exe itself. Its first quoted word is the window title, hence the empty "".
    return {
      command: 'cmd.exe',
      args: ['/d', '/s', '/c', `"start "" "${url}""`],
      windowsVerbatimArguments: true,
    }
  }
  if (platform === 'darwin') return { command: 'open', args: [url] }
  return { command: 'xdg-open', args: [url] }
}

/**
 * The page's address from a line the workbench prints once it is listening (`  打开：http://127.0.0.1:4322/`).
 *
 * @param {string} line
 * @returns {string | undefined}
 */
export function readyUrl(line) {
  return /打开：(\S+)/.exec(line)?.[1]
}

/**
 * The pnpm version from the `npm_config_user_agent` that pnpm sets for the scripts it runs (`pnpm/11.5.0 npm/? ...`),
 * or `undefined` when this was not started by pnpm. It saves starting pnpm once more just to ask its version, which
 * takes about a second on Windows.
 *
 * @param {string | undefined} userAgent
 * @returns {string | undefined}
 */
export function pnpmFromUserAgent(userAgent) {
  return /^pnpm\/(\d[^\s]*)/.exec(userAgent ?? '')?.[1]
}
