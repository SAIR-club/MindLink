import { useMemo, useState, type ReactNode } from 'react'
import { BlockPanel } from './BlockPanel.js'
import { BranchIcon } from './BranchIcon.js'
import { InlineMarkdown, plainText } from './Markdown.js'
import type {
  BlockInfo,
  LayerInfo,
  Outline,
  Session,
  Turn,
  Understanding,
  WorkflowInfo,
} from './api.js'
import { KnowledgeGraph } from './KnowledgeGraph.js'
import { LineGraph } from './LineGraph.js'
import { branchLines, type LineChip } from './lines.js'
import { kept, keep } from './storage.js'
import { useLineSwipe, type LineMove } from './swipe.js'
import { pendingId, shownFor, stateOf, type Scope } from './UnderstandingView.js'

/**
 * The understanding layer, beside whatever page is open. It reads one record with the page: the lines of the
 * conversation, what waits for the person, and what they already hold. Every action here acts on that record —
 * switching a line opens that conversation, an item's words lead back to the turn they were said in, and asking
 * about an item seeds the next question. The graph is the same items seen from a distance.
 */

const RAIL_VIEW = 'workbench.rail-view'

function railViewWas(): 'thread' | 'graph' | 'blocks' {
  const saved = kept(RAIL_VIEW)
  return saved === 'graph' || saved === 'blocks' ? saved : 'thread'
}

function RailEmpty({ children }: { children: ReactNode }) {
  return (
    <div className="rail-empty">
      <span className="rail-empty-mark" aria-hidden="true" />
      <p>{children}</p>
    </div>
  )
}

interface RailProps {
  readonly understanding: Understanding
  readonly thread: string | undefined
  readonly turns: readonly Turn[]
  readonly sessions: readonly Session[]
  readonly guard: (work: () => Promise<unknown>) => void
  readonly onOpenNode: (node: string) => void
  readonly onOpenPending: () => void
  /** Whether the layer fills the page instead of sitting beside it. */
  readonly full: boolean
  readonly onToggleFull: () => void
  readonly onClose: () => void
  readonly onAskAbout: (label: string) => void
  readonly onJump: (thread: string, turn: string | undefined) => void
  readonly onOpenThread: (thread: string, move?: LineMove) => void
  readonly onTidy: () => Promise<void>
  readonly outline: Outline
  readonly layers: readonly LayerInfo[]
  readonly blocks: readonly BlockInfo[]
  readonly workflows: readonly WorkflowInfo[]
  readonly onSaveFlow: (title: string, blocks: readonly string[]) => Promise<void>
}

export function Rail(props: RailProps) {
  const { understanding, thread, turns } = props
  const [view, setView] = useState<'thread' | 'graph' | 'blocks'>(railViewWas)
  const [tidying, setTidying] = useState(false)
  // The line on show is the scope; the shelf already carries the rest of the space.
  const scope: Scope = thread === undefined ? 'space' : 'thread'
  const shown = useMemo(
    () => shownFor(understanding, scope, thread, turns),
    [understanding, scope, thread, turns],
  )
  const chips = useMemo(() => branchLines(props.sessions, thread), [props.sessions, thread])
  const activeIndex = chips.findIndex((chip) => chip.active)
  const swipe = useLineSwipe(chips, (id, move) => props.onOpenThread(id, move))
  const inScope = useMemo(
    () =>
      scope === 'thread' ? shown.nodes.filter((node) => shown.focus.has(node.nodeId)) : shown.nodes,
    [shown, scope],
  )
  const held = useMemo(
    () =>
      inScope
        .filter((node) => stateOf(node) !== 'past')
        .slice()
        .sort((a, b) => (a.origin?.at ?? 0) - (b.origin?.at ?? 0)),
    [inScope],
  )
  const past = useMemo(() => inScope.filter((node) => stateOf(node) === 'past'), [inScope])
  const choose = (next: 'thread' | 'graph' | 'blocks'): void => {
    setView(next)
    keep(RAIL_VIEW, next)
  }

  return (
    <aside className="rail" aria-label="理解层">
      <div className="rail-head">
        <button
          type="button"
          className="rail-full ui-icon-button"
          aria-label={props.full ? '退出全屏' : '全屏查看'}
          aria-pressed={props.full}
          title={props.full ? '退出全屏（Esc）' : '全屏查看'}
          onClick={props.onToggleFull}
        >
          {props.full ? (
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M9.5 6.5 13 3M13 3V6.5M13 3H9.5M6.5 9.5 3 13M3 13V9.5M3 13h3.5"
                stroke="currentColor"
                strokeWidth="1.3"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          ) : (
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M9.5 3H13v3.5M13 3 8.8 7.2M6.5 13H3V9.5M3 13l4.2-4.2"
                stroke="currentColor"
                strokeWidth="1.3"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          )}
        </button>
        <div className="segmented ui-segmented" role="group" aria-label="怎么看">
          <button
            type="button"
            className="plain"
            aria-pressed={view === 'thread'}
            onClick={() => choose('thread')}
          >
            脉络
          </button>
          <button
            type="button"
            className="plain"
            aria-pressed={view === 'graph'}
            onClick={() => choose('graph')}
          >
            图谱
          </button>
          <button
            type="button"
            className="plain"
            aria-pressed={view === 'blocks'}
            onClick={() => choose('blocks')}
          >
            积木
          </button>
        </div>
        {thread !== undefined && (
          <button
            type="button"
            className="tool icon ui-icon-button"
            aria-label="整理对话"
            title="整理对话"
            disabled={tidying}
            data-busy={tidying ? 'true' : undefined}
            onClick={() => {
              setTidying(true)
              props.guard(async () => {
                try {
                  await props.onTidy()
                } finally {
                  setTidying(false)
                }
              })
            }}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M8 1.5 9.4 5l3.6 1.4L9.4 7.8 8 11.3 6.6 7.8 3 6.4 6.6 5 8 1.5ZM12.5 10l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8Z"
                stroke="currentColor"
                strokeWidth="1.2"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        )}
        <button
          type="button"
          className="tool icon ui-icon-button"
          aria-label="收起理解层"
          title="收起理解层"
          onClick={props.onClose}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="m10 4-4 4 4 4"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </div>

      {chips.length > 1 && view !== 'blocks' && (
        <div className="rail-lines" role="group" aria-label="切换对话分支">
          {chips.map((chip, index) => (
            <LineButton
              key={chip.id}
              chip={chip}
              move={index < activeIndex ? 'previous' : 'next'}
              onOpen={props.onOpenThread}
            />
          ))}
        </div>
      )}

      <div className="rail-body" key={view} data-view={view} {...swipe}>
        <section className="rail-section rail-structure">
          {view === 'blocks' ? (
            <BlockPanel
              layers={props.layers}
              blocks={props.blocks}
              workflows={props.workflows}
              onSaveFlow={props.onSaveFlow}
            />
          ) : view === 'graph' ? (
            shown.items.length > 0 ? (
              <KnowledgeGraph
                items={shown.items}
                edges={shown.edges}
                onSelect={(item) => {
                  if (pendingId(item) !== undefined) props.onOpenPending()
                  else props.onOpenNode(item.id)
                }}
              />
            ) : (
              <RailEmpty>还没有理解。确认过的理解会出现在这里。</RailEmpty>
            )
          ) : props.outline.topics.length > 0 ? (
            <LineGraph
              outline={props.outline}
              sessions={props.sessions}
              turns={turns}
              current={thread}
              onJump={props.onJump}
              onOpenThread={props.onOpenThread}
            />
          ) : held.length > 0 ? (
            <ol className="rail-line-list">
              {held.map((node) => (
                <li key={node.nodeId}>
                  <span className="rail-line-dot" data-state={stateOf(node)} aria-hidden="true" />
                  <button
                    type="button"
                    aria-label={`定位到「${plainText(node.label)}」的原对话`}
                    onClick={() =>
                      props.onJump(node.origin?.thread ?? thread ?? '', node.origin?.turn)
                    }
                  >
                    <InlineMarkdown text={node.label} />
                  </button>
                </li>
              ))}
            </ol>
          ) : (
            <RailEmpty>这条对话还没有可看的脉络。先说几句，或去积木里选一个开始。</RailEmpty>
          )}
          {past.length > 0 && view === 'thread' && (
            <details className="rail-past">
              <summary aria-label={`${past.length} 条已修正或撤回`}>
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M3.2 8a4.8 4.8 0 1 0 1.5-3.5M3 2.3v3h3"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span>{past.length}</span>
              </summary>
              <ul>
                {past.map((node) => (
                  <li key={node.nodeId}>
                    <button
                      type="button"
                      className="link"
                      onClick={() => props.onOpenNode(node.nodeId)}
                    >
                      <InlineMarkdown text={node.label} />
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      </div>
    </aside>
  )
}

/** One conversation among the branches beside this one. Both directions use the same button. */
function LineButton({
  chip,
  move,
  onOpen,
}: {
  chip: LineChip
  move: LineMove
  onOpen: (thread: string, move?: LineMove) => void
}) {
  return (
    <button
      type="button"
      className="rail-line"
      aria-current={chip.active ? 'page' : undefined}
      data-parent={chip.parent === true ? 'true' : undefined}
      title={chip.label}
      onClick={() => {
        if (!chip.active) onOpen(chip.id, move)
      }}
    >
      <BranchIcon state={chip.state} size={13} />
      <span>{chip.label}</span>
    </button>
  )
}
