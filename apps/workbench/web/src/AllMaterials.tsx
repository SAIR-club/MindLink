import { useEffect, useRef, useState } from 'react'
import { api, type MaterialSummary, type Space } from './api.js'
import { materialSizeSummary } from './Materials.js'
import { messageOf } from './turnLinks.js'

interface SpaceMaterials {
  readonly space: Space
  readonly materials: readonly MaterialSummary[]
}

/**
 * Cross-space index of all uploaded materials grouped by open space, with space filter and keyword search.
 */
export function AllMaterialsPage(props: {
  spaces: readonly Space[]
  onOpenSpaceMaterials: (spaceId: string, materialId?: string) => void
}) {
  const { spaces } = props
  const [groups, setGroups] = useState<readonly SpaceMaterials[]>()
  const [spaceFilter, setSpaceFilter] = useState('')
  const [query, setQuery] = useState('')
  const [problem, setProblem] = useState<string>()

  const openSpacesRef = useRef<readonly Space[]>([])
  openSpacesRef.current = spaces.filter((space) => !space.archived)
  const openSpacesKey = openSpacesRef.current
    .map((space) => `${space.id}\0${space.name}`)
    .join('\n')

  useEffect(() => {
    const open = openSpacesRef.current
    if (open.length === 0) {
      setGroups([])
      return undefined
    }
    let active = true
    setProblem(undefined)
    Promise.all(
      open.map(async (space): Promise<SpaceMaterials> => {
        const reply = await api.materials(space.id)
        return { space, materials: reply.materials }
      }),
    )
      .then((loaded) => {
        if (active) setGroups(loaded)
      })
      .catch((error: unknown) => {
        if (active) setProblem(messageOf(error))
      })
    return () => {
      active = false
    }
  }, [openSpacesKey])

  const totalMaterials = (groups ?? []).reduce((sum, group) => sum + group.materials.length, 0)
  const words = query.trim().toLowerCase()
  const visibleGroups = (groups ?? [])
    .filter((group) => spaceFilter === '' || group.space.id === spaceFilter)
    .map((group) => ({
      space: group.space,
      materials:
        words === ''
          ? group.materials
          : group.materials.filter((material) =>
              `${group.space.name} ${material.title} ${material.fileName ?? ''}`
                .toLowerCase()
                .includes(words),
            ),
    }))
    .filter((group) => (words === '' ? true : group.materials.length > 0))

  return (
    <div className="page connect">
      <h2 className="space-title">所有材料</h2>
      <p className="hint page-hint">
        按学习空间查看与筛选你上传的全部材料。点击任意材料即可进入对应空间并打开原文对照。
      </p>
      {problem !== undefined && (
        <p className="banner banner-error" role="alert">
          {problem}
        </p>
      )}
      <section className="panel">
        <div className="filters conversation-filters">
          <input
            aria-label="按名称或空间搜索材料"
            placeholder="按文件名或空间名找"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <select
            aria-label="按空间筛选"
            value={spaceFilter}
            onChange={(event) => setSpaceFilter(event.target.value)}
          >
            <option value="">{`全部空间（${totalMaterials}）`}</option>
            {(groups ?? []).map((group) => (
              <option key={group.space.id} value={group.space.id}>
                {`${group.space.name}（${group.materials.length}）`}
              </option>
            ))}
          </select>
        </div>

        {groups === undefined ? (
          <p className="hint">正在读取…</p>
        ) : groups.length === 0 ? (
          <p className="hint">还没有未归档的学习空间。先在左侧新建一个空间。</p>
        ) : visibleGroups.length === 0 ? (
          <p className="hint">没有符合条件的材料。</p>
        ) : (
          <div className="all-materials-groups">
            {visibleGroups.map((group) => (
              <section key={group.space.id} className="all-materials-group">
                <div className="all-materials-head">
                  <h3>{group.space.name}</h3>
                  <button
                    type="button"
                    className="link"
                    onClick={() => props.onOpenSpaceMaterials(group.space.id)}
                  >
                    {`管理材料（${group.materials.length}）`}
                  </button>
                </div>
                {group.materials.length === 0 ? (
                  <p className="hint">这个空间还没有材料。</p>
                ) : (
                  <ul className="agents">
                    {group.materials.map((material) => (
                      <li key={material.id} className="agent">
                        <div className="agent-head">
                          <div className="agent-name">
                            <button
                              type="button"
                              className="link conversation-title"
                              onClick={() =>
                                props.onOpenSpaceMaterials(group.space.id, material.id)
                              }
                            >
                              {material.title}
                            </button>
                          </div>
                        </div>
                        <p className="hint agent-used">{materialSizeSummary(material)}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
