/** Which of the files a person picked, or the files of a folder they picked, become material, and under what title. */

const TAKEN = /\.(?:md|markdown|txt|pdf)$/iu
/** A drawing the Excalidraw plugin keeps as Markdown: its text is the drawing's data, not notes. */
const DRAWING = /\.excalidraw\.md$/iu

export interface Picked {
  readonly name: string
  /** The path under the picked folder, the folder's own name first; empty for a file picked on its own. */
  readonly webkitRelativePath: string
}

/**
 * The files worth reading, each titled by its path inside the picked folder (`第3章/注意力.md`) so the folder's
 * structure survives, in path order. Skips what is not text, Markdown or PDF (an Obsidian vault's pictures and
 * `.canvas` boards), an Excalidraw drawing, and anything under a dot folder or named with a dot (`.obsidian/`,
 * `.trash/`, `.DS_Store`), which is a tool's own and never the person's notes. Nothing skipped counts as refused.
 */
export function importable<T extends Picked>(
  files: Iterable<T>,
): readonly { readonly file: T; readonly title: string }[] {
  const taken: { file: T; title: string }[] = []
  for (const file of files) {
    const path = file.webkitRelativePath === '' ? [file.name] : file.webkitRelativePath.split('/')
    const inside = path.length > 1 ? path.slice(1) : path
    if (
      inside.some((part) => part.startsWith('.')) ||
      !TAKEN.test(file.name) ||
      DRAWING.test(file.name)
    )
      continue
    taken.push({ file, title: inside.join('/') })
  }
  return taken.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN', { numeric: true }))
}

/** From this many files on, a line of counts takes the place of one dot per file. */
export const COMPACT_FROM = 25

/**
 * Files read ahead while one is on its way. The service reads one file at a time whatever the page sends, so more
 * than one upload in flight saves nothing there and would let a short note overtake a long PDF and change the order
 * the folder arrives in; reading the next files meanwhile keeps the service busy without that.
 */
export const READ_AHEAD = 2

/**
 * How a converted file was read, said plainly: `已按 GBK 读取`. GB18030 is named GBK, the name Windows and most
 * editors give it; it reads every GBK file the same. A UTF-8 file with a few damaged bytes says how many places were
 * replaced: `有 2 处无法识别的字节已替换`.
 */
export function convertedLine(encoding: string | undefined, replaced?: number): string {
  const read =
    encoding === undefined ? [] : [`已按 ${encoding.startsWith('UTF-16') ? 'UTF-16' : 'GBK'} 读取`]
  const lost = replaced === undefined ? [] : [`有 ${replaced} 处无法识别的字节已替换`]
  return [...read, ...lost].join('，')
}

export type UploadState = 'waiting' | 'kept' | 'duplicate' | 'refused' | 'skipped'

export interface UploadTally {
  readonly total: number
  readonly kept: number
  readonly duplicate: number
  readonly refused: number
  /** Not sent because the person stopped the upload. */
  readonly skipped: number
}

export function tallyOf(states: Iterable<UploadState>): UploadTally {
  const tally = { total: 0, kept: 0, duplicate: 0, refused: 0, skipped: 0 }
  for (const state of states) {
    tally.total += 1
    if (state !== 'waiting') tally[state] += 1
  }
  return tally
}

/** One line for an upload of many files: `已加入 120 / 330，重复 4，未加入 2`, naming only what happened. */
export function progressLine(tally: UploadTally): string {
  return [
    `已加入 ${tally.kept} / ${tally.total}`,
    ...(tally.duplicate > 0 ? [`重复 ${tally.duplicate}`] : []),
    ...(tally.refused > 0 ? [`未加入 ${tally.refused}`] : []),
    ...(tally.skipped > 0 ? [`已停止，剩下 ${tally.skipped} 份没有上传`] : []),
  ].join('，')
}

/**
 * Sends `items` one after another, in order, reading up to `ahead` of the next ones while one is on its way. Before
 * each item it asks `stopped`, and sends nothing more once that is true. `send` gets the item's read still to await,
 * so a file that cannot be read fails where the caller decides whether it stops the rest. Returns how many were sent.
 */
export async function sendInOrder<T, R>(
  items: readonly T[],
  read: (item: T) => Promise<R>,
  send: (item: T, content: Promise<R>, index: number) => Promise<void>,
  options: { readonly ahead: number; readonly stopped: () => boolean },
): Promise<number> {
  const reads = new Map<number, Promise<R>>()
  let started = 0
  for (const [index, item] of items.entries()) {
    if (options.stopped()) return index
    for (; started < items.length && started <= index + options.ahead; started += 1) {
      const reading = read(items[started] as T)
      // Awaited in its turn; until then a failure must not count as unhandled.
      reading.catch(() => undefined)
      reads.set(started, reading)
    }
    const content = reads.get(index) as Promise<R>
    reads.delete(index)
    await send(item, content, index)
  }
  return items.length
}
