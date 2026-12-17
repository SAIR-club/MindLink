#!/usr/bin/env node
/**
 * Starts MindLink with one command, from a fresh clone to an open page.
 *
 *   pnpm start [--no-open] [--rebuild] [workbench options, e.g. --port 4323]
 *   node scripts/start.mjs ...          (the same, before pnpm is installed: it says how to get it)
 *
 * Checks Node.js and pnpm, puts Episteme beside this repository when it is missing or at another commit than
 * `episteme.ref`, installs dependencies when `pnpm-lock.yaml` changed, builds the service and the web page each only
 * when a hash of its source and config differs from the last build, then starts the workbench and opens the page once
 * it answers. Every step that has nothing to do is skipped, so running it again is quick. What was installed and built
 * is noted in `node_modules/.mindlink-start.json`; `--rebuild` ignores that note and does every step again.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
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
} from './start-plan.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const episteme = resolve(root, '..', 'Episteme')
const stampFile = join(root, 'node_modules', '.mindlink-start.json')
const platform = process.platform
const STEPS = 6

const say = (text) => process.stdout.write(`${text}\n`)
const step = (n, text) => say(`[${n}/${STEPS}] ${text}`)
const fail = (text) => {
  process.stderr.write(`\n${text}\n`)
  process.exit(1)
}
const again = '修好后重新运行 pnpm start（或 node scripts/start.mjs），已经完成的步骤会自动跳过。'

/** Runs a command with its output shown, and resolves with its exit code. */
const run = (command, args, options = {}) =>
  new Promise((done) => {
    const child = spawn(command, args, { cwd: root, stdio: 'inherit', ...options })
    child.on('error', () => done(-1))
    child.on('exit', (code) => done(code ?? 1))
  })
const runPnpm = (args) => {
  const { command, args: rest, shell } = pnpmCommand(platform, args)
  return run(command, rest, { shell })
}
/** A git answer, or `undefined` when git is missing or the folder is not a repository. */
const git = (args, cwd) => {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return undefined
  }
}
const readStamp = () => {
  try {
    return JSON.parse(readFileSync(stampFile, 'utf8'))
  } catch {
    return {}
  }
}
const writeStamp = (change) => {
  try {
    writeFileSync(stampFile, `${JSON.stringify({ ...readStamp(), ...change }, null, 2)}\n`)
  } catch {
    // Only a note to skip work next time; without it the step just runs again.
  }
}

const options = parseStartArgs(process.argv.slice(2))
if (options.help) {
  say(
    'MindLink · 一键启动\n\n  用法：pnpm start [--no-open] [工作台选项]\n\n' +
      '    --no-open                  启动后不自动打开浏览器\n' +
      '    --rebuild                  不管有没有变化，重新准备 Episteme、安装依赖并完整构建\n' +
      '    其他选项原样交给工作台，例如 --port 4323、--graph <文件>；\n' +
      '    工作台的全部选项见 pnpm workbench --help。\n',
  )
  process.exit(0)
}

say('MindLink · 一键启动\n')

// 1. Node.js
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const range = manifest.engines?.node
if (!nodeSatisfies(process.version, range)) {
  fail(
    `Node.js 版本是 ${process.version}，MindLink 需要 ${range}。\n` +
      '请到 https://nodejs.org 安装 22 或更新的 LTS 版本，装好后重新打开终端再运行 node scripts/start.mjs。',
  )
}
step(1, `Node.js ${process.version}，符合要求（${range}）。`)

// 2. pnpm
const pnpmVersion = (() => {
  const fromPnpm = pnpmFromUserAgent(process.env.npm_config_user_agent)
  if (fromPnpm !== undefined) return fromPnpm
  const { command, args, shell } = pnpmCommand(platform, ['--version'])
  const result = spawnSync(command, args, { cwd: root, shell, encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : undefined
})()
if (pnpmVersion === undefined) {
  fail(
    '没有找到 pnpm。Node.js 自带的 Corepack 可以装好它，运行：\n\n  corepack enable\n\n' +
      '然后重新打开终端，再运行 node scripts/start.mjs。\n' +
      'Windows 上如果提示没有权限，请右键"以管理员身份运行"打开 PowerShell，再执行 corepack enable。\n' +
      '如果提示找不到 corepack（Node.js 25 起不再自带），先运行 npm install -g corepack。',
  )
}
step(2, `pnpm ${pnpmVersion}。`)

// 3. Episteme
const ref = readFileSync(join(root, 'episteme.ref'), 'utf8').trim()
const epistemeExists = existsSync(episteme)
const setupReason = epistemeSetupReason({
  exists: epistemeExists,
  head: epistemeExists ? git(['rev-parse', 'HEAD'], episteme) : undefined,
  ref,
  built: existsSync(join(episteme, 'apps', 'service', 'dist', 'index.js')),
  force: options.rebuild,
})
if (setupReason === undefined) {
  step(3, `Episteme 已在 ${ref.slice(0, 7)}，跳过。`)
} else {
  if (git(['--version'], root) === undefined) {
    fail(
      '没有找到 Git，下载 Episteme 需要它。\n' +
        '请到 https://git-scm.com/downloads 安装，装好后重新打开终端再运行 node scripts/start.mjs。',
    )
  }
  if (
    epistemeExists &&
    (git(['status', '--porcelain', '--untracked-files=no'], episteme) ?? '') !== ''
  ) {
    fail(
      `${episteme} 里有没有提交的改动，为了不动到它们，这里不会切换它的版本。\n` +
        `请先提交或暂存这些改动，或者手动切到 ${ref.slice(0, 7)}，然后再运行。`,
    )
  }
  step(3, `准备 Episteme（${setupReason}），第一次要下载和构建，会花几分钟……`)
  const code = await run(process.execPath, [join(root, 'scripts', 'setup-episteme.mjs')])
  if (code !== 0) {
    fail(
      `准备 Episteme 失败（退出码 ${code}）。上面是它的输出；常见原因是网络连不上 GitHub。\n${again}`,
    )
  }
}

// 4. Dependencies
const lockHash = createHash('sha256')
  .update(readFileSync(join(root, 'pnpm-lock.yaml')))
  .digest('hex')
const reason = installReason({
  hasNodeModules: existsSync(join(root, 'node_modules')),
  lockHash,
  stampedLockHash: readStamp().lockHash,
  force: options.rebuild,
})
if (reason === undefined) {
  step(4, '依赖没有变化，跳过安装。')
} else {
  step(4, `安装依赖（${reason}），第一次会花几分钟……`)
  const code = await runPnpm(['install'])
  if (code !== 0) fail(`安装依赖失败（退出码 ${code}）。上面是 pnpm 的输出。\n${again}`)
  writeStamp({ lockHash })
}

// 5. Build: the service (`tsc -b` of the workbench and the packages it references) and the web page (`vite build`),
// each keyed by a hash of its own source plus the shared config, the lockfile and the Episteme commit. The tests and
// the web page's type check are left to `pnpm build`, `pnpm test` and `pnpm check`; starting only needs the outputs.
const shared = listInputs(root, [
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tsconfig.json',
  'tsconfig.base.json',
  'episteme.ref',
])
// `tsc -b` judges what is up to date by the project's own files, so it would not see Episteme or a dependency change
// underneath; when either changed since the last build, the service is compiled from scratch.
const deps = fingerprint(root, listInputs(root, ['pnpm-lock.yaml', 'episteme.ref']))
const recompile = options.rebuild || readStamp().server?.deps !== deps
const web = join('apps', 'workbench', 'web')
const parts = [
  {
    name: 'server',
    label: '服务',
    inputs: ['packages/domain-learn', 'packages/platform', 'packages/skills', 'apps/workbench'],
    exclude: ['apps/workbench/web'],
    outputs: ['apps/workbench/dist/serve.js', 'apps/workbench/tsconfig.tsbuildinfo'],
    bin: join(root, 'node_modules', 'typescript', 'bin', 'tsc'),
    args: ['-b', join('apps', 'workbench'), ...(recompile ? ['--force'] : [])],
    cwd: root,
    pnpm: ['--filter', '@mindlink/workbench', 'build'],
  },
  {
    name: 'web',
    label: '网页',
    inputs: ['apps/workbench/web', 'packages/ui'],
    exclude: [],
    outputs: ['apps/workbench/web/dist/index.html'],
    bin: join(root, web, 'node_modules', 'vite', 'bin', 'vite.js'),
    args: ['build'],
    cwd: join(root, web),
    pnpm: ['--filter', '@mindlink/workbench-web', 'build'],
  },
]
const toBuild = []
for (const part of parts) {
  const key = fingerprint(root, [...shared, ...listInputs(root, part.inputs, part.exclude)])
  const stamp = readStamp()[part.name] ?? {}
  const why = buildReason({
    key,
    outputs: outputState(root, part.outputs),
    stampedKey: stamp.key,
    stampedOutputs: stamp.outputs,
    force: options.rebuild,
  })
  if (why !== undefined) toBuild.push({ ...part, key, why })
}
if (toBuild.length === 0) {
  step(5, '代码没有变化，跳过构建。')
} else {
  step(5, `构建 MindLink：${toBuild.map((part) => `${part.label}（${part.why}）`).join('，')}……`)
  for (const part of toBuild) {
    // The tools run straight from node_modules, which saves starting pnpm (a shell on Windows) for each.
    const code = existsSync(part.bin)
      ? await run(process.execPath, [part.bin, ...part.args], { cwd: part.cwd })
      : await runPnpm(part.pnpm)
    if (code !== 0) fail(`构建${part.label}失败（退出码 ${code}）。上面是它的输出。\n${again}`)
    writeStamp({ [part.name]: { key: part.key, outputs: outputState(root, part.outputs), deps } })
  }
}

// 6. Start
step(6, '启动工作台……')
const serve = spawn(
  process.execPath,
  [join(root, 'apps', 'workbench', 'dist', 'serve.js'), ...options.passthrough],
  { cwd: root, stdio: ['inherit', 'pipe', 'inherit'] },
)
let ready = false
let pending = ''
/** Says the page is ready and opens it, after the rest of the workbench's banner has been printed. */
const announce = (url) => {
  if (!options.open) return say(`已就绪：${url}`)
  const browser = browserCommand(platform, url)
  if (browser === undefined) return say(`已就绪，请在浏览器里打开：${url}`)
  say(`已就绪，正在用默认浏览器打开 ${url}`)
  const opener = spawn(browser.command, browser.args, {
    stdio: 'ignore',
    detached: platform !== 'win32',
    windowsVerbatimArguments: browser.windowsVerbatimArguments === true,
  })
  opener.on('error', () => say(`没能自动打开浏览器，请手动打开：${url}`))
  opener.unref()
}
serve.stdout.on('data', (chunk) => {
  process.stdout.write(chunk)
  if (ready) return
  pending += chunk.toString('utf8')
  const lines = pending.split('\n')
  pending = lines.pop() ?? ''
  const url = lines.map(readyUrl).find((found) => found !== undefined)
  if (url === undefined) return
  ready = true
  pending = ''
  setTimeout(() => announce(url), 300)
})
serve.on('error', (error) => fail(`工作台没能启动：${error.message}`))
serve.on('exit', (code, signal) => {
  if (!ready && signal === null && code !== 0) {
    fail(
      `工作台没有启动成功（退出码 ${code}）。上面是它的输出。\n` +
        '如果是端口被占用，可以换一个：pnpm start --port 4323',
    )
  }
  process.exit(code ?? 0)
})
// Ctrl+C reaches the workbench by itself, and it closes the graph before it exits; this process waits for that. On
// Windows a signal sent by Node would end it abruptly, so it is only passed on elsewhere, when sent to this process
// alone. Closing the console window (SIGHUP) and Ctrl+Break (SIGBREAK, Windows only) reach both processes too; without
// a listener this one would end at once and leave the workbench writing into a closed pipe.
for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP', ...(platform === 'win32' ? ['SIGBREAK'] : [])]) {
  process.on(name, () => {
    if (platform !== 'win32') serve.kill(name)
  })
}
