/**
 * Joins an existing understanding label with a candidate's text using a Chinese semicolon,
 * stripping trailing periods or semicolons from the first part so merging never produces "。；".
 */
export function mergeUnderstandingLabels(existing: string, incoming: string): string {
  const head = existing.trimEnd().replace(/[。；.;\s]+$/u, '')
  const tail = incoming.trimStart().replace(/^[；;\s]+/u, '')
  if (head === '') return tail
  if (tail === '') return existing.trim()
  return `${head}；${tail}`
}
