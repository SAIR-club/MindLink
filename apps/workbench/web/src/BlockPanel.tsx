import { useMemo, useState } from 'react'
import type { BlockInfo, LayerInfo, WorkflowInfo } from './api.js'

/**
 * The learning blocks, grouped into layers. The layers come from the library, so a course can rename or regroup
 * them without changing the page; the panel simply shows what the service sends.
 */
export function BlockPanel(props: {
  readonly layers: readonly LayerInfo[]
  readonly blocks: readonly BlockInfo[]
  readonly workflows: readonly WorkflowInfo[]
}) {
  const [query, setQuery] = useState('')
  const wanted = query.trim()
  const blockOf = useMemo(
    () => new Map(props.blocks.map((block) => [block.id, block])),
    [props.blocks],
  )
  const shown = useMemo(() => {
    const matches = (block: BlockInfo): boolean =>
      wanted === '' || block.title.includes(wanted) || (block.description ?? '').includes(wanted)
    const groups = props.layers.map((layer) => ({
      layer,
      blocks: layer.blocks
        .map((id) => blockOf.get(id))
        .filter((block): block is BlockInfo => block !== undefined && matches(block)),
    }))
    return groups.filter((group) => group.blocks.length > 0)
  }, [blockOf, props.layers, wanted])
  const flows = props.workflows.filter(
    (flow) => wanted === '' || flow.title.includes(wanted) || flow.description.includes(wanted),
  )

  return (
    <div className="rail-section palette">
      <div className="palette-head">
        <h3>积木</h3>
        <span className="hint">{props.blocks.length} 个</span>
      </div>
      <input
        className="ui-input palette-search"
        type="search"
        value={query}
        placeholder="搜索积木或层"
        aria-label="搜索积木"
        onChange={(event) => setQuery(event.target.value)}
      />
      {shown.length === 0 && flows.length === 0 ? (
        <p className="hint">没有匹配的积木。</p>
      ) : (
        <>
          {shown.map(({ layer, blocks }) => (
            <details className="palette-layer" open key={layer.id}>
              <summary>
                <span>{layer.title}</span>
                <small>{blocks.length}</small>
              </summary>
              <p className="hint">{layer.description}</p>
              <ul className="palette-list">
                {blocks.map((block) => (
                  <li className="palette-block" key={block.id}>
                    <div className="palette-block-head">
                      <strong>{block.title}</strong>
                      <span className="palette-kind">
                        {KIND[block.interaction] ?? block.interaction}
                      </span>
                    </div>
                    {block.description !== undefined && <p>{block.description}</p>}
                  </li>
                ))}
              </ul>
            </details>
          ))}
          {flows.length > 0 && (
            <details className="palette-layer" open>
              <summary>
                <span>流程</span>
                <small>{flows.length}</small>
              </summary>
              <p className="hint">把积木串成一次完整的学习。</p>
              <ul className="palette-list">
                {flows.map((flow) => (
                  <li className="palette-block" key={flow.id}>
                    <div className="palette-block-head">
                      <strong>{flow.title}</strong>
                      <span className="palette-kind">
                        {flow.opening.length + flow.perFocus.length + flow.closing.length} 步
                      </span>
                    </div>
                    <p>{flow.description}</p>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </div>
  )
}

const KIND: Readonly<Record<string, string>> = {
  tell: '讲解',
  dialog: '对话',
  practice: '练习',
  report: '回顾',
}
