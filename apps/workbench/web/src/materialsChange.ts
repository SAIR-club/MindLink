/**
 * Counts the page's changes to materials (an upload, a replacement, a removal) for as long as the page is loaded. It
 * lives here, not in a component's state, so a component that mounts again cannot start it over and meet a list read
 * before a change it never saw. Small on purpose: the main bundle carries it, the 原文 column reads it.
 */
let revision = 0

/** The count of changes so far. */
export const materialsRevision = (): number => revision

/** The page changed the materials: anything read before is read again. Gives the new count. */
export function materialsChanged(): number {
  revision += 1
  return revision
}
