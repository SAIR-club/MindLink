/** Which of the files a person picked, or the files of a folder they picked, become material, and under what title. */

const TAKEN = /\.(?:md|markdown|txt|pdf)$/iu

export interface Picked {
  readonly name: string
  /** The path under the picked folder, the folder's own name first; empty for a file picked on its own. */
  readonly webkitRelativePath: string
}

/**
 * The files worth reading, each titled by its path inside the picked folder (`第3章/注意力.md`) so the folder's
 * structure survives, in path order. Skips what is not text, Markdown or PDF, and anything under a dot folder or named
 * with a dot (`.obsidian/`, `.trash/`, `.DS_Store`), which is a tool's own and never the person's notes.
 */
export function importable<T extends Picked>(
  files: Iterable<T>,
): readonly { readonly file: T; readonly title: string }[] {
  const taken: { file: T; title: string }[] = []
  for (const file of files) {
    const path = file.webkitRelativePath === '' ? [file.name] : file.webkitRelativePath.split('/')
    const inside = path.length > 1 ? path.slice(1) : path
    if (inside.some((part) => part.startsWith('.')) || !TAKEN.test(file.name)) continue
    taken.push({ file, title: inside.join('/') })
  }
  return taken.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN', { numeric: true }))
}
