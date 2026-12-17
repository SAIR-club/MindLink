import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  api,
  ApiError,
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
import { messageOf } from './turnLinks.js'
import {
  COMPACT_FROM,
  convertedLine,
  importable,
  progressLine,
  READ_AHEAD,
  sendInOrder,
  tallyOf,
  type UploadState,
} from './folderImport.js'

/** What the space learns from: every file, with what it holds, and the ways to add, replace and remove one. */

const KIND: Readonly<Record<string, string>> = {
  text: '文本',
  markdown: 'Markdown',
  pdf: 'PDF',
}

const ACCEPT = '.txt,.md,.markdown,.pdf'

/**
 * One file of an upload of several: a dot that fills as it is read, faint when its words were already here. From
 * `COMPACT_FROM` files on, the dots give way to one line of counts.
 */
interface UploadStep {
  readonly title: string
  readonly state: UploadState
  readonly reason?: string
  /** How the file was read, when it was not UTF-8. */
  readonly converted?: string
}

const STEP_LABEL: Readonly<Record<UploadStep['state'], string>> = {
  waiting: '等待',
  kept: '已加入',
  duplicate: '已在空间里',
  refused: '未加入',
  skipped: '未上传',
}

/** Errors that stop the whole upload: every later file would fail the same way. */
const STOPS = new Set(['offline', 'signed_out'])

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
  /** Starts a conversation with a first question about one material, for the person to send or change. */
  onAsk?: (material: MaterialSummary) => void
}) {
  const { space, materials, me, guard } = props
  const [uploading, setUploading] = useState(false)
  const [note, setNote] = useState<string>()
  const [steps, setSteps] = useState<readonly UploadStep[]>([])
  // Asked before each file of a running upload; already-added files stay.
  const stopRequested = useRef(false)
  const [stopping, setStopping] = useState(false)
  // Whether the last upload here added something new: only then is the way on worth a line.
  const [added, setAdded] = useState(false)
  const [armedDelete, setArmedDelete] = useState<string>()
  // The material being retitled, and the words in its box.
  const [renaming, setRenaming] = useState<{ id: string; title: string }>()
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
    setSteps([])
    setAdded(false)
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

  /**
   * Files picked one by one all go to the service, which says why it refuses one; a folder keeps only its notes and
   * documents, since it also holds pictures and a tool's own settings that the person never chose.
   */
  const upload = (files: FileList | null, fromFolder: boolean): void => {
    const chosen = fromFolder
      ? importable(files ?? [])
      : [...(files ?? [])].map((file) => ({ file, title: file.name }))
    if (chosen.length === 0) return
    const several = chosen.length > 1
    stopRequested.current = false
    setStopping(false)
    setUploading(true)
    setNote(undefined)
    setAdded(false)
    setSteps(several ? chosen.map(({ title }) => ({ title, state: 'waiting' })) : [])
    guard(async () => {
      try {
        const sent = await sendInOrder(
          chosen,
          ({ file }) => api.readForUpload(file),
          async ({ title }, content, index) => {
            let step: UploadStep
            try {
              const { duplicate, encoding, replaced } = await api.uploadRead(
                space.id,
                title,
                await content,
              )
              const converted =
                encoding === undefined && replaced === undefined
                  ? undefined
                  : convertedLine(encoding, replaced)
              if (duplicate && !several) setNote(`“${title}”的内容已经在这个空间里了。`)
              else if (converted !== undefined && !several) setNote(`“${title}”${converted}。`)
              step = {
                title,
                state: duplicate ? 'duplicate' : 'kept',
                ...(converted === undefined ? {} : { converted }),
              }
              if (!duplicate) setAdded(true)
            } catch (error: unknown) {
              // One file is refused on its own; the rest of a folder still goes in.
              if (!several || !(error instanceof ApiError) || STOPS.has(error.code)) throw error
              step = { title, state: 'refused', reason: error.message }
            }
            setSteps((current) => current.map((kept, at) => (at === index ? step : kept)))
          },
          { ahead: READ_AHEAD, stopped: () => stopRequested.current },
        )
        if (sent < chosen.length) {
          setSteps((current) =>
            current.map((kept, at) => (at >= sent ? { ...kept, state: 'skipped' } : kept)),
          )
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
              {renaming?.id === material.id ? (
                <form
                  className="inline-form material-rename"
                  onSubmit={(event) => {
                    event.preventDefault()
                    const title = renaming.title.trim()
                    if (title === '' || title === material.title) {
                      setRenaming(undefined)
                      return
                    }
                    guard(async () => {
                      await api.renameMaterial(material.id, title)
                      setRenaming(undefined)
                      await props.onChanged()
                    })
                  }}
                >
                  <input
                    aria-label="材料标题"
                    value={renaming.title}
                    maxLength={80}
                    autoFocus
                    onChange={(event) =>
                      setRenaming({ id: material.id, title: event.target.value })
                    }
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') setRenaming(undefined)
                    }}
                  />
                  <button type="submit" className="link" disabled={renaming.title.trim() === ''}>
                    保存
                  </button>
                  <button type="button" className="link" onClick={() => setRenaming(undefined)}>
                    取消
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  className="material-title"
                  onClick={() => props.onOpen(material)}
                >
                  {material.title}
                </button>
              )}
              {material.fileName !== undefined && material.fileName !== material.title && (
                <span className="material-file">{material.fileName}</span>
              )}
              <p className="hint">{materialSizeSummary(material)}</p>
              {!space.archived && (
                <p className="quiet-actions">
                  <button
                    type="button"
                    className="link"
                    aria-label={`改 ${material.title} 的标题`}
                    onClick={() => setRenaming({ id: material.id, title: material.title })}
                  >
                    改标题
                  </button>
                  {props.onAsk !== undefined && (
                    <button
                      type="button"
                      className="link"
                      aria-label={`就 ${material.title} 提问`}
                      onClick={() => props.onAsk?.(material)}
                    >
                      就这份提问
                    </button>
                  )}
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
        <p className="upload-row">
          <label className="ui-button upload" aria-disabled={uploading}>
            {uploading ? '正在读取…' : '上传材料'}
            <input
              type="file"
              multiple
              accept={ACCEPT}
              disabled={uploading}
              onChange={(event) => {
                upload(event.target.files, false)
                event.target.value = ''
              }}
            />
          </label>
          <label className="link folder-upload" aria-disabled={uploading}>
            上传文件夹
            <input
              ref={(input) => input?.setAttribute('webkitdirectory', '')}
              type="file"
              multiple
              disabled={uploading}
              onChange={(event) => {
                upload(event.target.files, true)
                event.target.value = ''
              }}
            />
          </label>
        </p>
      )}
      {steps.length >= COMPACT_FROM && (
        <p className="hint" role="status" aria-label="上传进度">
          {progressLine(tallyOf(steps.map((step) => step.state)))}
        </p>
      )}
      {uploading && steps.length > 1 && (
        <p className="quiet-actions">
          <button
            type="button"
            className="link"
            disabled={stopping}
            onClick={() => {
              stopRequested.current = true
              setStopping(true)
            }}
          >
            {stopping ? '正在停止…' : '停止上传'}
          </button>
        </p>
      )}
      {steps.length > 0 && steps.length < COMPACT_FROM && (
        <ol className="upload-steps" aria-label="上传进度">
          {steps.map((step, index) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: one upload's files, in a fixed order
              key={index}
              data-state={step.state}
              data-current={
                uploading && step.state === 'waiting' && steps[index - 1]?.state !== 'waiting'
                  ? true
                  : undefined
              }
              title={step.title}
              aria-label={`${step.title}：${STEP_LABEL[step.state]}`}
            />
          ))}
        </ol>
      )}
      {(!uploading || steps.length >= COMPACT_FROM) &&
        steps.some((step) => step.state === 'refused') && (
          <ul className="upload-refusals">
            {steps
              .filter((step) => step.state === 'refused')
              .map((step) => (
                <li key={step.title} className="hint">
                  <span className="upload-refused-title">{step.title}</span> {step.reason}
                </li>
              ))}
          </ul>
        )}
      {!uploading && steps.some((step) => step.converted !== undefined) && (
        <ul className="upload-converted">
          {steps
            .filter((step) => step.converted !== undefined)
            .map((step) => (
              <li key={step.title} className="hint">
                <span className="upload-converted-title">{step.title}</span> {step.converted}
              </li>
            ))}
        </ul>
      )}
      {note !== undefined && <p className="hint">{note}</p>}
      {added && !uploading && props.onAsk !== undefined && (
        <p className="hint" role="status">
          已加入。下一步：点材料旁的“就这份提问”。回答里的要点会列进“待确认”，你逐条确认后，就能在“理解”页考考自己。
        </p>
      )}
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
            const { encoding, replaced } = await api.replace(id, file)
            setNote(
              encoding === undefined && replaced === undefined
                ? undefined
                : `“${file.name}”${convertedLine(encoding, replaced)}。`,
            )
            await props.onChanged()
          })
        }}
      />
    </div>
  )
}
