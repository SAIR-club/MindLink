import { useState } from 'react'
import type { AgentSetup } from './api.js'

/** What the answering agent may use. Every change acts on the shared record, so it holds after a refresh. */
export function AgentPanel(props: {
  readonly info: AgentSetup
  readonly onSaveMcp: (servers: AgentSetup['servers']) => Promise<void>
  readonly onSaveSkills: (ids: readonly string[]) => Promise<void>
}) {
  const [address, setAddress] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      await work()
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const addServer = (): void => {
    const url = address.trim()
    if (url === '') return
    void run(async () => {
      await props.onSaveMcp([...props.info.servers, { id: new URL(url).host, url, enabled: true }])
      setAddress('')
    })
  }

  return (
    <div className="rail-section agent-panel">
      <h3>技能</h3>
      <ul className="agent-list">
        {props.info.skills.map((skill) => (
          <li key={skill.id} className="ui-list-row">
            <label className="row agent-row">
              <input
                type="checkbox"
                checked={skill.enabled}
                disabled={busy}
                onChange={() => {
                  const next = new Set(
                    props.info.skills.filter((chosen) => chosen.enabled).map((chosen) => chosen.id),
                  )
                  if (skill.enabled) next.delete(skill.id)
                  else next.add(skill.id)
                  void run(() => props.onSaveSkills([...next]))
                }}
              />
              <span>
                <strong>{skill.title}</strong>
                {skill.instruction !== undefined && <small>{skill.instruction}</small>}
              </span>
            </label>
          </li>
        ))}
      </ul>

      <h3>MCP</h3>
      <ul className="agent-list">
        {props.info.servers.map((server) => (
          <li key={server.id} className="ui-list-row">
            <label className="row agent-row">
              <input
                type="checkbox"
                checked={server.enabled}
                disabled={busy}
                onChange={() =>
                  void run(() =>
                    props.onSaveMcp(
                      props.info.servers.map((item) =>
                        item.id === server.id ? { ...item, enabled: !item.enabled } : item,
                      ),
                    ),
                  )
                }
              />
              <span>
                <strong>{server.id}</strong>
                <small>{server.url}</small>
              </span>
            </label>
            <button
              type="button"
              className="ui-icon-button"
              aria-label={`移除 ${server.id}`}
              disabled={busy}
              onClick={() =>
                void run(() =>
                  props.onSaveMcp(props.info.servers.filter((item) => item.id !== server.id)),
                )
              }
            >
              ×
            </button>
          </li>
        ))}
      </ul>
      <div className="agent-add">
        <input
          className="ui-input"
          type="url"
          value={address}
          placeholder="http://127.0.0.1:3000/mcp"
          aria-label="MCP 服务地址"
          onChange={(event) => setAddress(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') addServer()
          }}
        />
        <button
          type="button"
          className="ui-button"
          data-variant="primary"
          disabled={busy || address.trim() === ''}
          onClick={addServer}
        >
          添加
        </button>
      </div>
      {props.info.tools.length > 0 && (
        <p className="agent-tools">
          可用工具：{props.info.tools.map((tool) => tool.name).join('、')}
        </p>
      )}
      {error !== undefined && (
        <p className="agent-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
