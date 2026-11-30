import { useMemo, useState, type DragEvent } from 'react'
import type { BlockInfo, LayerInfo, WorkflowInfo } from './api.js'

/**
 * The learning blocks, grouped into layers. The layers come from the library, so a course can rename or regroup
 * them without changing the page; the panel simply shows what the service sends.
 *
 * A flow is composed here: drag a block in, or click it, then save. The service keeps it beside the graph.
 */
export function BlockPanel(props: {
  readonly layers: readonly LayerInfo[]
  readonly blocks: readonly BlockInfo[]
  readonly workflows: readonly WorkflowInfo[]
  readonly onSaveFlow: (title: string, blocks: readonly string[]) => Promise<void>
}) {
  const [query, setQuery] = useState('')
  const [composing, setComposing] = useState(false)
  const [title, setTitle] = useState('')
  const [draft, setDraft] = useState<readonly string[]>([])
  const [saving, setSaving] = useState(false)
  const [note, setNote] = useState<string>()
  const [error, setError] = useState<string>()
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

  const add = (id: string): void => {
    setComposing(true)
    setError(undefined)
    setNote(undefined)
    setDraft((held) => (held.includes(id) ? held : [...held, id]))
  }

  const drop = (event: DragEvent<HTMLElement>): void => {
    event.preventDefault()
    const id = event.dataTransfer.getData('text/plain')
    if (id !== '') add(id)
  }

  const move = (from: number, to: number): void => {
    if (to < 0 || to >= draft.length) return
    setDraft((held) => {
      const next = [...held]
      const [moved] = next.splice(from, 1)
      if (moved !== undefined) next.splice(to, 0, moved)
      return next
    })
  }

  const save = async (): Promise<void> => {
    const name = title.trim()
    if (name === '' || draft.length === 0) return
    setSaving(true)
    setError(undefined)
    try {
      await props.onSaveFlow(name, draft)
      setNote(`已保存流程「${name}」`)
      setComposing(false)
      setTitle('')
      setDraft([])
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setSaving(false)
    }
  }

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

      <div className="palette-sticky">
        {composing ? (
          <section
            className="palette-compose"
            onDragOver={(event) => event.preventDefault()}
            onDrop={drop}
          >
            <div className="palette-compose-head">
              <strong>新流程</strong>
              <button
                type="button"
                className="link"
                onClick={() => {
                  setComposing(false)
                  setDraft([])
                  setTitle('')
                  setError(undefined)
                }}
              >
                取消
              </button>
            </div>
            <input
              className="ui-input"
              value={title}
              placeholder="给这个流程起个名字"
              aria-label="流程名字"
              onChange={(event) => setTitle(event.target.value)}
            />
            {draft.length === 0 ? (
              <p className="hint">把下面的积木拖进来，或者点一下积木。</p>
            ) : (
              <ol className="palette-draft">
                {draft.map((id, index) => {
                  const block = blockOf.get(id)
                  return (
                    <li key={`${id}-${index}`}>
                      <span>{block?.title ?? id}</span>
                      <span className="palette-draft-actions">
                        <button
                          type="button"
                          className="link"
                          aria-label="上移"
                          disabled={index === 0}
                          onClick={() => move(index, index - 1)}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="link"
                          aria-label="下移"
                          disabled={index === draft.length - 1}
                          onClick={() => move(index, index + 1)}
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          className="link"
                          aria-label="移除"
                          onClick={() => setDraft((held) => held.filter((_, at) => at !== index))}
                        >
                          ×
                        </button>
                      </span>
                    </li>
                  )
                })}
              </ol>
            )}
            <button
              type="button"
              className="ui-button"
              data-variant="primary"
              disabled={saving || title.trim() === '' || draft.length === 0}
              onClick={() => void save()}
            >
              {saving ? '保存中…' : '保存流程'}
            </button>
            {note !== undefined && <p className="hint">{note}</p>}
            {error !== undefined && (
              <p className="palette-error" role="alert">
                {error}
              </p>
            )}
          </section>
        ) : (
          <button
            type="button"
            className="ui-button palette-new"
            onClick={() => {
              setComposing(true)
              setNote(undefined)
            }}
          >
            新建流程
          </button>
        )}
      </div>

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
                  <li
                    className="palette-block"
                    key={block.id}
                    title={[block.title, block.description].filter(Boolean).join('：')}
                    draggable
                    onDragStart={(event) => {
                      event.dataTransfer.setData('text/plain', block.id)
                      event.dataTransfer.effectAllowed = 'copy'
                    }}
                    onClick={() => add(block.id)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') add(block.id)
                    }}
                    role="button"
                    tabIndex={0}
                  >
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
                  <li
                    className="palette-block"
                    key={flow.id}
                    title={`${flow.title}：${flow.description}`}
                  >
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
