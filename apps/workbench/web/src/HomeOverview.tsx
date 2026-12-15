import { useEffect, useRef, useState } from 'react'
import {
  api,
  type ModelInfo,
  type Plan,
  type Space,
  type Status,
  type Understanding,
} from './api.js'
import type { Place } from './routes.js'
import { messageOf } from './turnLinks.js'

interface SpaceSnapshot {
  readonly space: Space
  readonly materials: number
  readonly understanding: Understanding
  readonly plans: readonly Plan[]
  readonly status: Status
}

interface Recommendation {
  readonly id: string
  readonly label: string
  readonly detail: string
  readonly to: Place
}

const isHeld = (node: Understanding['nodes'][number]): boolean =>
  node.revisedTo === undefined && !node.withdrawn

/**
 * Cross-space home overview shown at `#/` once at least one space exists: today's totals,
 * prioritized next steps across spaces, and quick entry into each open space.
 */
export function HomeOverview(props: {
  spaces: readonly Space[]
  currentSpaceId: string | undefined
  model: ModelInfo | undefined
  version: number
  onOpen: (place: Place) => void
}) {
  const { spaces, version } = props
  const [snapshots, setSnapshots] = useState<readonly SpaceSnapshot[]>()
  const [failure, setFailure] = useState<string>()

  const openSpacesRef = useRef<readonly Space[]>([])
  openSpacesRef.current = spaces.filter((space) => !space.archived)
  const openSpacesKey = openSpacesRef.current
    .map((space) => `${space.id}\0${space.name}`)
    .join('\n')

  useEffect(() => {
    const open = openSpacesRef.current
    if (open.length === 0) {
      setSnapshots([])
      return undefined
    }
    let active = true
    setFailure(undefined)
    Promise.all(
      open.map(async (space): Promise<SpaceSnapshot> => {
        const [materials, understanding, plans, status] = await Promise.all([
          api.materials(space.id),
          api.understanding(space.id),
          api.plans(space.id),
          api.status(space.id),
        ])
        return {
          space,
          materials: materials.materials.length,
          understanding,
          plans: plans.plans,
          status,
        }
      }),
    )
      .then((loaded) => {
        if (active) setSnapshots(loaded)
      })
      .catch((error: unknown) => {
        if (active) setFailure(messageOf(error))
      })
    return () => {
      active = false
    }
  }, [openSpacesKey, version])

  if (failure !== undefined) {
    return (
      <div className="page home-overview">
        <p className="banner banner-error" role="alert">
          {failure}
        </p>
      </div>
    )
  }

  if (snapshots === undefined) {
    return (
      <div className="page home-overview home-loading" aria-busy="true">
        <p className="visually-hidden" role="status">
          正在整理各空间概览…
        </p>
        <h2 className="space-title skeleton-line skeleton-title" aria-hidden="true" />
        <p className="hint page-hint skeleton-line skeleton-hint" aria-hidden="true" />
        <section className="overview-stats" aria-hidden="true">
          {[0, 1, 2, 3].map((card) => (
            <div className="overview-stat" key={card}>
              <span className="skeleton-line skeleton-label" />
              <strong className="skeleton-line skeleton-value" />
            </div>
          ))}
        </section>
        <section className="panel" aria-hidden="true">
          <h3 className="skeleton-line skeleton-heading" />
          <div className="skeleton-line skeleton-card" />
          <div className="skeleton-line skeleton-card" />
        </section>
        <section className="panel" aria-hidden="true">
          <h3 className="skeleton-line skeleton-heading" />
          <div className="skeleton-line skeleton-space" />
        </section>
      </div>
    )
  }

  const totalMaterials = snapshots.reduce((sum, item) => sum + item.materials, 0)
  const totalPending = snapshots.reduce((sum, item) => sum + item.understanding.pending.length, 0)
  const totalNodes = snapshots.reduce(
    (sum, item) => sum + item.understanding.nodes.filter(isHeld).length,
    0,
  )
  const totalMinutes = snapshots.reduce(
    (sum, item) =>
      sum +
      item.plans.reduce(
        (planSum, plan) =>
          planSum +
          plan.steps
            .filter((step) => step.status === 'done')
            .reduce((stepSum, step) => stepSum + step.minutes, 0),
        0,
      ),
    0,
  )

  const orderedSnapshots = [...snapshots].sort((left, right) => {
    if (left.space.id === props.currentSpaceId) return -1
    if (right.space.id === props.currentSpaceId) return 1
    return 0
  })

  const recommendations: Recommendation[] = []
  for (const item of orderedSnapshots) {
    if (item.understanding.pending.length > 0) {
      recommendations.push({
        id: `review:${item.space.id}`,
        label: `审阅「${item.space.name}」的 ${item.understanding.pending.length} 条待确认理解`,
        detail: '候选需要由你决定是否纳入理解网络。',
        to: { kind: 'review', space: item.space.id },
      })
    }
  }
  for (const item of orderedSnapshots) {
    const due = item.status.review.find((entry) => entry.due)
    if (due !== undefined) {
      recommendations.push({
        id: `due:${item.space.id}:${due.focus}`,
        label: `复习「${item.space.name}」：${due.focus}`,
        detail: due.reason,
        to: { kind: 'space', space: item.space.id },
      })
    }
  }
  for (const item of orderedSnapshots) {
    const activePlan =
      item.plans.find((plan) => plan.status === 'active') ??
      item.plans.find((plan) => plan.status !== 'done')
    if (activePlan !== undefined) {
      const remaining = activePlan.steps.filter((step) => step.status !== 'done').length
      recommendations.push({
        id: `plan:${activePlan.id}`,
        label: `继续「${activePlan.topic}」（${item.space.name}）`,
        detail: `还有 ${remaining} 步待完成。`,
        to: { kind: 'plan', space: item.space.id, plan: activePlan.id },
      })
    }
  }
  for (const item of orderedSnapshots) {
    if (item.materials === 0) {
      recommendations.push({
        id: `materials:${item.space.id}`,
        label: `为「${item.space.name}」上传学习材料`,
        detail: '回答和引用都会从空间中的材料出发。',
        to: { kind: 'materials', space: item.space.id },
      })
    }
  }
  for (const item of orderedSnapshots) {
    const heldCount = item.understanding.nodes.filter(isHeld).length
    if (heldCount > 0) {
      recommendations.push({
        id: `graph:${item.space.id}`,
        label: `梳理「${item.space.name}」的知识图谱`,
        detail: `已有 ${heldCount} 条确认理解可查看脉络与关系。`,
        to: { kind: 'understanding', space: item.space.id },
      })
    }
  }

  const shownRecommendations = recommendations.slice(0, 6)
  const modelName =
    props.model !== undefined && props.model.source !== 'none'
      ? (props.model.name ?? '已设置模型')
      : '未设置模型'

  return (
    <div className="page home-overview">
      <h2 className="space-title">所有空间概览</h2>
      <p className="hint page-hint">
        当前共 {snapshots.length} 个未归档空间，使用{modelName}
        。待确认的候选只有由你决定后才会写入图谱。
      </p>

      <section className="overview-stats" aria-label="今日统计">
        <div className="overview-stat">
          <span>已整理资料数</span>
          <strong data-stat="home-materials">{String(totalMaterials)}</strong>
        </div>
        <div className="overview-stat">
          <span>待确认候选</span>
          <strong data-stat="home-pending">{String(totalPending)}</strong>
        </div>
        <div className="overview-stat">
          <span>累计已学时长</span>
          <strong data-stat="home-minutes">{`${totalMinutes} 分钟`}</strong>
        </div>
        <div className="overview-stat">
          <span>已确认理解</span>
          <strong data-stat="home-nodes">{String(totalNodes)}</strong>
        </div>
      </section>

      <section className="panel" aria-labelledby="home-next-heading">
        <h3 id="home-next-heading">推荐下一步</h3>
        {shownRecommendations.length === 0 ? (
          <p className="hint">所有空间都没有待办，可以从下面任一空间开始新对话。</p>
        ) : (
          <ul className="home-actions">
            {shownRecommendations.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className="home-action-row"
                  onClick={() => props.onOpen(item.to)}
                >
                  <strong>{item.label}</strong>
                  <span className="hint">{item.detail}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel" aria-labelledby="home-spaces-heading">
        <h3 id="home-spaces-heading">学习空间</h3>
        {snapshots.length === 0 ? (
          <p className="hint">当前所有空间都已归档，可以从左侧新建或恢复一个空间。</p>
        ) : (
          <ul className="home-spaces">
            {orderedSnapshots.map((item) => {
              const heldCount = item.understanding.nodes.filter(isHeld).length
              const pendingCount = item.understanding.pending.length
              const activePlan = item.plans.find((plan) => plan.status === 'active')
              return (
                <li
                  key={item.space.id}
                  className="home-space-card"
                  data-current={item.space.id === props.currentSpaceId}
                >
                  <div className="home-space-head">
                    <strong>{item.space.name}</strong>
                    <span className="hint">
                      {`${item.materials} 份材料，${heldCount} 条已确认，${pendingCount} 条待确认`}
                      {activePlan === undefined ? '' : ` · 进行中：${activePlan.topic}`}
                    </span>
                  </div>
                  <div className="overview-links">
                    <button
                      type="button"
                      className="ui-button"
                      onClick={() => props.onOpen({ kind: 'space', space: item.space.id })}
                    >
                      进入概览
                    </button>
                    <button
                      type="button"
                      className="link"
                      onClick={() => props.onOpen({ kind: 'new', space: item.space.id })}
                    >
                      开始对话
                    </button>
                    {pendingCount > 0 && (
                      <button
                        type="button"
                        className="link"
                        onClick={() => props.onOpen({ kind: 'review', space: item.space.id })}
                      >
                        {`待确认（${pendingCount}）`}
                      </button>
                    )}
                    <button
                      type="button"
                      className="link"
                      onClick={() => props.onOpen({ kind: 'materials', space: item.space.id })}
                    >
                      材料
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </div>
  )
}
