import { useEffect, useMemo, useRef, type CSSProperties } from 'react'
import type { Outline, Session, Turn } from './api.js'
import { SummaryBlocks } from './SummaryBlocks.js'

/**
 * The right rail as a git graph. The open line is the trunk; branches leave it at the turn where they began, and
 * a merge returns to that trunk. Topic nodes hang on the trunk, so the reader can see which discussion belongs to
 * which line without reading a second tree.
 */

interface LineGraphProps {
  readonly outline: Outline
  readonly sessions: readonly Session[]
  readonly turns: readonly Turn[]
  readonly current: string | undefined
  readonly onJump: (thread: string, turn: string | undefined) => void
  readonly onOpenThread: (thread: string) => void
}

type Row =
  | {
      readonly key: string
      readonly kind: 'anchor'
      readonly lane: number
      readonly at: number
      readonly turn: string
    }
  | {
      readonly key: string
      readonly kind: 'topic'
      readonly topic: Outline['topics'][number]
      readonly points: readonly { readonly text: string; readonly turn: string }[]
      readonly showGist: boolean
      /** The branch row above already carries this title, so the topic does not repeat it. */
      readonly named: boolean
      readonly lane: number
      readonly at: number
      readonly branchId?: string
    }
  | {
      readonly key: string
      readonly kind: 'branch'
      readonly session: Session
      readonly lane: number
      readonly at: number
      readonly from: string
    }
  | {
      readonly key: string
      readonly kind: 'merge'
      readonly merge: NonNullable<Outline['merges']>[number]
      readonly lane: number
      readonly at: number
      readonly branch: string
    }

function grams(text: string): ReadonlySet<string> {
  const clean = text.replace(/[^\p{L}\p{N}]/gu, '')
  const found = new Set<string>()
  for (let index = 0; index + 1 < clean.length; index += 1) found.add(clean.slice(index, index + 2))
  return found
}

/** The gist and a point that say the same thing should appear once. */
function repeats(left: string, right: string): boolean {
  const a = grams(left)
  const b = grams(right)
  if (a.size === 0 || b.size === 0) return false
  let shared = 0
  for (const gram of a) if (b.has(gram)) shared += 1
  return shared / Math.min(a.size, b.size) >= 0.58
}

function uniquePoints(
  points: readonly { readonly text: string; readonly turn: string }[],
): readonly { readonly text: string; readonly turn: string }[] {
  const kept: { readonly text: string; readonly turn: string }[] = []
  for (const point of points) {
    if (kept.some((other) => repeats(other.text, point.text))) continue
    kept.push(point)
  }
  return kept
}

function sameLine(left: string, right: string): boolean {
  const a = left.replace(/[^\p{L}\p{N}]/gu, '')
  const b = right.replace(/[^\p{L}\p{N}]/gu, '')
  if (a === '' || b === '') return false
  if (a.includes(b) || b.includes(a)) return true
  const one = grams(left)
  const two = grams(right)
  let shared = 0
  for (const gram of one) if (two.has(gram)) shared += 1
  return shared / Math.min(one.size, two.size) >= 0.4
}

export function LineGraph({
  outline,
  sessions,
  turns,
  current,
  onJump,
  onOpenThread,
}: LineGraphProps) {
  const box = useRef<HTMLDivElement>(null)
  const rails = useRef<SVGSVGElement>(null)
  const indexOf = useMemo(() => new Map(turns.map((turn, index) => [turn.id, index])), [turns])
  const at = (turn: string | undefined): number =>
    indexOf.get(turn ?? '') ?? Number.MAX_SAFE_INTEGER

  const rows = useMemo<readonly Row[]>(() => {
    const children = sessions.filter((session) => session.parent?.thread === current)
    const branchFor = (topic: Outline['topics'][number]): Session | undefined =>
      children.find((session) => sameLine(session.title, topic.title))

    const listed: Row[] = []
    const counters = new Map<string, number>()
    for (const topic of outline.topics) {
      const points = uniquePoints(
        topic.points.filter((point) => !repeats(topic.title, point.text)),
      ).slice(0, 3)
      if (points.length === 0) continue
      const showGist =
        topic.gist.trim() !== '' &&
        !repeats(topic.title, topic.gist) &&
        !points.some((point) => repeats(topic.gist, point.text))
      const branch = branchFor(topic)
      const firstOnBranch =
        branch !== undefined &&
        (counters.get(branch.id) ?? 0) === 0 &&
        repeats(branch.title, topic.title)
      const sort =
        branch === undefined
          ? Math.min(...points.map((point) => at(point.turn)))
          : at(branch.parent?.turn) + 1 + (counters.get(branch.id) ?? 0) * 0.01
      if (branch !== undefined) counters.set(branch.id, (counters.get(branch.id) ?? 0) + 1)
      listed.push({
        key: topic.id,
        kind: 'topic',
        topic,
        points,
        showGist,
        named: firstOnBranch,
        lane: branch === undefined ? 0 : 1,
        at: sort,
        ...(branch === undefined ? {} : { branchId: branch.id }),
      })
    }
    // Every branch gets its own invisible trunk point. The curve starts there, never at whichever topic happened
    // to mention the same turn, so all branches share one exact anchor on the main line.
    const anchored = new Set<string>()
    for (const session of children) {
      const turn = session.parent?.turn ?? ''
      if (turn !== '' && !anchored.has(turn)) {
        anchored.add(turn)
        listed.push({ key: `anchor-${turn}`, kind: 'anchor', lane: 0, at: at(turn), turn })
      }
    }
    for (const session of children) {
      listed.push({
        key: `branch-${session.id}`,
        kind: 'branch',
        session,
        lane: 1,
        at: at(session.parent?.turn) + 0.5,
        from: session.parent?.turn ?? '',
      })
    }
    for (const merge of outline.merges ?? []) {
      // A merge is the conclusion the branch handed back. It belongs after that branch's own content, so the
      // return curve leaves the end of the branch line instead of cutting across it.
      const lastOnBranch = listed
        .filter((row) => row.kind === 'topic' && row.branchId === merge.branch)
        .reduce((last, row) => Math.max(last, row.at), at(merge.anchor))
      listed.push({
        key: `merge-${merge.id}`,
        kind: 'merge',
        merge,
        lane: 0,
        at: lastOnBranch + 0.8,
        branch: merge.branch,
      })
    }
    return listed.sort((a, b) => a.at - b.at)
  }, [outline, sessions, current, turns])

  const sourceKeyOf = useMemo(() => {
    const found = new Map<string, string>()
    for (const row of rows) {
      if (row.kind !== 'topic') continue
      for (const point of row.points) found.set(point.turn, row.key)
    }
    return found
  }, [rows])

  useEffect(() => {
    const panel = box.current
    const svg = rails.current
    if (panel === null || svg === null) return
    const draw = (): void => {
      const svgBox = svg.getBoundingClientRect()
      const center = (key: string | undefined): { x: number; y: number } | undefined => {
        const dot = panel.querySelector<HTMLElement>(`[data-key="${key ?? ''}"] .line-dot`)
        if (dot === null) return undefined
        const rect = dot.getBoundingClientRect()
        return {
          x: rect.left + rect.width / 2 - svgBox.left,
          y: rect.top + rect.height / 2 - svgBox.top,
        }
      }
      const paths: { d: string; live: boolean }[] = []
      // Where each branch lane ends: below the branch's last topic, so the lane runs beside the content it holds.
      const laneEnds = new Map<string, { x: number; y: number }>()
      const trunk = rows.filter((row) => row.lane === 0)
      const first = center(trunk[0]?.key)
      const last = center(trunk[trunk.length - 1]?.key)
      if (first !== undefined && last !== undefined && first !== last) {
        paths.push({ d: `M${first.x} ${first.y} L${last.x} ${last.y}`, live: false })
      }
      for (const row of rows) {
        if (row.kind !== 'branch') continue
        const from = center(`anchor-${row.from}`) ?? center(sourceKeyOf.get(row.from))
        const to = center(row.key)
        if (from === undefined || to === undefined) continue
        paths.push({
          d: `M${from.x} ${from.y} C${from.x} ${from.y + 18} ${to.x} ${to.y - 16} ${to.x} ${to.y}`,
          live: false,
        })
        const line = rows.filter(
          (item) => item.kind === 'topic' && item.branchId === row.session.id,
        )
        const lastKey = line.at(-1)?.key
        const end = center(lastKey)
        if (end !== undefined && end.y > to.y) {
          const node = panel.querySelector<HTMLElement>(`[data-key="${lastKey ?? ''}"]`)
          const bottom =
            node === null ? end.y : node.getBoundingClientRect().bottom - svgBox.top - 3
          const laneEnd = { x: to.x, y: Math.max(end.y, bottom) }
          laneEnds.set(row.session.id, laneEnd)
          paths.push({ d: `M${to.x} ${to.y} L${laneEnd.x} ${laneEnd.y}`, live: false })
        } else {
          paths.push({ d: `M${to.x} ${to.y} L${to.x} ${to.y + 20}`, live: true })
        }
      }
      for (const row of rows) {
        if (row.kind !== 'merge') continue
        const own = rows.filter((item) => item.kind === 'topic' && item.branchId === row.branch)
        const from =
          laneEnds.get(row.branch) ?? center(own.at(-1)?.key) ?? center(`branch-${row.branch}`)
        const to = center(row.key)
        if (from === undefined || to === undefined) continue
        paths.push({
          d: `M${from.x} ${from.y} C${from.x} ${from.y + 18} ${to.x} ${to.y - 16} ${to.x} ${to.y}`,
          live: true,
        })
      }
      svg.replaceChildren(
        ...paths.map(({ d, live }) => {
          const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
          path.setAttribute('d', d)
          path.setAttribute('class', live ? 'line-rail live' : 'line-rail')
          return path
        }),
      )
      svg.setAttribute('width', String(panel.clientWidth))
      svg.setAttribute('height', String(panel.offsetHeight))
    }
    draw()
    const observer = new ResizeObserver(draw)
    observer.observe(panel)
    return () => observer.disconnect()
  }, [rows, sourceKeyOf])

  /** Where the person is: the latest topic on the open line, marked by its dot alone. */
  const currentKey = rows.filter((row) => row.kind === 'topic' && row.lane === 0).at(-1)?.key

  if (rows.length === 0) return <span className="git-empty" role="img" aria-label="还没有脉络" />

  return (
    <div className="line-graph" ref={box}>
      <svg className="line-rails" ref={rails} aria-hidden="true" />
      <ol className="line-rows">
        {rows.map((row) =>
          row.kind === 'anchor' ? (
            <li
              key={row.key}
              data-key={row.key}
              data-lane={row.lane}
              className="line-node line-anchor"
              style={{ '--lane': row.lane } as CSSProperties}
            >
              <span className="line-dot" aria-hidden="true" />
            </li>
          ) : row.kind === 'topic' ? (
            <li
              key={row.key}
              data-key={row.key}
              data-lane={row.lane}
              className="line-node"
              data-current={row.key === currentKey || undefined}
              aria-current={row.key === currentKey ? 'location' : undefined}
              style={{ '--lane': row.lane } as CSSProperties}
            >
              <span className="line-dot" aria-hidden="true" />
              {!row.named && <h4>{row.topic.title}</h4>}
              {row.showGist && <p className="line-gist">{row.topic.gist}</p>}
              <ul className="line-points">
                {row.points.map((point) => (
                  <li key={`${row.key}-${point.turn}`}>
                    <button
                      type="button"
                      aria-label={`定位到「${point.text}」的原对话`}
                      onClick={() => onJump(current ?? '', point.turn)}
                    >
                      {point.text}
                    </button>
                  </li>
                ))}
              </ul>
              {row.topic.blocks !== undefined && <SummaryBlocks blocks={row.topic.blocks} />}
            </li>
          ) : row.kind === 'branch' ? (
            <li
              key={row.key}
              data-key={row.key}
              data-lane={row.lane}
              className="line-node line-branch"
              style={{ '--lane': row.lane } as CSSProperties}
            >
              <span className="line-dot" aria-hidden="true" />
              <button
                type="button"
                aria-label={`进入「${row.session.title}」`}
                onClick={() => onOpenThread(row.session.id)}
              >
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M4 13V8.5A2.5 2.5 0 0 1 6.5 6H13m-2.6-2.5L13 6l-2.6 2.5"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                {row.session.title}
              </button>
            </li>
          ) : (
            <li
              key={row.key}
              data-key={row.key}
              data-lane={row.lane}
              className="line-node line-merge"
              style={{ '--lane': row.lane } as CSSProperties}
            >
              <span className="line-dot" aria-hidden="true" />
              <button
                type="button"
                aria-label={`查看回流到主线的「${row.merge.summary}」`}
                onClick={() => onJump(current ?? '', row.merge.turn)}
              >
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M13 3V8.5A2.5 2.5 0 0 1 10.5 11H4m2.6-2.5L4 11l2.6 2.5"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                {row.merge.summary}
              </button>
            </li>
          ),
        )}
      </ol>
    </div>
  )
}
