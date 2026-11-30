import { useId, useMemo, useState, type KeyboardEvent } from 'react'
import { DEMO_EDGES, DEMO_NODES, DEMO_PEOPLE, demoNodesOf, type DemoNode } from './demo.js'

/**
 * The shared graph as a demonstration drawing: one quiet sketch of several people's understanding, where the line
 * weight and colour say whose hand put each node there. Hovering a person in the sign-in list pulls their nodes
 * forward. Clicking a node says where it came from.
 */
export function DemoGraph(props: {
  readonly activePerson?: string | undefined
  readonly compact?: boolean
  readonly onSelect?: (node: DemoNode) => void
}) {
  const patternId = useId().replace(/:/g, '')
  const [hovered, setHovered] = useState<string>()
  const [chosenId, setChosenId] = useState('embodied')
  const chosen = DEMO_NODES.find((node) => node.id === chosenId) ?? DEMO_NODES[0]
  const personOf = useMemo(() => new Map(DEMO_PEOPLE.map((person) => [person.id, person])), [])
  const activeIds = demoNodesOf(props.activePerson)
  const neighbourIds = useMemo(() => {
    if (hovered === undefined) return new Set<string>()
    const near = new Set<string>([hovered])
    for (const edge of DEMO_EDGES) {
      if (edge.from === hovered) near.add(edge.to)
      if (edge.to === hovered) near.add(edge.from)
    }
    return near
  }, [hovered])
  const select = (node: DemoNode): void => {
    setChosenId(node.id)
    props.onSelect?.(node)
  }

  const key = (event: KeyboardEvent<SVGGElement>, node: DemoNode): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      select(node)
    }
  }

  const pointOf = new Map(DEMO_NODES.map((node) => [node.id, node]))

  return (
    <div className="demo-graph" data-compact={props.compact === true ? '' : undefined}>
      <svg
        viewBox="0 0 820 530"
        role="img"
        aria-label="共享知识图谱演示：四位参与者共同确认的理解与它们的关系"
      >
        <defs>
          <pattern id={patternId} width="24" height="24" patternUnits="userSpaceOnUse">
            <circle cx="1.4" cy="1.4" r="1.1" fill="#d8ece8" />
          </pattern>
          <marker
            id={`${patternId}-arrow`}
            viewBox="0 0 8 8"
            refX="7"
            refY="4"
            markerWidth="5"
            markerHeight="5"
            orient="auto"
          >
            <path d="M0 0 L8 4 L0 8 z" fill="#8aa8a4" />
          </marker>
        </defs>
        <rect width="820" height="530" fill={`url(#${patternId})`} opacity="0.72" />
        {DEMO_EDGES.map((edge) => {
          const from = pointOf.get(edge.from)
          const to = pointOf.get(edge.to)
          if (from === undefined || to === undefined) return null
          const dx = to.x - from.x
          const dy = to.y - from.y
          const mx = (from.x + to.x) / 2 - dy * 0.09
          const my = (from.y + to.y) / 2 + dx * 0.09
          const touched =
            props.activePerson !== undefined
              ? activeIds.has(edge.from) || activeIds.has(edge.to)
              : hovered === undefined || edge.from === hovered || edge.to === hovered
          const dimmed =
            props.activePerson !== undefined ? !touched : hovered !== undefined && !touched
          return (
            <path
              key={`${edge.from}-${edge.to}`}
              d={`M${from.x},${from.y} Q${mx},${my} ${to.x},${to.y}`}
              className={`demo-edge demo-edge-${edge.kind}`}
              opacity={dimmed ? 0.16 : 1}
              markerEnd={edge.kind === 'evolves' ? `url(#${patternId}-arrow)` : undefined}
            />
          )
        })}
        {DEMO_NODES.map((node) => {
          const person = personOf.get(node.person)
          if (person === undefined) return null
          const isActive =
            props.activePerson === undefined
              ? hovered === undefined || neighbourIds.has(node.id)
              : activeIds.has(node.id)
          const dimmed =
            props.activePerson !== undefined
              ? !activeIds.has(node.id)
              : hovered !== undefined && !neighbourIds.has(node.id)
          return (
            <g
              key={node.id}
              className="demo-node"
              role="button"
              tabIndex={0}
              aria-label={`${node.label}，由${person.name}确认，来自${node.space}`}
              aria-pressed={chosenId === node.id}
              data-active={isActive ? '' : undefined}
              opacity={dimmed ? 0.34 : 1}
              onClick={() => select(node)}
              onKeyDown={(event) => key(event, node)}
              onMouseEnter={() => setHovered(node.id)}
              onMouseLeave={() => setHovered(undefined)}
            >
              <circle
                cx={node.x}
                cy={node.y}
                r={node.size}
                fill={person.soft}
                stroke={person.color}
                strokeWidth={chosenId === node.id ? 2.4 : 1.4}
              />
              <text
                className="demo-node-initial"
                x={node.x}
                y={node.y + 4}
                textAnchor="middle"
                fill={person.color}
              >
                {person.name.slice(0, 1)}
              </text>
              <text
                className="demo-node-label"
                x={node.x}
                y={node.y + node.size + 18}
                textAnchor="middle"
              >
                {node.label}
              </text>
            </g>
          )
        })}
      </svg>
      <div className="demo-graph-foot" aria-live="polite">
        <div className="demo-graph-legend" aria-hidden="true">
          {DEMO_PEOPLE.map((person) => (
            <span key={person.id}>
              <i style={{ background: person.color }} />
              {person.name}
            </span>
          ))}
        </div>
        {chosen !== undefined && (
          <p className="demo-graph-note">
            <strong>{chosen.label}</strong>
            <span>
              {personOf.get(chosen.person)?.name} · {chosen.space} · 已共享
            </span>
            <em>“{personOf.get(chosen.person)?.quote}”</em>
          </p>
        )}
      </div>
    </div>
  )
}
