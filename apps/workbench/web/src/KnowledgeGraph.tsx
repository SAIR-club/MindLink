import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react'

/**
 * What a person understands, drawn as territories: each section of a material is a soft region of its own colour,
 * holding the understanding learned from it as cards that say the whole sentence. Lines between cards say how one
 * bears on another, and may cross from one region into the next: a solid line supports, a dashed red line
 * contradicts, a dotted amber arrow was revised into.
 *
 * The layout is computed, not simulated, so the same understanding always gives the same picture. Wheel to zoom,
 * drag the background to pan, click a card to open it. Pointing at a card brings what it is tied to forward. The
 * structure view says all of the same in words, so the drawing is never the only way to reach anything.
 */

export type ItemState = 'held' | 'pending' | 'conflict' | 'challenged' | 'past'

export interface GraphItem {
  readonly id: string
  readonly label: string
  readonly state: ItemState
  /** `item` is an understanding; `topic` a section of a material; `material` the material itself. */
  readonly kind?: 'item' | 'topic' | 'material'
  /** Drawn stronger: it belongs to what is open, rather than standing beside it. */
  readonly focus?: boolean
  /** An item waiting on the person: opening it means deciding on it, not reading its page. */
  readonly pending?: boolean
}

export interface GraphEdge {
  readonly from: string
  readonly to: string
  /**
   * `supports`, `contradicts`, `evolves_to`, `forks_from`; `pending` for a relation still waiting on the person;
   * `belongs` from an item to the section it was learned from; `part` from a section to its material.
   */
  readonly type: string
}

interface Card {
  readonly item: GraphItem
  readonly lines: readonly string[]
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

interface Territory {
  readonly id: string
  readonly title: string
  readonly subtitle?: string
  readonly hue: string
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly path: string
  readonly cards: readonly Card[]
}

interface Relation {
  readonly type: string
  readonly from: Card
  readonly to: Card
}

const MIN_SCALE = 0.3
const MAX_SCALE = 3
const LABEL_STEP = 18
const PAD = 12
const GAP = 22
const HEADER = 50
const CARD_GAP = 10
const CARD_ONE = 38
const CARD_TWO = 56
const CARD_INSET = 14
const COLUMN_MIN = 270
/** Room on the right for the lines that bow out between cards of the same column. */
const BOW = 36
const ARROWED = new Set(['evolves_to', 'forks_from', 'forks'])
const STRUCTURAL = new Set(['belongs', 'part'])
/** Calm hues that hold up as a light tint on paper and on the dark canvas alike. */
const HUES = [
  '#5b7bd6',
  '#3d9c8c',
  '#c48a35',
  '#9a6fd1',
  '#cf6479',
  '#4b9cc9',
  '#8c9a3c',
  '#c26e4b',
]
const LOOSE = '\u0000loose'

const kindOf = (item: GraphItem): 'item' | 'topic' | 'material' => item.kind ?? 'item'

/** The same text always lands on the same small number. */
function hashOf(text: string): number {
  let hash = 2166136261
  for (const char of text) {
    hash ^= char.codePointAt(0) ?? 0
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function labelLines(label: string): readonly string[] {
  const chars = Array.from(label)
  const first = chars.slice(0, 16).join('')
  if (chars.length <= 16) return [first]
  return [first, chars.length > 32 ? `${chars.slice(16, 31).join('')}…` : chars.slice(16).join('')]
}

/**
 * A rounded region whose edge wanders a little, so territories read as places rather than boxes. Points go round a
 * squircle, each pushed in or out by a fixed amount for its territory, and are joined by a closed smooth curve.
 */
function blobPath(x: number, y: number, w: number, h: number, seed: number): string {
  const cx = x + w / 2
  const cy = y + h / 2
  const count = 18
  const points: { x: number; y: number }[] = []
  for (let index = 0; index < count; index += 1) {
    const angle = (index / count) * Math.PI * 2
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    // A squircle: flat sides, round corners.
    const sx = Math.sign(cos) * Math.abs(cos) ** 0.45
    const sy = Math.sign(sin) * Math.abs(sin) ** 0.45
    const wobble = ((hashOf(`${seed}:${index}`) % 1000) / 1000 - 0.5) * 12
    points.push({ x: cx + sx * (w / 2 + wobble), y: cy + sy * (h / 2 + wobble) })
  }
  let path = `M${points[0]!.x.toFixed(1)},${points[0]!.y.toFixed(1)}`
  for (let index = 0; index < count; index += 1) {
    const p0 = points[(index - 1 + count) % count]!
    const p1 = points[index]!
    const p2 = points[(index + 1) % count]!
    const p3 = points[(index + 2) % count]!
    const c1 = { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 }
    const c2 = { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 }
    path += ` C${c1.x.toFixed(1)},${c1.y.toFixed(1)} ${c2.x.toFixed(1)},${c2.y.toFixed(1)} ${p2.x.toFixed(1)},${p2.y.toFixed(1)}`
  }
  return `${path} Z`
}

/**
 * Sections become territories in the order they first appear; an understanding goes to the first section it was
 * learned from, and one learned from none gathers under 其他. Territories fill one column, or two when there is room,
 * each going under the shorter column so the drawing stays compact.
 */
function layOut(
  items: readonly GraphItem[],
  edges: readonly GraphEdge[],
  width: number,
): { territories: readonly Territory[]; height: number; width: number } {
  const byId = new Map(items.map((item) => [item.id, item]))
  const materialOf = new Map<string, string>()
  for (const edge of edges) {
    if (edge.type !== 'part') continue
    const material = byId.get(edge.to)
    if (material !== undefined) materialOf.set(edge.from, material.label)
  }
  const groups = new Map<string, GraphItem[]>()
  const placed = new Set<string>()
  for (const item of items) if (kindOf(item) === 'topic') groups.set(item.id, [])
  for (const edge of edges) {
    if (edge.type !== 'belongs' || placed.has(edge.from)) continue
    const item = byId.get(edge.from)
    const group = groups.get(edge.to)
    if (item === undefined || kindOf(item) !== 'item' || group === undefined) continue
    group.push(item)
    placed.add(item.id)
  }
  const loose = items.filter((item) => kindOf(item) === 'item' && !placed.has(item.id))
  if (loose.length > 0) groups.set(LOOSE, loose)

  const usable = Math.max(width, COLUMN_MIN + PAD * 2 + BOW)
  const columns = usable >= COLUMN_MIN * 2 + GAP + PAD * 2 + BOW ? 2 : 1
  const columnWidth = (usable - PAD * 2 - BOW - GAP * (columns - 1)) / columns
  const bottoms = Array.from({ length: columns }, () => PAD)
  const territories: Territory[] = []
  for (const [id, members] of groups) {
    if (members.length === 0) continue
    const topic = byId.get(id)
    const title = topic?.label ?? '其他'
    const column = bottoms.indexOf(Math.min(...bottoms))
    const x = PAD + column * (columnWidth + GAP)
    const y = bottoms[column]!
    let cursor = y + HEADER
    const cards = members.map((item) => {
      const lines = labelLines(item.label)
      const h = lines.length > 1 ? CARD_TWO : CARD_ONE
      const card = { item, lines, x: x + CARD_INSET, y: cursor, w: columnWidth - CARD_INSET * 2, h }
      cursor += h + CARD_GAP
      return card
    })
    const h = cursor - y + CARD_INSET - CARD_GAP
    const seed = hashOf(id)
    const subtitle = topic === undefined ? undefined : materialOf.get(id)
    territories.push({
      id,
      title,
      ...(subtitle === undefined ? {} : { subtitle }),
      hue: HUES[seed % HUES.length]!,
      x,
      y,
      w: columnWidth,
      h,
      path: blobPath(x, y, columnWidth, h, seed),
      cards,
    })
    bottoms[column] = y + h + GAP
  }
  return { territories, height: Math.max(...bottoms) - GAP + PAD, width: usable }
}

/**
 * From one card to another. Cards side by side are joined edge to edge; cards in the same column by a bow out to
 * the right, so the line never runs through the cards between them.
 */
function relationPath(from: Card, to: Card, bend: number): string {
  const fy = from.y + from.h / 2
  const ty = to.y + to.h / 2
  if (Math.abs(from.x - to.x) > from.w / 2) {
    const leftToRight = from.x < to.x
    const x1 = leftToRight ? from.x + from.w : from.x
    const x2 = leftToRight ? to.x : to.x + to.w
    const pull = Math.max(40, Math.abs(x2 - x1) / 2)
    return `M${x1},${fy} C${x1 + (leftToRight ? pull : -pull)},${fy} ${x2 + (leftToRight ? -pull : pull)},${ty} ${x2},${ty}`
  }
  const x = from.x + from.w
  const reach = 28 + Math.min(70, Math.abs(ty - fy) / 5) + bend
  return `M${x},${fy} C${x + reach},${fy} ${x + reach},${ty} ${to.x + to.w},${ty}`
}

const prefersReducedMotion = (): boolean =>
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true

const STATE_WORDS: Readonly<Record<ItemState, string>> = {
  held: '已确认',
  pending: '待确认',
  conflict: '有矛盾',
  challenged: '被质疑',
  past: '已放下',
}

export function KnowledgeGraph(props: {
  readonly items: readonly GraphItem[]
  readonly edges: readonly GraphEdge[]
  /** A fixed height, or none to fill the space it is given. */
  readonly height?: number
  readonly selected?: string | undefined
  readonly onSelect: (item: GraphItem) => void
}) {
  const { items, edges } = props
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 360, height: props.height ?? 320 })
  const { width, height } = size
  const [view, setView] = useState({ x: 0, y: 0, k: 1 })
  const [hovered, setHovered] = useState<string>()
  const [focused, setFocused] = useState<string>()
  const highlighted = hovered ?? focused
  /** Whether the person has panned or zoomed: from then on the drawing stays where they put it. */
  const touched = useRef(false)
  const easing = useRef(0)

  useEffect(() => {
    const element = box.current
    if (element === null) return undefined
    const measure = (): void =>
      setSize({
        width: Math.max(200, Math.round(element.clientWidth)),
        height: props.height ?? Math.max(240, Math.round(element.clientHeight)),
      })
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [props.height])

  const drawing = useMemo(() => layOut(items, edges, width), [items, edges, width])
  const { territories } = drawing
  /**
   * Given a height, the drawing grows to its cards rather than shrinking them out of reading: the page scrolls.
   * Filling a pane instead, it is framed whole, but never below a size that can still be read; the rest is a pan.
   */
  const canvasHeight =
    props.height === undefined ? height : Math.max(props.height, Math.ceil(drawing.height) + 8)
  const readable = props.height === undefined ? 0.7 : 1

  const { cards, relations } = useMemo(() => {
    const cards = new Map<string, Card>()
    for (const territory of territories) {
      for (const card of territory.cards) cards.set(card.item.id, card)
    }
    const relations: Relation[] = edges.flatMap((edge) => {
      if (STRUCTURAL.has(edge.type)) return []
      const from = cards.get(edge.from)
      const to = cards.get(edge.to)
      return from === undefined || to === undefined || from === to
        ? []
        : [{ type: edge.type, from, to }]
    })
    return { cards, relations }
  }, [territories, edges])

  /** Frames the whole drawing, top first, until the person has moved or zoomed it themselves. */
  const fit = (): void => {
    const k = Math.min(
      1,
      Math.max(readable, Math.min(width / drawing.width, (canvasHeight - 8) / drawing.height)),
    )
    setView({
      k,
      x: (width - drawing.width * k) / 2,
      // Top first: territories are read downwards, and a short drawing should not float in the middle of a pane.
      y: 4,
    })
  }
  const fitRef = useRef(fit)
  fitRef.current = fit
  useEffect(() => {
    if (!touched.current) fitRef.current()
  }, [drawing, width, canvasHeight])

  const zoomTo = (factor: number, clientX?: number, clientY?: number, smooth = false): void => {
    touched.current = true
    const rect = box.current?.getBoundingClientRect()
    const px = clientX === undefined ? width / 2 : clientX - (rect?.left ?? 0)
    const py = clientY === undefined ? canvasHeight / 2 : clientY - (rect?.top ?? 0)
    const from = view
    const k = Math.min(MAX_SCALE, Math.max(MIN_SCALE, from.k * factor))
    // The point under the pointer stays under it.
    const to = { k, x: px - ((px - from.x) / from.k) * k, y: py - ((py - from.y) / from.k) * k }
    cancelAnimationFrame(easing.current)
    if (!smooth || prefersReducedMotion()) {
      setView(to)
      return
    }
    const start = performance.now()
    const step = (now: number): void => {
      const t = Math.min(1, (now - start) / 180)
      const e = 1 - (1 - t) ** 3
      setView({
        k: from.k + (to.k - from.k) * e,
        x: from.x + (to.x - from.x) * e,
        y: from.y + (to.y - from.y) * e,
      })
      if (t < 1) easing.current = requestAnimationFrame(step)
    }
    easing.current = requestAnimationFrame(step)
  }

  const wheel = (event: ReactWheelEvent<SVGSVGElement>): void => {
    zoomTo(Math.exp(-event.deltaY * 0.0015), event.clientX, event.clientY)
  }

  // A wheel over the drawing zooms it instead of scrolling the pane under it.
  useEffect(() => {
    const element = box.current
    if (element === null) return undefined
    const hold = (event: globalThis.WheelEvent): void => event.preventDefault()
    element.addEventListener('wheel', hold, { passive: false })
    return () => element.removeEventListener('wheel', hold)
  }, [])

  const pan = (event: ReactPointerEvent<SVGRectElement>): void => {
    if (event.button !== 0) return
    touched.current = true
    const target = event.currentTarget
    target.setPointerCapture(event.pointerId)
    const from = { x: event.clientX, y: event.clientY, vx: view.x, vy: view.y }
    const move = (moved: PointerEvent): void => {
      setView((now) => ({
        ...now,
        x: from.vx + moved.clientX - from.x,
        y: from.vy + moved.clientY - from.y,
      }))
    }
    const stop = (): void => {
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', stop)
      target.removeEventListener('pointercancel', stop)
    }
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', stop)
    target.addEventListener('pointercancel', stop)
  }

  const near = useMemo(() => {
    if (highlighted === undefined) return undefined
    const lit = new Set([highlighted])
    for (const relation of relations) {
      if (relation.from.item.id === highlighted) lit.add(relation.to.item.id)
      if (relation.to.item.id === highlighted) lit.add(relation.from.item.id)
    }
    return lit
  }, [highlighted, relations])

  if (items.length === 0) return null
  const understood = items.filter((item) => kindOf(item) === 'item')
  const counts = understood.reduce<Record<ItemState, number>>(
    (sum, item) => ({ ...sum, [item.state]: sum[item.state] + 1 }),
    { held: 0, pending: 0, conflict: 0, challenged: 0, past: 0 },
  )
  const tooltip = items.find((item) => item.id === highlighted)?.label
  const chosen = props.selected === undefined ? undefined : cards.get(props.selected)
  return (
    <figure className="map knowledge-graph" data-fill={props.height === undefined}>
      <div
        className="graph-canvas"
        ref={box}
        style={props.height === undefined ? undefined : { height: canvasHeight }}
      >
        <svg
          width={width}
          height={canvasHeight}
          role="group"
          aria-label={`理解图谱：${understood.length} 条理解，${relations.length} 条关系，分在 ${territories.length} 个主题里。结构视图里有同样的内容。`}
          onWheel={wheel}
        >
          <defs>
            {(['evolves_to', 'forks_from'] as const).map((type) => (
              <marker
                key={type}
                id={`graph-arrow-${type}`}
                viewBox="0 0 8 8"
                refX="7"
                refY="4"
                markerWidth="7"
                markerHeight="7"
                orient="auto"
              >
                <path d="M0 0 L8 4 L0 8 z" className={`map-arrow map-arrow-${type}`} />
              </marker>
            ))}
          </defs>
          <rect className="graph-ground" width={width} height={canvasHeight} onPointerDown={pan} />
          <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
            {territories.map((territory) => (
              <g
                key={territory.id}
                className="map-territory"
                style={{ '--hue': territory.hue } as CSSProperties}
                data-dim={
                  near !== undefined && !territory.cards.some((card) => near.has(card.item.id))
                }
              >
                <path className="map-territory-shape" d={territory.path} />
                <text
                  className="map-territory-title"
                  x={territory.x + CARD_INSET}
                  y={territory.y + 32}
                >
                  {territory.title}
                </text>
                {territory.subtitle !== undefined && (
                  <text
                    className="map-territory-subtitle"
                    x={territory.x + territory.w - CARD_INSET}
                    y={territory.y + 31}
                    textAnchor="end"
                  >
                    {territory.subtitle.length > 14
                      ? `${territory.subtitle.slice(0, 13)}…`
                      : territory.subtitle}
                  </text>
                )}
              </g>
            ))}
            {relations.map((relation, index) => {
              const lit =
                near === undefined ||
                (near.has(relation.from.item.id) && near.has(relation.to.item.id))
              return (
                <path
                  key={`${relation.from.item.id}-${relation.type}-${relation.to.item.id}`}
                  className={`map-edge map-${relation.type}`}
                  data-dim={!lit}
                  data-lit={near !== undefined && lit}
                  d={relationPath(relation.from, relation.to, (index % 3) * 10)}
                  {...(ARROWED.has(relation.type)
                    ? {
                        markerEnd: `url(#graph-arrow-${relation.type === 'evolves_to' ? 'evolves_to' : 'forks_from'})`,
                      }
                    : {})}
                />
              )
            })}
            {territories.map((territory) =>
              territory.cards.map((card) => {
                const { item, lines } = card
                const lit = near === undefined || near.has(item.id)
                const dotX = card.x + 14
                const dotY = card.y + card.h / 2
                return (
                  <g
                    key={item.id}
                    className="map-node"
                    role="button"
                    aria-label={item.label}
                    tabIndex={0}
                    style={{ '--hue': territory.hue } as CSSProperties}
                    data-state={item.state}
                    data-dim={!lit}
                    data-hovered={highlighted === item.id}
                    data-selected={item.id === props.selected}
                    onClick={() => props.onSelect(item)}
                    onPointerEnter={() => setHovered(item.id)}
                    onPointerLeave={() => setHovered(undefined)}
                    onFocus={() => {
                      setHovered(undefined)
                      setFocused(item.id)
                    }}
                    onBlur={() => setFocused(undefined)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        props.onSelect(item)
                      }
                    }}
                  >
                    <rect
                      className="map-card"
                      x={card.x}
                      y={card.y}
                      width={card.w}
                      height={card.h}
                      rx={10}
                    />
                    <circle
                      className="map-dot"
                      cx={dotX}
                      cy={dotY}
                      r={5}
                      data-held={item.state !== 'past'}
                      data-conflict={item.state === 'conflict'}
                    />
                    <text x={card.x + 28} y={card.y + (lines.length > 1 ? 23 : 24)}>
                      {lines[0]}
                      {lines[1] !== undefined && (
                        <tspan x={card.x + 28} dy={LABEL_STEP}>
                          {lines[1]}
                        </tspan>
                      )}
                    </text>
                  </g>
                )
              }),
            )}
            {/* Marks beside a card sit outside its button, so the card says only its own words. */}
            {territories.map((territory) =>
              territory.cards
                .filter(
                  (card) => card.item.state === 'conflict' || card.item.state === 'challenged',
                )
                .map((card) => (
                  <g
                    key={`${card.item.id}-mark`}
                    className="map-mark"
                    data-state={card.item.state}
                    data-dim={near !== undefined && !near.has(card.item.id)}
                    aria-hidden="true"
                  >
                    <rect x={card.x + card.w - 54} y={card.y - 9} width={48} height={18} rx={9} />
                    <text x={card.x + card.w - 30} y={card.y + 4} textAnchor="middle">
                      {card.item.state === 'conflict' ? '待解决' : '被质疑'}
                    </text>
                  </g>
                )),
            )}
          </g>
        </svg>
        {chosen !== undefined && (
          <div
            className="graph-popover"
            data-state={chosen.item.state}
            style={{
              left: Math.min(width - 16, Math.max(16, view.x + (chosen.x + chosen.w / 2) * view.k)),
              top: Math.max(8, view.y + chosen.y * view.k - 10),
            }}
          >
            <span className="graph-popover-state">{STATE_WORDS[chosen.item.state]}</span>
            <span>{chosen.item.label}</span>
          </div>
        )}
        {tooltip !== undefined && (
          <div className="graph-tooltip" role="tooltip">
            {tooltip}
          </div>
        )}
        <div className="graph-tools">
          <button
            type="button"
            className="tool"
            aria-label="放大"
            onClick={() => zoomTo(1.3, undefined, undefined, true)}
          >
            +
          </button>
          <button
            type="button"
            className="tool"
            aria-label="缩小"
            onClick={() => zoomTo(1 / 1.3, undefined, undefined, true)}
          >
            −
          </button>
          <button
            type="button"
            className="tool"
            aria-label="全部显示"
            onClick={() => {
              touched.current = false
              fit()
            }}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none">
              <path
                d="M2.5 6V2.5H6M13.5 10v3.5H10M13.5 6V2.5H10M2.5 10v3.5H6"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>
      </div>
      <figcaption className="graph-legend">
        <span data-state="held">已确认 {counts.held}</span>
        {counts.pending > 0 && <span data-state="pending">待确认 {counts.pending}</span>}
        {counts.conflict > 0 && <span data-state="conflict">有矛盾 {counts.conflict}</span>}
        {counts.challenged > 0 && <span data-state="challenged">被质疑 {counts.challenged}</span>}
        {counts.past > 0 && <span data-state="past">已放下 {counts.past}</span>}
        <span className="graph-edges">
          <i className="edge-supports" />
          支持
          <i className="edge-contradicts" />
          矛盾
          <i className="edge-evolves" />
          修正
        </span>
      </figcaption>
    </figure>
  )
}
