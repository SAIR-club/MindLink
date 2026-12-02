import { useEffect, useMemo, useState, type KeyboardEvent } from 'react'
import {
  DEMO_EDGES,
  DEMO_NODES,
  DEMO_PEOPLE,
  DEMO_SPACES,
  demoNodesOf,
  type DemoNode,
  type DemoPerson,
} from './demo.js'

/**
 * The shared graph as it grew: one lane per space, time running left to right, each node placed on the day it was
 * first confirmed. A node's ring is split into the colours of everyone who confirmed or cited it, so several hands
 * show on one node; the arrows run from earlier understanding to what was built on it. Who said what is not a
 * legend to decode but a card: pointing at a node shows its people, their space and their words, and clicking pins
 * it. Hovering a person in the sign-in list brings their part of the network forward.
 */

const WIDTH = 820
const HEIGHT = 530
const LEFT = 128
const RIGHT = 796
const TOP = 26
const AXIS = 474
const RADIUS = 21

interface Placed {
  readonly node: DemoNode
  readonly people: readonly DemoPerson[]
  readonly x: number
  readonly y: number
}

const dayOf = (day: string): number => {
  const [month = 0, date = 0] = day.split('-').map(Number)
  return month * 31 + date
}

const spoken = (day: string): string => {
  const [month = '', date = ''] = day.split('-')
  return `${Number(month)}月${Number(date)}日`
}

/** A slice of the ring, from one angle to another, in degrees clockwise from the top. */
function arc(x: number, y: number, r: number, from: number, to: number): string {
  const point = (angle: number): string => {
    const radians = ((angle - 90) * Math.PI) / 180
    return `${(x + r * Math.cos(radians)).toFixed(2)} ${(y + r * Math.sin(radians)).toFixed(2)}`
  }
  return `M${point(from)} A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${point(to)}`
}

function layOut(): {
  readonly placed: readonly Placed[]
  readonly lanes: readonly { readonly space: string; readonly y: number; readonly top: number }[]
  readonly ticks: readonly { readonly x: number; readonly label: string }[]
} {
  const personOf = new Map(DEMO_PEOPLE.map((person) => [person.id, person]))
  const laneHeight = (AXIS - TOP - 10) / DEMO_SPACES.length
  const lanes = DEMO_SPACES.map((space, index) => ({
    space,
    top: TOP + index * laneHeight,
    y: TOP + index * laneHeight + laneHeight / 2,
  }))
  // Days in order, evenly spaced: what came before what matters here, and a few busy days in a row would otherwise
  // stack their nodes on one another. The axis still names the real dates.
  const unique = [...new Set(DEMO_NODES.map((node) => node.day))].sort(
    (a, b) => dayOf(a) - dayOf(b),
  )
  const xOf = (day: string): number =>
    LEFT + 36 + (unique.indexOf(day) / Math.max(1, unique.length - 1)) * (RIGHT - LEFT - 72)
  // Two nodes close together in one lane step up and down, so neither hides the other.
  const lastInLane = new Map<string, { x: number; flip: number }>()
  const placed = DEMO_NODES.map((node) => {
    const lane = lanes.find((each) => each.space === node.space) ?? lanes[0]!
    const x = xOf(node.day)
    const before = lastInLane.get(node.space)
    const flip = before !== undefined && x - before.x < 74 ? -before.flip || -1 : 0
    lastInLane.set(node.space, { x, flip })
    const people = [node.person, ...(node.also ?? [])].flatMap((id) => {
      const person = personOf.get(id)
      return person === undefined ? [] : [person]
    })
    return { node, people, x, y: lane.y + flip * 20 }
  })
  const picks = [
    0,
    Math.round((unique.length - 1) / 3),
    Math.round(((unique.length - 1) * 2) / 3),
    unique.length - 1,
  ]
  const ticks = [...new Set(picks)].map((index) => ({
    x: xOf(unique[index]!),
    label: spoken(unique[index]!),
  }))
  return { placed, lanes, ticks }
}

export function DemoGraph(props: {
  readonly activePerson?: string | undefined
  readonly compact?: boolean
  readonly onSelect?: (node: DemoNode) => void
}) {
  const [hovered, setHovered] = useState<string>()
  const [pinned, setPinned] = useState<string>()
  const { placed, lanes, ticks } = useMemo(layOut, [])
  const byId = useMemo(() => new Map(placed.map((each) => [each.node.id, each])), [placed])
  const activeIds = demoNodesOf(props.activePerson)
  const shown = hovered ?? pinned
  const card = shown === undefined ? undefined : byId.get(shown)

  // A pinned card closes with Escape, as a popover does.
  useEffect(() => {
    if (pinned === undefined) return undefined
    const close = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') setPinned(undefined)
    }
    document.addEventListener('keydown', close)
    return () => document.removeEventListener('keydown', close)
  }, [pinned])

  const neighbours = useMemo(() => {
    if (shown === undefined) return undefined
    const near = new Set<string>([shown])
    for (const edge of DEMO_EDGES) {
      if (edge.from === shown) near.add(edge.to)
      if (edge.to === shown) near.add(edge.from)
    }
    return near
  }, [shown])

  const lit = (id: string): boolean =>
    props.activePerson !== undefined
      ? activeIds.has(id)
      : neighbours === undefined || neighbours.has(id)

  const select = (node: DemoNode): void => {
    setPinned((now) => (now === node.id ? undefined : node.id))
    props.onSelect?.(node)
  }

  const key = (event: KeyboardEvent<SVGGElement>, node: DemoNode): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      select(node)
    }
  }

  return (
    <div className="demo-graph" data-compact={props.compact === true ? '' : undefined}>
      <div className="demo-graph-stage">
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          role="group"
          aria-label="共享知识图谱演示：四个空间里，几位参与者先后确认的理解，以及它们怎样连起来"
        >
          {/* Clicking the open ground lets a pinned card go. */}
          <rect
            className="demo-ground"
            width={WIDTH}
            height={HEIGHT}
            onClick={() => setPinned(undefined)}
          />
          {lanes.map((lane, index) => (
            <g key={lane.space} className="demo-lane">
              {index > 0 && (
                <line className="demo-lane-rule" x1={16} y1={lane.top} x2={RIGHT} y2={lane.top} />
              )}
              <rect
                className="demo-lane-tag"
                x={14}
                y={lane.y - 15}
                width={Math.max(64, Array.from(lane.space).length * 14 + 20)}
                height={30}
                rx={8}
              />
              <text className="demo-lane-name" x={24} y={lane.y + 5}>
                {lane.space}
              </text>
            </g>
          ))}
          <line className="demo-axis" x1={LEFT} y1={AXIS} x2={RIGHT + 8} y2={AXIS} />
          <path
            className="demo-axis-arrow"
            d={`M${RIGHT + 8} ${AXIS - 5} L${RIGHT + 16} ${AXIS} L${RIGHT + 8} ${AXIS + 5} z`}
          />
          {ticks.map((tick) => (
            <g key={tick.label}>
              <line className="demo-tick-rule" x1={tick.x} y1={TOP} x2={tick.x} y2={AXIS} />
              <circle className="demo-tick" cx={tick.x} cy={AXIS} r={4.5} />
              <text className="demo-tick-label" x={tick.x} y={AXIS + 26} textAnchor="middle">
                {tick.label}
              </text>
            </g>
          ))}
          {DEMO_EDGES.map((edge) => {
            const a = byId.get(edge.from)
            const b = byId.get(edge.to)
            if (a === undefined || b === undefined) return null
            // From the earlier understanding to what was built on it, in the colour of the later hand.
            const [from, to] = dayOf(a.node.day) <= dayOf(b.node.day) ? [a, b] : [b, a]
            const colour = to.people[0]?.color ?? '#8aa8a4'
            const angle = Math.atan2(to.y - from.y, to.x - from.x)
            const sx = from.x + Math.cos(angle) * (RADIUS + 3)
            const sy = from.y + Math.sin(angle) * (RADIUS + 3)
            const ex = to.x - Math.cos(angle) * (RADIUS + 5)
            const ey = to.y - Math.sin(angle) * (RADIUS + 5)
            const pull = Math.max(30, Math.abs(ex - sx) * 0.45)
            const end = Math.atan2(ey - sy, pull)
            const head = (offset: number): string =>
              `${(ex - Math.cos(end + offset) * 9).toFixed(1)} ${(ey - Math.sin(end + offset) * 9).toFixed(1)}`
            const on = lit(edge.from) && lit(edge.to)
            return (
              <g
                key={`${edge.from}-${edge.to}`}
                className={`demo-edge demo-edge-${edge.kind}`}
                style={{ color: colour }}
                data-dim={!on}
              >
                <path
                  d={`M${sx.toFixed(1)} ${sy.toFixed(1)} C${(sx + pull).toFixed(1)} ${sy.toFixed(1)} ${(ex - pull).toFixed(1)} ${ey.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`}
                />
                <path
                  className="demo-edge-head"
                  d={`M${ex.toFixed(1)} ${ey.toFixed(1)} L${head(0.45)} L${head(-0.45)} z`}
                />
              </g>
            )
          })}
          {placed.map(({ node, people, x, y }) => {
            const first = people[0]
            const share = 360 / Math.max(1, people.length)
            return (
              <g
                key={node.id}
                className="demo-node"
                role="button"
                tabIndex={0}
                aria-label={`${node.label}，${people.map((person) => person.name).join('、')}确认，来自${node.space}，${spoken(node.day)}`}
                aria-pressed={pinned === node.id}
                aria-describedby={shown === node.id ? 'demo-graph-card' : undefined}
                data-dim={!lit(node.id)}
                data-pinned={pinned === node.id}
                onClick={() => select(node)}
                onKeyDown={(event) => key(event, node)}
                onMouseEnter={() => setHovered(node.id)}
                onMouseLeave={() => setHovered(undefined)}
                onFocus={() => setHovered(node.id)}
                onBlur={() => setHovered(undefined)}
              >
                <circle className="demo-node-face" cx={x} cy={y} r={RADIUS} />
                {people.length === 1 ? (
                  <circle
                    className="demo-node-ring"
                    cx={x}
                    cy={y}
                    r={RADIUS}
                    style={{ stroke: first?.color }}
                  />
                ) : (
                  people.map((person, slice) => (
                    <path
                      key={person.id}
                      className="demo-node-ring"
                      d={arc(x, y, RADIUS, slice * share + 3, (slice + 1) * share - 3)}
                      style={{ stroke: person.color }}
                    />
                  ))
                )}
                <text
                  className="demo-node-initial"
                  x={x}
                  y={y + 4.5}
                  textAnchor="middle"
                  style={{ fill: first?.color }}
                >
                  {first?.name.slice(0, 1)}
                </text>
                <text className="demo-node-label" x={x} y={y + RADIUS + 17} textAnchor="middle">
                  {node.label}
                </text>
              </g>
            )
          })}
        </svg>
        {card !== undefined && (
          <div
            id="demo-graph-card"
            className="demo-graph-card"
            role="tooltip"
            data-below={card.y < 170}
            style={{
              left: `${Math.min(84, Math.max(16, (card.x / WIDTH) * 100))}%`,
              top: `${(card.y / HEIGHT) * 100}%`,
            }}
          >
            <strong>{card.node.label}</strong>
            <ul>
              {card.people.map((person, index) => (
                <li key={person.id}>
                  <i style={{ background: person.color }} />
                  <span>{person.name}</span>
                  <small>
                    {person.role}
                    {index === 0 ? ' · 首先确认' : ' · 引用了它'}
                  </small>
                </li>
              ))}
            </ul>
            <p>
              来自「{card.node.space}」· {spoken(card.node.day)}
            </p>
            <blockquote>“{card.node.words}”</blockquote>
          </div>
        )}
      </div>
      <p
        className="demo-graph-hint"
        aria-label="指向一个节点，看它是谁的理解；点一下可以固定。"
        title="指向一个节点，看它是谁的理解；点一下可以固定。"
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M5.2 2.8v5.1L3.9 7a1.1 1.1 0 0 0-1.4 1.6l3.1 3.9c.4.5 1 .8 1.7.8h2.2c1.5 0 2.7-1.2 2.7-2.7V8.2c0-.7-.6-1.3-1.3-1.3h-.9V5.5c0-.6-.5-1.1-1.1-1.1H8V2.8c0-.7-.6-1.3-1.4-1.3s-1.4.6-1.4 1.3Z"
            stroke="currentColor"
            strokeWidth="1.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </p>
    </div>
  )
}
