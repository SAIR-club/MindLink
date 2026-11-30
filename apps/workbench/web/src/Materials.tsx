import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  api,
  type AgentSessionInfo,
  type MaterialSummary,
  type Me,
  type Offered,
  type Space,
} from './api.js'
import {
  formatAgentSessionTranscript,
  formatSessionOptionLabel,
  interpretDistillResult,
  type TranscriptImportResult,
} from './transcriptImport.js'
import { messageOf } from './Turns.js'

/** What the space learns from: every file, with what it holds, and the ways to add, replace and remove one. */

const KIND: Readonly<Record<string, string>> = {
  text: '文本',
  markdown: 'Markdown',
  pdf: 'PDF',
}

const ACCEPT = '.txt,.md,.markdown,.pdf'

export function materialSizeSummary(material: MaterialSummary): string {
  const characters =
    material.characters >= 10_000
      ? `${(material.characters / 10_000).toFixed(1)} 万字`
      : `${material.characters} 字`
  return [
    KIND[material.kind] ?? material.kind,
    characters,
    `${material.chunks} 段`,
    ...(material.version > 1 ? [`第 ${material.version} 版`] : []),
    `${new Date(material.addedAt).toLocaleDateString('zh-CN', { dateStyle: 'long' })}加入`,
  ].join('，')
}

export function MaterialsPage(props: {
  space: Space
  materials: readonly MaterialSummary[]
  /** The material open in the side column, if any. */
  open: string | undefined
  me: Me
  guard: (work: () => Promise<unknown>) => void
  onChanged: () => Promise<void>
  onImported: (offered: Offered) => Promise<void>
  onOpenReview: () => void
  onOpenAgentSessions: () => void
  onOpen: (material: MaterialSummary) => void
}) {
  const { space, materials, me, guard } = props
  const [uploading, setUploading] = useState(false)
  const [note, setNote] = useState<string>()
  const [armedDelete, setArmedDelete] = useState<string>()
  const [sourceMode, setSourceMode] = useState<'agent' | 'paste'>(() =>
    me.mode === 'local' ? 'agent' : 'paste',
  )
  const [agentNames, setAgentNames] = useState<
    readonly { id: string; name: string; found: boolean }[]
  >([])
  const [agentSessions, setAgentSessions] = useState<readonly AgentSessionInfo[]>()
  const [sessionsError, setSessionsError] = useState<string>()
  const [selectedSession, setSelectedSession] = useState(0)
  const [pasteTitle, setPasteTitle] = useState('')
  const [pasteText, setPasteText] = useState('')
  const [importing, setImporting] = useState(false)
  const [importError, setImportError] = useState<string>()
  const [importResult, setImportResult] = useState<TranscriptImportResult>()
  const replaceTarget = useRef<string | undefined>(undefined)
  const replaceInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setImportResult(undefined)
    setImportError(undefined)
  }, [space.id])

  useEffect(() => {
    if (me.mode !== 'local' || space.archived) return undefined
    let active = true
    setSessionsError(undefined)
    api
      .agentSessions(undefined, '')
      .then((reply) => {
        if (!active) return
        setAgentNames(reply.agents)
        setAgentSessions(reply.sessions)
        setSelectedSession(0)
      })
      .catch((error: unknown) => {
        if (!active) return
        setSessionsError(messageOf(error))
      })
    return () => {
      active = false
    }
  }, [me.mode, space.archived])

  const agentName = (id: string): string => agentNames.find((agent) => agent.id === id)?.name ?? id

  const runDistill = async (
    build: () => Promise<{ readonly title: string; readonly text: string }>,
  ): Promise<boolean> => {
    setImporting(true)
    setImportError(undefined)
    setImportResult(undefined)
    try {
      const { title, text } = await build()
      const offered = await api.distillTranscript(space.id, title, text)
      const outcome = interpretDistillResult(offered)
      if (!outcome.ok) {
        setImportError(outcome.error)
        return false
      }
      await props.onImported(offered)
      setImportResult(outcome.result)
      return true
    } catch (error: unknown) {
      setImportError(messageOf(error))
      return false
    } finally {
      setImporting(false)
    }
  }

  const importSelectedSession = (): void => {
    const chosen = agentSessions?.[selectedSession]
    if (chosen === undefined || importing) return
    void runDistill(async () => {
      const detail = await api.agentSession(chosen.agent, chosen.id)
      return formatAgentSessionTranscript(detail.session)
    })
  }

  const importPasted = (event: FormEvent): void => {
    event.preventDefault()
    const trimmed = pasteText.trim()
    if (trimmed === '' || importing) return
    const title = pasteTitle.trim() === '' ? '导入的对话记录' : pasteTitle.trim()
    void runDistill(() => Promise.resolve({ title, text: trimmed })).then((ok) => {
      if (ok) {
        setPasteTitle('')
        setPasteText('')
      }
    })
  }

  const upload = (files: FileList | null): void => {
    if (files === null || files.length === 0) return
    const chosen = [...files]
    setUploading(true)
    setNote(undefined)
    guard(async () => {
      try {
        for (const file of chosen) {
          const { duplicate } = await api.upload(space.id, file)
          if (duplicate) setNote(`“${file.name}”的内容已经在这个空间里了。`)
        }
      } finally {
        setUploading(false)
        await props.onChanged()
      }
    })
  }

  return (
    <div className="page materials">
      <h2 className="space-title">材料</h2>
      <p className="hint page-hint">
        回答只从这里的材料里找依据。支持 TXT、Markdown 和有文字层的 PDF，单个不超过 20 MB。
      </p>
      {materials.length === 0 ? (
        <p className="page-hint">这个空间还没有材料。先上传一份你要学的东西。</p>
      ) : (
        <ul className="material-list">
          {materials.map((material) => (
            <li key={material.id} data-open={props.open === material.id}>
              <button
                type="button"
                className="material-title"
                onClick={() => props.onOpen(material)}
              >
                {material.title}
              </button>
              <p className="hint">{materialSizeSummary(material)}</p>
              {!space.archived && (
                <p className="quiet-actions">
                  <button
                    type="button"
                    className="link"
                    aria-label={`更新 ${material.title}`}
                    onClick={() => {
                      replaceTarget.current = material.id
                      replaceInput.current?.click()
                    }}
                  >
                    换成新版本
                  </button>
                  <button
                    type="button"
                    className="link link-danger"
                    aria-label={`删除 ${material.title}`}
                    onClick={() => {
                      if (armedDelete !== material.id) {
                        setArmedDelete(material.id)
                        return
                      }
                      setArmedDelete(undefined)
                      guard(async () => {
                        await api.deleteMaterial(material.id)
                        await props.onChanged()
                      })
                    }}
                  >
                    {armedDelete === material.id ? '再点一次确认删除' : '删除'}
                  </button>
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      {space.archived ? (
        <p className="hint">这个空间已归档，不能再加材料。</p>
      ) : (
        <label className="ui-button upload" aria-disabled={uploading}>
          {uploading ? '正在读取…' : '上传材料'}
          <input
            type="file"
            multiple
            accept={ACCEPT}
            disabled={uploading}
            onChange={(event) => {
              upload(event.target.files)
              event.target.value = ''
            }}
          />
        </label>
      )}
      {note !== undefined && <p className="hint">{note}</p>}
      {materials.length > 0 && (
        <p className="hint">删除一份材料后，旧回答引用过的片段仍会保留，方便你回头核对。</p>
      )}
      <section className="panel transcript-import" aria-labelledby="import-transcript-heading">
        <h3 id="import-transcript-heading">导入对话历史</h3>
        <p className="hint">
          从本机 Agent
          会话或粘贴的对话文本中提炼候选理解。候选会进入当前空间的「待确认」，由你确认后才写入图谱。
        </p>
        {space.archived ? (
          <p className="hint">这个空间已归档，不能导入对话历史。</p>
        ) : (
          <>
            <div className="agent-tabs" role="group" aria-label="导入方式">
              <button
                type="button"
                aria-pressed={sourceMode === 'agent'}
                onClick={() => setSourceMode('agent')}
              >
                本机 Agent 会话
              </button>
              <button
                type="button"
                aria-pressed={sourceMode === 'paste'}
                onClick={() => setSourceMode('paste')}
              >
                粘贴对话文本
              </button>
            </div>
            {sourceMode === 'agent' ? (
              me.mode === 'shared' ? (
                <p className="hint">
                  共享服务模式下，本机 Agent
                  会话由运行服务的电脑管理。可以切换到「粘贴对话文本」手动导入。
                </p>
              ) : sessionsError !== undefined ? (
                <p className="banner banner-error" role="alert">
                  {sessionsError}
                </p>
              ) : agentSessions === undefined ? (
                <p className="hint">正在读取本机 Agent 会话…</p>
              ) : agentSessions.length === 0 ? (
                <p className="hint">
                  当前没有可读的 Agent 会话。接入本机 Agent 后，它保存的会话会出现在这里。
                </p>
              ) : (
                <div className="transcript-import-agent">
                  <label>
                    选择会话
                    <select
                      aria-label="选择 Agent 会话"
                      value={selectedSession}
                      onChange={(event) => setSelectedSession(Number(event.target.value))}
                    >
                      {agentSessions.map((session, index) => (
                        <option key={`${session.agent}:${session.id}`} value={index}>
                          {formatSessionOptionLabel(session, agentName(session.agent))}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="transcript-import-actions">
                    <button
                      type="button"
                      className="ui-button"
                      disabled={importing}
                      onClick={importSelectedSession}
                    >
                      {importing ? '正在提炼…' : '导入为待确认理解'}
                    </button>
                    <button type="button" className="link" onClick={props.onOpenAgentSessions}>
                      浏览 Agent 会话记录
                    </button>
                  </div>
                </div>
              )
            ) : (
              <form className="transcript-paste-form" onSubmit={importPasted}>
                <label>
                  标题（可选）
                  <input
                    value={pasteTitle}
                    onChange={(event) => setPasteTitle(event.target.value)}
                    placeholder="例如：位置编码讨论"
                    maxLength={120}
                  />
                </label>
                <label>
                  对话内容
                  <textarea
                    value={pasteText}
                    onChange={(event) => setPasteText(event.target.value)}
                    rows={6}
                    placeholder="粘贴与 AI 或他人的对话记录…"
                    required
                  />
                </label>
                <div className="transcript-import-actions">
                  <button
                    type="submit"
                    className="ui-button"
                    disabled={importing || pasteText.trim() === ''}
                  >
                    {importing ? '正在提炼…' : '导入为待确认理解'}
                  </button>
                </div>
              </form>
            )}
            {importError !== undefined && (
              <p className="banner banner-error" role="alert">
                {importError}
              </p>
            )}
            {importResult !== undefined &&
              (importResult.count > 0 ? (
                <p className="banner" role="status">
                  已导入 {importResult.count} 条候选理解，等待你在待确认中决定。{' '}
                  <button type="button" className="link" onClick={props.onOpenReview}>
                    前往待确认
                  </button>
                </p>
              ) : (
                <p className="hint" role="status">
                  {importResult.message ?? '这段对话里没有提炼出新的候选理解。'}
                </p>
              ))}
          </>
        )}
      </section>
      <input
        ref={replaceInput}
        className="hidden-input"
        type="file"
        aria-label="选择新版本文件"
        accept={ACCEPT}
        onChange={(event) => {
          const file = event.target.files?.[0]
          const id = replaceTarget.current
          event.target.value = ''
          if (file === undefined || id === undefined) return
          guard(async () => {
            await api.replace(id, file)
            await props.onChanged()
          })
        }}
      />
    </div>
  )
}
