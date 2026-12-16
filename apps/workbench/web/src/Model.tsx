import { useEffect, useState, type FormEvent } from 'react'
import { api, ApiError, type Me, type ModelInfo } from './api.js'

/**
 * Choosing the language model behind answers. Saving first asks the model one short question and keeps it only if
 * it answers, so a typo shows up here and not in the middle of learning. The key never comes back to the page.
 */

interface Preset {
  readonly label: string
  readonly baseUrl: string
  /** Filled in on a press; empty where the name depends on what the person has, with `example` as the hint. */
  readonly model: string
  readonly example?: string
  readonly needsKey: boolean
}

/** Past this, the save's one-line test answer was slow enough to say so, once, in the same line. */
const SLOW_TEST_SECONDS = 8

// Each service's OpenAI-compatible address and a model name it serves. Names change; the press only fills the
// form, and 试一下 tells at once if the name is no longer served.
const PRESETS: readonly Preset[] = [
  {
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    needsKey: true,
  },
  {
    label: '通义千问',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
    needsKey: true,
  },
  { label: 'Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k', needsKey: true },
  {
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-flash',
    needsKey: true,
  },
  {
    label: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'deepseek-ai/DeepSeek-V3',
    needsKey: true,
  },
  {
    label: '本机 Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: '',
    example: 'ollama list 里的名字，如 qwen2.5:7b',
    needsKey: false,
  },
  {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: '',
    example: '如 gpt-4o-mini',
    needsKey: true,
  },
  {
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: '',
    example: '如 deepseek/deepseek-chat',
    needsKey: true,
  },
]

export function ModelPage(props: {
  me: Me
  model: ModelInfo | undefined
  onChanged: (model: ModelInfo) => void
}) {
  const { model } = props
  const saved = model?.source === 'settings'
  const [baseUrl, setBaseUrl] = useState(model?.baseUrl ?? '')
  const [name, setName] = useState(model?.model ?? '')
  const [key, setKey] = useState('')
  const [thinking, setThinking] = useState(model?.reasoningEffort === 'none')
  const [working, setWorking] = useState<'saving' | 'clearing' | 'checking'>()
  const [result, setResult] = useState<{ ok: boolean; text: string }>()

  // Opened by its address, the page can come before the saved settings do: fill in what is still empty.
  const savedUrl = model?.baseUrl
  const savedName = model?.model
  const savedEffort = model?.reasoningEffort
  useEffect(() => {
    if (savedUrl !== undefined) setBaseUrl((typed) => (typed === '' ? savedUrl : typed))
    if (savedName !== undefined) setName((typed) => (typed === '' ? savedName : typed))
    if (savedEffort === 'none') setThinking(true)
  }, [savedUrl, savedName, savedEffort])

  if (props.me.mode === 'shared') {
    return (
      <div className="page model">
        <h2 className="space-title">模型</h2>
        <p className="page-hint">多人模式下，模型由管理这个服务的人配置。</p>
      </div>
    )
  }

  const save = (event: FormEvent): void => {
    event.preventDefault()
    setWorking('saving')
    setResult(undefined)
    const started = performance.now()
    api
      .saveModel({
        baseUrl: baseUrl.trim(),
        model: name.trim(),
        // Left empty with a saved key: keep it. A different address never reuses the saved key.
        ...(key.trim() === '' ? {} : { apiKey: key.trim() }),
        reasoningEffort: thinking ? 'none' : '',
      })
      .then((reply) => {
        if ('failure' in reply) {
          setResult({ ok: false, text: `没有保存：${reply.failure.message}` })
          return
        }
        setKey('')
        const seconds = Math.ceil((performance.now() - started) / 1000)
        setResult({
          ok: true,
          text: `已保存。${reply.model.name} 回答了测试问题，之后的回答都由它来写。${
            seconds > SLOW_TEST_SECONDS ? `这一句用了 ${seconds} 秒，嫌慢可以勾上“关掉思考”。` : ''
          }`,
        })
        props.onChanged(reply.model)
      })
      .catch((error: unknown) =>
        setResult({
          ok: false,
          text: error instanceof ApiError ? error.message : '没有保存，请重试。',
        }),
      )
      .finally(() => setWorking(undefined))
  }

  // Tries what the form holds, saved or not, and keeps nothing. With a model from the environment, tries that one.
  const check = (form?: HTMLFormElement | null): void => {
    if (form != null && !form.reportValidity()) return
    setWorking('checking')
    setResult(undefined)
    const typedKey = key.trim()
    api
      .checkModel(
        form == null
          ? undefined
          : {
              baseUrl: baseUrl.trim(),
              model: name.trim(),
              ...(typedKey === '' ? {} : { apiKey: typedKey }),
              reasoningEffort: thinking ? 'none' : '',
            },
      )
      .then(({ check: tried }) => {
        if (!tried.ok) {
          setResult({ ok: false, text: `不能用：${tried.message}` })
          return
        }
        const seconds = (tried.milliseconds / 1000).toFixed(1)
        const unchanged =
          form == null ||
          (saved &&
            typedKey === '' &&
            baseUrl.trim().replace(/\/+$/, '') === model?.baseUrl &&
            name.trim() === model.model)
        setResult({
          ok: true,
          text: `能用：${tried.model} 回答了，来回用了 ${seconds} 秒。${
            unchanged ? '' : '还没有保存，点“测试并保存”才会换成它。'
          }`,
        })
      })
      .catch((error: unknown) =>
        setResult({
          ok: false,
          text: error instanceof ApiError ? error.message : '没有试成，请重试。',
        }),
      )
      .finally(() => setWorking(undefined))
  }

  const clear = (): void => {
    setWorking('clearing')
    setResult(undefined)
    api
      .clearModel()
      .then((reply) => {
        if ('failure' in reply) {
          setResult({ ok: false, text: reply.failure.message })
          return
        }
        setBaseUrl('')
        setName('')
        setKey('')
        setResult({ ok: true, text: '已清除模型，保存的密钥也删除了。' })
        props.onChanged(reply.model)
      })
      .catch((error: unknown) =>
        setResult({
          ok: false,
          text: error instanceof ApiError ? error.message : '没有改动，请重试。',
        }),
      )
      .finally(() => setWorking(undefined))
  }

  return (
    <div className="page model">
      <h2 className="space-title">模型</h2>
      <p className="hint page-hint">
        回答问题、讲解和出题用的语言模型。任何兼容 OpenAI
        接口的服务都可以。材料片段和你的问题会发给这个服务。
      </p>

      <section className="panel">
        <h3>现在用的</h3>
        {model === undefined ? (
          <p className="hint">正在读取…</p>
        ) : model.source === 'none' ? (
          <p>还没有设置模型。配好下面的模型后，问答、讲解和出题才能用。</p>
        ) : (
          <p>
            <strong>{model.name}</strong>
            {model.source === 'environment' ? '（由环境变量 EPISTEME_MODEL_* 指定）' : ''}
          </p>
        )}
      </section>

      {model?.source === 'environment' ? (
        <div className="panel">
          <p className="hint">
            要在这里修改，请先去掉 EPISTEME_MODEL_BASE_URL 和 EPISTEME_MODEL_NAME，再重启服务。
          </p>
          <div className="actions">
            <button
              type="button"
              className="ui-button"
              disabled={working !== undefined}
              onClick={() => check()}
            >
              {working === 'checking' ? '正在试…' : '试一下'}
            </button>
          </div>
          {result !== undefined && (
            <p className={result.ok ? 'hint' : 'banner banner-error'} role="status">
              {result.text}
            </p>
          )}
        </div>
      ) : (
        <form className="panel model-form" onSubmit={save}>
          <h3>{saved ? '换一个模型' : '设置模型'}</h3>
          <div className="presets" role="group" aria-label="常用服务">
            {PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                className="ui-button"
                aria-pressed={baseUrl === preset.baseUrl}
                onClick={() => {
                  setBaseUrl(preset.baseUrl)
                  setName(preset.model)
                  setResult(undefined)
                }}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <label>
            服务地址
            <input
              className="ui-input"
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder="https://api.deepseek.com"
              required
              inputMode="url"
              autoComplete="off"
            />
          </label>
          <label>
            模型名
            <input
              className="ui-input"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={
                PRESETS.find((preset) => preset.baseUrl === baseUrl)?.example ?? 'deepseek-chat'
              }
              required
              autoComplete="off"
            />
          </label>
          <label>
            密钥
            <input
              className="ui-input"
              type="password"
              value={key}
              onChange={(event) => setKey(event.target.value)}
              placeholder={
                saved && model?.hasKey === true && baseUrl === model.baseUrl
                  ? '已保存，留空就不改'
                  : '本机模型不需要'
              }
              autoComplete="off"
            />
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={thinking}
              onChange={(event) => setThinking(event.target.checked)}
            />
            关掉思考（本机思考型模型回答为空时勾上）
          </label>
          <div className="actions">
            <button
              type="submit"
              className="ui-button"
              data-variant="primary"
              disabled={working !== undefined}
            >
              {working === 'saving' ? '正在测试…' : '测试并保存'}
            </button>
            <button
              type="button"
              className="ui-button"
              disabled={working !== undefined}
              onClick={(event) => check(event.currentTarget.form)}
            >
              {working === 'checking' ? '正在试…' : '试一下'}
            </button>
            {saved && (
              <button
                type="button"
                className="ui-button"
                data-variant="danger"
                disabled={working !== undefined}
                onClick={clear}
              >
                {working === 'clearing' ? '正在清除…' : '清除模型'}
              </button>
            )}
          </div>
          {result !== undefined && (
            <p className={result.ok ? 'hint' : 'banner banner-error'} role="status">
              {result.text}
            </p>
          )}
          <p className="hint">
            密钥只保存在这台电脑上（图谱旁边的 model.json），不会再显示在页面上，也不会给 Agent。
          </p>
        </form>
      )}
    </div>
  )
}
