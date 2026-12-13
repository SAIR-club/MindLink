import { useMemo, type CSSProperties } from 'react'
import type { Outline, Session, Turn } from './api.js'
import { SummaryBlocks } from './SummaryBlocks.js'

/**
 * The right rail as a minimap and the line it maps. Across the top, the open line runs as a straight track with a
 * dot per topic; each branch drops below it from the topic where it began, in its own colour, and a branch that
 * handed its conclusion back curves up to the track again. Below, the same line in words: topics already passed
 * are ticked, the latest is the current one, and a branch's topics carry its colour.
 */

/** One colour per branch, in the order the branches began. */
const BRANCH_COLOURS = ['#3d9c8c', '#c48a35', '#9a6fd1', '#cf6479', '#4b9cc9']
const MAP_WIDTH = 320
const TRACK_Y = 40
const DROP_Y = 92

/** At most `count` characters, so a label fits the room between two dots. */
const shortened = (text: string, count: number): string => {
  const chars = Array.from(text)
  return chars.length <= count ? text : `${chars.slice(0, Math.max(1, count - 1)).join('')}…`
}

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

  /** Each branch's colour, by the order branches began on this line. */
  const colourOf = useMemo(() => {
    const found = new Map<string, string>()
    for (const row of rows) {
      if (row.kind !== 'branch') continue
      found.set(row.session.id, BRANCH_COLOURS[found.size % BRANCH_COLOURS.length]!)
    }
    return found
  }, [rows])

  const merged = useMemo(
    () => new Set((outline.merges ?? []).map((merge) => merge.branch)),
    [outline.merges],
  )

  /** The topics of the open line itself, in order; the latest is where the person is. */
  const trunk = useMemo(
    () =>
      rows.filter(
        (row): row is Extract<Row, { kind: 'topic' }> => row.kind === 'topic' && row.lane === 0,
      ),
    [rows],
  )
  const currentKey = trunk.at(-1)?.key

  const map = useMemo(() => {
    const span = MAP_WIDTH - 40
    const xOf = (index: number): number =>
      trunk.length <= 1 ? MAP_WIDTH / 2 : 20 + (index * span) / (trunk.length - 1)
    const dots = trunk.map((row, index) => ({ row, x: xOf(index) }))
    /** The trunk dot a moment belongs to: the last topic that came before it. */
    const before = (moment: number): number => {
      let found = 0
      trunk.forEach((row, index) => {
        if (row.at <= moment) found = index
      })
      return found
    }
    const after = (moment: number): number | undefined => {
      const index = trunk.findIndex((row) => row.at > moment)
      return index < 0 ? undefined : index
    }
    const fromSameDot = new Map<number, number>()
    const branches = rows
      .filter((row): row is Extract<Row, { kind: 'branch' }> => row.kind === 'branch')
      .map((row) => {
        const anchor = before(row.at)
        const nth = fromSameDot.get(anchor) ?? 0
        fromSameDot.set(anchor, nth + 1)
        const from = dots[anchor]?.x ?? MAP_WIDTH / 2
        const x = Math.min(MAP_WIDTH - 24, Math.max(24, from + 30 + nth * 46))
        const merge = rows.find(
          (other): other is Extract<Row, { kind: 'merge' }> =>
            other.kind === 'merge' && other.branch === row.session.id,
        )
        const back = merge === undefined ? undefined : after(merge.at)
        return {
          row,
          from,
          x,
          colour: colourOf.get(row.session.id) ?? BRANCH_COLOURS[0]!,
          merged: merged.has(row.session.id),
          to:
            back === undefined ? (merge === undefined ? undefined : MAP_WIDTH - 12) : dots[back]!.x,
        }
      })
    // Characters a label may take so neighbours never touch. An end label leans inwards over a whole gap while a
    // middle one spreads half each way, so with three or more dots each gap holds one and a half labels.
    const gap = trunk.length <= 1 ? span : span / (trunk.length - 1)
    const char = 11.5
    const room =
      trunk.length <= 1
        ? 14
        : trunk.length === 2
          ? Math.max(3, Math.floor((gap + 10) / (2 * char)))
          : Math.max(3, Math.floor((gap - 6) / (1.5 * char)))
    return { dots, branches, room, height: branches.length > 0 ? 132 : 64 }
  }, [rows, trunk, colourOf, merged])

  if (rows.length === 0) return <span className="git-empty" role="img" aria-label="还没有脉络" />

  return (
    <div className="line-graph">
      <svg
        className="line-map"
        viewBox={`0 0 ${MAP_WIDTH} ${map.height}`}
        role="group"
        aria-label={`对话缩略图：主线 ${trunk.length} 个话题，${map.branches.length} 条分支`}
      >
        {map.dots.length > 1 && (
          <line
            className="line-map-track"
            x1={map.dots[0]!.x}
            y1={TRACK_Y}
            x2={map.dots.at(-1)!.x}
            y2={TRACK_Y}
          />
        )}
        {map.branches.map((branch) => (
          <g key={branch.row.key} style={{ '--branch': branch.colour } as CSSProperties}>
            <path
              className="line-map-branch"
              d={`M${branch.from} ${TRACK_Y} C${branch.from} ${TRACK_Y + 30} ${branch.x} ${DROP_Y - 30} ${branch.x} ${DROP_Y}`}
            />
            {branch.to !== undefined && (
              <path
                className="line-map-branch"
                d={`M${branch.x} ${DROP_Y} C${branch.x} ${DROP_Y - 30} ${branch.to} ${TRACK_Y + 30} ${branch.to} ${TRACK_Y}`}
              />
            )}
          </g>
        ))}
        {map.dots.map(({ row, x }) => {
          const first = row.points[0]?.turn
          const here = row.key === currentKey
          return (
            <g
              key={row.key}
              className="line-map-stop"
              data-current={here}
              role="button"
              tabIndex={0}
              aria-label={`跳到话题「${row.topic.title}」`}
              onClick={() => onJump(current ?? '', first)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  onJump(current ?? '', first)
                }
              }}
            >
              <title>{row.topic.title}</title>
              {/* The first and last labels lean inwards, so they stay inside the map. */}
              <text
                x={x}
                y={TRACK_Y - 15}
                textAnchor={
                  map.dots.length <= 1
                    ? 'middle'
                    : row.key === map.dots[0]!.row.key
                      ? 'start'
                      : row.key === map.dots.at(-1)!.row.key
                        ? 'end'
                        : 'middle'
                }
                dx={
                  map.dots.length <= 1
                    ? 0
                    : row.key === map.dots[0]!.row.key
                      ? -8
                      : row.key === map.dots.at(-1)!.row.key
                        ? 8
                        : 0
                }
              >
                {shortened(row.topic.title, map.room)}
              </text>
              {here && <circle className="line-map-ring" cx={x} cy={TRACK_Y} r={9} />}
              <circle className="line-map-dot" cx={x} cy={TRACK_Y} r={here ? 5 : 4.5} />
            </g>
          )
        })}
        {map.branches.map((branch) => (
          <g
            key={`${branch.row.key}-stop`}
            className="line-map-stop line-map-branch-stop"
            style={{ '--branch': branch.colour } as CSSProperties}
            role="button"
            tabIndex={0}
            aria-label={`打开分支「${branch.row.session.title}」`}
            onClick={() => onOpenThread(branch.row.session.id)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                onOpenThread(branch.row.session.id)
              }
            }}
          >
            <title>{branch.row.session.title}</title>
            <circle className="line-map-dot" cx={branch.x} cy={DROP_Y} r={4.5} />
            <text x={branch.x} y={DROP_Y + 18} textAnchor="middle">
              {shortened(branch.row.session.title, 6)}
            </text>
            <g className="line-map-tag" data-merged={branch.merged}>
              <rect x={branch.x - 20} y={DROP_Y + 24} width={40} height={15} rx={7.5} />
              <text x={branch.x} y={DROP_Y + 35} textAnchor="middle">
                {branch.merged ? '已合并' : '进行中'}
              </text>
            </g>
          </g>
        ))}
      </svg>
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
              data-status={
                row.lane !== 0 ? 'branch' : row.key === currentKey ? 'current' : 'passed'
              }
              style={
                {
                  '--lane': row.lane,
                  '--branch': colourOf.get(row.branchId ?? '') ?? 'var(--accent)',
                } as CSSProperties
              }
            >
              <span className="line-dot" aria-hidden="true" />
              {row.key === currentKey && <span className="line-here">当前位置</span>}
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
              data-merged={merged.has(row.session.id)}
              style={
                {
                  '--lane': row.lane,
                  '--branch': colourOf.get(row.session.id) ?? 'var(--accent)',
                } as CSSProperties
              }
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
              <span className="line-status">
                {merged.has(row.session.id) ? '已合并' : '进行中'}
              </span>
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
