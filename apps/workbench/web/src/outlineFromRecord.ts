import type { Outline, Session, Turn, Understanding } from './api.js'

/**
 * The outline the record already contains, before any model call. The page shows this immediately; a model later
 * tightens the wording and adds content blocks in place. Nothing flashes from a different structure.
 */

function short(text: string, limit: number): string {
  const one = text.replace(/\s+/gu, ' ').trim()
  return one.length > limit ? `${one.slice(0, limit)}…` : one
}

export function outlineFromRecord(
  turns: readonly Turn[],
  sessions: readonly Session[],
  understanding: Understanding,
  thread: string | undefined,
): Outline {
  type Topic = Outline['topics'][number]
  const own = turns.filter((turn) => turn.inherited !== true)
  const topics: Topic[] = []
  const nodes = understanding.nodes.filter((node) => node.origin?.thread === thread)
  const branches = sessions.filter((session) => session.parent?.thread === thread)

  for (const [index, turn] of own.entries()) {
    if (turn.speaker !== 'learner') continue
    const answer = own.slice(index + 1).find((candidate) => candidate.speaker === 'agent')
    const ids = new Set([turn.id, ...(answer === undefined ? [] : [answer.id])])
    const points = nodes
      .filter((node) => node.origin?.turn !== undefined && ids.has(node.origin.turn))
      .map((node) => ({ text: node.label, turn: node.origin?.turn ?? turn.id }))
    if (points.length === 0 && answer !== undefined) {
      points.push({ text: short(answer.text, 60), turn: answer.id })
    }
    if (points.length === 0) continue
    const branch = branches.find((session) => session.parent?.turn === turn.id)
    topics.push({
      id: `local-${turn.id}`,
      title: short(turn.text, 24),
      gist: answer === undefined ? '' : short(answer.text, 60),
      points: points.slice(0, 4),
      ...(branch === undefined ? {} : { branch: { title: branch.title, turn: turn.id } }),
    })
  }
  return { topics: topics.slice(0, 6) }
}

/** Keeps model-written topics and appends any local topic the model did not cover. */
export function mergeOutlines(local: Outline, model: Outline): Outline {
  if (model.topics.length === 0) return local
  const covered = new Set(model.topics.flatMap((topic) => topic.points.map((point) => point.turn)))
  const extra = local.topics.filter(
    (topic) => topic.points.length > 0 && !topic.points.some((point) => covered.has(point.turn)),
  )
  return {
    ...model,
    topics: [...model.topics, ...extra],
    ...(model.branches === undefined && local.branches !== undefined
      ? { branches: local.branches }
      : {}),
    ...(model.merges === undefined && local.merges !== undefined ? { merges: local.merges } : {}),
  }
}
