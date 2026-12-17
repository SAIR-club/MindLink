import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseMaterial, replaceFile } from '@mindlink/workbench'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * What a Windows laptop does differently: a file held open by another program for a moment, notes saved with CRLF
 * and a byte order mark, a port the system keeps for itself, and a console window closed instead of Ctrl+C.
 */

const SERVE = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'apps',
  'workbench',
  'dist',
  'serve.js',
)

let directory: string | undefined
afterEach(async () => {
  if (directory !== undefined) await rm(directory, { recursive: true, force: true, maxRetries: 5 })
  directory = undefined
})

const failure = (code: string): NodeJS.ErrnoException => Object.assign(new Error(code), { code })

describe('replaceFile', () => {
  it('tries a rename again on Windows while another program holds the file', async () => {
    let calls = 0
    await replaceFile('a.partial', 'a', {
      platform: 'win32',
      delayMs: 1,
      rename: () => {
        calls += 1
        return calls < 3
          ? Promise.reject(failure(calls === 1 ? 'EPERM' : 'EBUSY'))
          : Promise.resolve()
      },
    })
    expect(calls).toBe(3)
  })

  it('gives up after its tries, and at once for any other error or elsewhere than Windows', async () => {
    const counting = (code: string) => {
      const seen = { calls: 0 }
      const rename = (): Promise<void> => {
        seen.calls += 1
        return Promise.reject(failure(code))
      }
      return { seen, rename }
    }
    const held = counting('EACCES')
    await expect(
      replaceFile('a.partial', 'a', { platform: 'win32', attempts: 4, delayMs: 1, ...held }),
    ).rejects.toMatchObject({ code: 'EACCES' })
    expect(held.seen.calls).toBe(4)
    const missing = counting('ENOENT')
    await expect(
      replaceFile('a.partial', 'a', { platform: 'win32', delayMs: 1, ...missing }),
    ).rejects.toMatchObject({ code: 'ENOENT' })
    expect(missing.seen.calls).toBe(1)
    const linux = counting('EACCES')
    await expect(
      replaceFile('a.partial', 'a', { platform: 'linux', delayMs: 1, ...linux }),
    ).rejects.toMatchObject({ code: 'EACCES' })
    expect(linux.seen.calls).toBe(1)
  })

  it('moves the new file over the old one', async () => {
    directory = await mkdtemp(join(tmpdir(), 'mindlink-replace-'))
    const file = join(directory, 'index.json')
    await writeFile(file, 'old')
    await writeFile(`${file}.partial`, 'new')
    await replaceFile(`${file}.partial`, file)
    expect(await readFile(file, 'utf8')).toBe('new')
  })
})

describe('notes saved on Windows', () => {
  const note = [
    '---',
    'tags: [注意力]',
    '---',
    '# 缩放点积注意力',
    '',
    '注意力的分数除以 [[基础/维度|维度]] 的平方根。',
    '',
    '## 为什么要缩放',
    '',
    '点积随维度变大。',
    '',
  ]

  it('reads a CRLF note with a byte order mark as the same text, links and offsets as the LF one', async () => {
    const lf = await parseMaterial('注意力.md', Buffer.from(note.join('\n')))
    const windows = await parseMaterial(
      '注意力.md',
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(note.join('\r\n'))]),
    )
    expect(windows).toEqual(lf)
    expect(windows.text).not.toContain('\r')
    expect(windows.text.startsWith('\uFEFF')).toBe(false)
    expect(windows.links?.map((link) => windows.text.slice(link.start, link.end))).toEqual(['维度'])
  })
})

/** Starts the workbench on a fresh graph, with a home of its own so nothing of this machine's is read or changed. */
function serve(port: number) {
  const home = directory as string
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home }
  for (const name of ['EPISTEME_USERS', 'EPISTEME_FILE', 'PORT']) delete env[name]
  const child = spawn(
    process.execPath,
    [SERVE, '--port', String(port), '--graph', join(home, 'graph.db')],
    { env, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString('utf8')
  })
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8')
  })
  const exited = new Promise<number | null>((resolve) =>
    child.once('exit', (code) => resolve(code)),
  )
  return { child, exited, out: () => stdout, err: () => stderr }
}

describe('the workbench as a process', () => {
  it('says the port is taken, without a stack trace', async () => {
    directory = await mkdtemp(join(tmpdir(), 'mindlink-port-'))
    const holder = createServer()
    await new Promise<void>((resolve) => holder.listen(0, '127.0.0.1', resolve))
    const address = holder.address()
    const port = typeof address === 'object' && address !== null ? address.port : 0
    try {
      const run = serve(port)
      expect(await run.exited).toBe(1)
      expect(run.err()).toContain(`端口 ${port} 已经被另一个程序占用`)
      expect(run.err()).toContain('--port 4323')
      expect(run.err()).not.toContain('    at ')
    } finally {
      await new Promise((resolve) => holder.close(resolve))
    }
  })

  // Closing a console window reaches a Node process on Windows as SIGHUP; here a real one stands in for it.
  it.skipIf(process.platform === 'win32')(
    'stops cleanly when its terminal goes away (SIGHUP)',
    async () => {
      directory = await mkdtemp(join(tmpdir(), 'mindlink-hangup-'))
      const run = serve(0)
      // The moment it says it is ready, as a launcher that reads that line may: stopping is in hand by then.
      let sent = false
      run.child.stdout.on('data', () => {
        if (!sent && run.out().includes('打开：')) {
          sent = true
          run.child.kill('SIGHUP')
        }
      })
      expect(await run.exited).toBe(0)
      expect(sent).toBe(true)
    },
  )
})
