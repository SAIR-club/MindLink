/**
 * Models often write TeX as \(…\) and \[…\], which remark-math does not read.
 * Rewrites them as $…$ and $$…$$, leaving fenced code and code spans alone.
 */
export const texDelimiters = (text: string): string =>
  text
    .split(/(^(?:```|~~~)[^\n]*\n[\s\S]*?(?:^(?:```|~~~)[^\n]*$|(?![\s\S])))/m)
    .map((part, index) => (index % 2 === 1 ? part : outsideFences(part)))
    .join('')

const outsideFences = (part: string): string =>
  part
    .split(/(`+[^`\n]*`+)/)
    .map((piece, index) => (index % 2 === 1 ? piece : rewrite(piece)))
    .join('')

const rewrite = (piece: string): string =>
  piece
    // A display formula alone on its lines stays a block, at the same indent.
    .replace(
      /^([ \t]*)\\\[([\s\S]*?)\\\][ \t]*$/gm,
      (_whole, indent: string, body: string) => `${indent}$$\n${indent}${body.trim()}\n${indent}$$`,
    )
    .replace(/(?<!\\)\\\[([\s\S]*?)\\\]/g, (_whole, body: string) => `$$${body.trim()}$$`)
    .replace(/(?<!\\)\\\(([\s\S]*?)\\\)/g, (_whole, body: string) => `$${body.trim()}$`)
