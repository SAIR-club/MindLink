/**
 * The decisions `scripts/start.mjs` makes, as plain functions with no side effects, so they can be tested without
 * installing, building or starting anything.
 */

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
 * @returns {{ open: boolean, help: boolean, passthrough: string[] }}
 */
export function parseStartArgs(argv) {
  let open = true
  let help = false
  const passthrough = []
  for (const arg of argv) {
    if (arg === '--no-open') open = false
    else if (arg === '--help' || arg === '-h') help = true
    else if (arg !== '--') passthrough.push(arg)
  }
  return { open, help, passthrough }
}

/**
 * Why `../Episteme` has to be set up, or `undefined` when it is already at the pinned commit and built.
 *
 * @param {{ exists: boolean, head: string | undefined, ref: string, built: boolean }} state
 * @returns {string | undefined}
 */
export function epistemeSetupReason({ exists, head, ref, built }) {
  if (!exists) return '../Episteme 还不存在'
  if (head === undefined) return '读不出 ../Episteme 当前的提交'
  if (head !== ref) return `../Episteme 现在是 ${head.slice(0, 7)}，需要 ${ref.slice(0, 7)}`
  if (!built) return '../Episteme 还没有构建'
  return undefined
}

/**
 * Why dependencies have to be installed, or `undefined` when nothing changed since the last start.
 *
 * @param {{ hasNodeModules: boolean, lockHash: string, stampedLockHash: string | undefined }} state
 * @returns {string | undefined}
 */
export function installReason({ hasNodeModules, lockHash, stampedLockHash }) {
  if (!hasNodeModules) return '还没有安装依赖'
  if (stampedLockHash === undefined) return '没有上次安装的记录'
  if (stampedLockHash !== lockHash) return 'pnpm-lock.yaml 变了'
  return undefined
}

/**
 * Whether the build has to run. `key` is undefined when the source cannot be pinned down (no git, or local changes),
 * and then it always runs: `tsc -b` skips what is up to date by itself.
 *
 * @param {{ key: string | undefined, stampedKey: string | undefined, outputsExist: boolean }} state
 * @returns {boolean}
 */
export function needsBuild({ key, stampedKey, outputsExist }) {
  return !outputsExist || key === undefined || key !== stampedKey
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
