import { Agent, type AgentTool } from '@earendil-works/pi-agent-core'
import { getModel, streamSimple } from '@earendil-works/pi-ai/compat'
import type { Message, OpenAICompletionsCompat, ThinkingLevel, Usage } from '@earendil-works/pi-ai'

/**
 * The language model behind answers, kept behind one small interface so the provider can be replaced.
 *
 * Every call runs through pi-agent-core: the same Agent, transcript, tool loop and event stream that drive the live
 * answer on the page. A model must be configured; the workbench refuses to answer without one rather than pretending.
 */

export interface ModelMessage {
  readonly role: 'system' | 'user' | 'assistant'
  readonly content: string
}

export interface ModelReply {
  readonly text: string
  readonly tokens?: number
}

/** A picture attached to the question. `data` is base64, without the `data:` prefix. */
export interface ModelImage {
  readonly data: string
  readonly mimeType: string
}

/** What a live answer offers while it is still running. */
export interface AgentControl {
  steer(text: string): void
  followUp(text: string): void
  abort(): void
}

export interface CompletionOptions {
  /** Pictures attached to the last user message. */
  readonly images?: readonly ModelImage[]
  /** Called once the pi Agent exists, so a route can steer or follow up on this run. */
  readonly onAgent?: (control: AgentControl) => void
  /** Called with the plain text generated so far, while the model is still writing. */
  readonly onText?: (soFar: string) => void
  /** Tools from MCP servers, handed to the pi agent for this answer. */
  readonly tools?: readonly AgentTool[]
  /** Named system sections, used here to load the person's enabled skills. */
  readonly sections?: Readonly<Record<string, string>>
  /** Called when a tool starts, so the page can show what the agent is doing. */
  readonly onToolCall?: (label: string) => void
  /** Called while a tool reports progress, so the page can show the latest step. */
  readonly onToolUpdate?: (label: string, detail: string) => void
  /** The conversation this call belongs to, forwarded to providers that cache by session. */
  readonly sessionId?: string
  /** Aborted when the person stops the answer or leaves: the request to the model is cancelled too. */
  readonly signal?: AbortSignal
}

export interface ModelClient {
  readonly name: string
  /** True when no language model is involved, so a surface can say so. */
  readonly simulated: boolean
  complete(messages: readonly ModelMessage[], options?: CompletionOptions): Promise<ModelReply>
}

export type ModelFailureCode =
  | 'timeout'
  | 'rate_limited'
  | 'unauthorized'
  | 'unavailable'
  | 'budget_exhausted'
  | 'empty_reply'
  | 'stopped'

/** A model call that did not produce a reply. Nothing the person said is lost; they can retry. */
export class ModelFailure extends Error {
  constructor(
    readonly code: ModelFailureCode,
    message: string,
    /** The service's own words, when it gave any, so a check of the settings can tell what went wrong. */
    readonly detail?: string,
  ) {
    super(message)
    this.name = 'ModelFailure'
  }

  /** Whether trying again, unchanged, could work. */
  get retryable(): boolean {
    return (
      this.code === 'timeout' ||
      this.code === 'rate_limited' ||
      this.code === 'unavailable' ||
      this.code === 'stopped'
    )
  }
}

/** The person stopped the answer, or the page went away, before it was done. Nothing of it is kept. */
export const stoppedFailure = (): ModelFailure =>
  new ModelFailure('stopped', '回答已停止，写了一半的内容没有保存。')

/** What works with no model set, said the same way wherever a step needed one. */
export const WITHOUT_MODEL =
  '不用模型也能用：导入和阅读材料、做填空题、导出 Markdown 笔记和 Anki 卡片。'

/** How to set a model: on the page, or, on a shared service, by whoever runs it. */
export const setModelHow = (settable: boolean): string =>
  settable
    ? '要用这一步，到“模型”页填一个服务地址和模型名。'
    : '这个服务的模型要由运行它的人来设置。'

/**
 * No model is set. Every step that needs one says so in these plain words, with what still works without one.
 * Trying again works once one is set, so it stays retryable.
 */
export class NoModelFailure extends ModelFailure {
  constructor(readonly settable = true) {
    super(
      'unavailable',
      `还没有设置模型，所以这一步没有做。${WITHOUT_MODEL}${setModelHow(settable)}`,
    )
  }
}

export interface RemoteModelOptions {
  readonly baseUrl: string
  readonly model: string
  /** Local servers such as Ollama need none. */
  readonly apiKey?: string
  /**
   * The longest the model may stay silent: before the first token of each request (60 s by default, room for a slow
   * reasoning model), and, capped at 30 s, between two chunks once it streams. A long answer that keeps arriving is
   * never cut off by this.
   */
  readonly timeoutMs?: number
  /** The longest silence between two chunks once the model streams. Defaults to the smaller of 30 s and `timeoutMs`. */
  readonly idleTimeoutMs?: number
  /**
   * A bound on the whole call when nobody watches it arrive (no `onText`: the MCP `/ask`, judging, plans and other
   * model steps), so a model that trickles forever cannot hold a step open. Defaults to five times `timeoutMs`, at
   * least 5 minutes. A streamed answer has no whole-call bound: the person sees it arrive and can stop it, and the
   * output token limit ends it.
   */
  readonly totalTimeoutMs?: number
  readonly maxOutputTokens?: number
  /** Sent as `reasoning_effort`. A local thinking model can spend its whole allowance thinking; `none` stops it. */
  readonly reasoningEffort?: string
}

const NO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
}

/** Silence allowed before a request's first token: a slow reasoning model can think a while before it writes. */
const FIRST_TOKEN_MS = 60_000
/** Silence allowed between two chunks once the model streams. */
const BETWEEN_CHUNKS_MS = 30_000
/** The least whole-call bound for a call nobody watches arrive. */
const UNWATCHED_TOTAL_MS = 300_000

/** How many turns of a long conversation the agent keeps in context. Older turns stay in the graph, not the prompt. */
const MAX_CONTEXT_MESSAGES = 40

/** What looks like a key in a service's words, whatever key the call used. */
const KEY_LIKE = /\b(sk|key|bearer)[-_ ]?[A-Za-z0-9._-]{8,}/gi

/**
 * A service's words with the key the call used taken out, and anything else that looks like a key. A careless
 * service can echo the key it was sent; whatever shows or keeps its words must not repeat it.
 */
export function withoutKeys(text: string, apiKey?: string): string {
  const own = apiKey === undefined || apiKey === '' ? text : text.split(apiKey).join('***')
  return own.replace(KEY_LIKE, '***')
}

function piFailureOf(error: unknown, aborted = false, apiKey?: string): ModelFailure {
  if (aborted) {
    return new ModelFailure('timeout', '模型超时没有回应。可以重试，或换一个更快的模型。')
  }
  const message = withoutKeys(error instanceof Error ? error.message : String(error), apiKey)
  if (/timeout|timed out|abort/i.test(message)) {
    return new ModelFailure('timeout', '模型超时没有回应。可以重试，或换一个更快的模型。', message)
  }
  if (/401|403|unauthor|api key|credential/i.test(message)) {
    return new ModelFailure('unauthorized', '模型服务拒绝了凭据。请检查模型配置。', message)
  }
  if (/402|payment|quota|429|rate limit/i.test(message)) {
    return new ModelFailure('rate_limited', '模型服务限流或额度不足。请稍后重试。', message)
  }
  return new ModelFailure('unavailable', `模型服务暂时不可用：${message.slice(0, 160)}`, message)
}

/** Models that think aloud put it in these tags. It is not the answer. */
const THINKING = /<think>[\s\S]*?<\/think>/g

export const DEFAULT_OUTPUT_TOKENS = 2048

const COMPAT: OpenAICompletionsCompat = {
  maxTokensField: 'max_tokens',
  supportsReasoningEffort: true,
  supportsUsageInStreaming: true,
}

function thinkingLevelOf(effort: string | undefined): ThinkingLevel | 'off' | undefined {
  switch (effort) {
    case 'none':
    case 'off':
      return 'off'
    case 'minimal':
    case 'low':
    case 'medium':
    case 'high':
    case 'xhigh':
    case 'max':
      return effort
    default:
      return undefined
  }
}

/** Text carried by a pi assistant message. */
function textOf(message: unknown): string {
  if (typeof message !== 'object' || message === null) return ''
  const content = (message as { content?: unknown }).content
  if (!Array.isArray(content)) return ''
  return content
    .filter((part): part is { type: string; text: string } => {
      const item = part as { type?: unknown; text?: unknown }
      return item.type === 'text' && typeof item.text === 'string'
    })
    .map((part) => part.text)
    .join('')
}

/** Text carried by a tool update, for the page's progress line. */
function toolTextOf(result: unknown): string {
  if (typeof result !== 'object' || result === null) return ''
  const content = (result as { content?: unknown }).content
  if (!Array.isArray(content)) return ''
  return content
    .filter((part): part is { type: string; text: string } => {
      const item = part as { type?: unknown; text?: unknown }
      return item.type === 'text' && typeof item.text === 'string'
    })
    .map((part) => part.text)
    .join(' ')
    .trim()
}

/** The assistant turns in a model history become pi messages, so the agent keeps the conversation shape. */
function assistantMessage(text: string, model: string): Message {
  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: 'openai-completions',
    provider: 'openai',
    model,
    usage: NO_USAGE,
    stopReason: 'stop',
    timestamp: Date.now(),
  }
}

function transcriptOf(
  messages: readonly ModelMessage[],
  model: string,
): {
  readonly systemPrompt: string | undefined
  readonly history: readonly Message[]
  readonly last: ModelMessage | undefined
} {
  const system = messages
    .filter((message) => message.role === 'system')
    .map((message) => message.content)
    .join('\n\n')
  const conversation = messages.filter((message) => message.role !== 'system')
  const last = conversation.at(-1)
  const history: readonly Message[] = conversation.slice(0, -1).map((message) => {
    if (message.role === 'assistant') return assistantMessage(message.content, model)
    const user: Message = {
      role: 'user',
      content: message.content,
      timestamp: Date.now(),
    }
    return user
  })
  return {
    systemPrompt: system === '' ? undefined : system,
    history,
    last,
  }
}

/**
 * The model client. One pi Agent runs every completion, with the transcript, tools, sections, event stream and
 * lifecycle hooks that pi provides. The workbench's evidence and organisation rules stay above this boundary.
 */
export function remoteModel(options: RemoteModelOptions): ModelClient {
  const catalog = getModel('openai', 'gpt-4o-mini')
  const thinkingLevel = thinkingLevelOf(options.reasoningEffort)
  const piModel = {
    ...catalog,
    api: 'openai-completions',
    id: options.model,
    name: options.model,
    baseUrl: options.baseUrl,
    maxTokens: options.maxOutputTokens ?? DEFAULT_OUTPUT_TOKENS,
    reasoning: options.reasoningEffort !== undefined,
    ...(options.reasoningEffort === 'none' ? { thinkingLevelMap: { off: 'none' } } : {}),
    compat: COMPAT,
  }
  const firstTokenMs = options.timeoutMs ?? FIRST_TOKEN_MS
  const idleMs = options.idleTimeoutMs ?? Math.min(BETWEEN_CHUNKS_MS, firstTokenMs)
  const totalMs = options.totalTimeoutMs ?? Math.max(UNWATCHED_TOTAL_MS, 5 * firstTokenMs)

  interface AgentReply {
    readonly text: string
    readonly tokens?: number
    readonly stopReason?: string
  }

  const completeAgent = async (
    messages: readonly ModelMessage[],
    completion: CompletionOptions,
  ): Promise<AgentReply> => {
    const { systemPrompt, history, last } = transcriptOf(messages, options.model)
    if (last === undefined || last.role !== 'user') {
      throw new ModelFailure('unavailable', '模型请求缺少最后一条用户消息。')
    }
    const onText = completion.onText ?? (() => undefined)
    const agent = new Agent({
      initialState: {
        ...(systemPrompt === undefined ? {} : { systemPrompt }),
        model: piModel,
        tools: [...(completion.tools ?? [])],
        messages: [...history],
        ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
      },
      streamFn: (model, context, streamOptions) => streamSimple(model, context, streamOptions),
      getApiKey: () => options.apiKey ?? 'not-needed',
      ...(completion.sessionId === undefined ? {} : { sessionId: completion.sessionId }),
      transformContext: (contextMessages) => {
        if (contextMessages.length <= MAX_CONTEXT_MESSAGES) {
          return Promise.resolve(contextMessages)
        }
        const system = contextMessages.filter((message) => message.role === 'system')
        const rest = contextMessages.filter((message) => message.role !== 'system')
        return Promise.resolve([...system, ...rest.slice(-MAX_CONTEXT_MESSAGES)])
      },
      beforeToolCall: ({ toolCall }) => {
        completion.onToolCall?.(toolCall.name)
        return Promise.resolve(undefined)
      },
    })
    completion.onAgent?.({
      steer: (text) => agent.steer({ role: 'user', content: text, timestamp: Date.now() }),
      followUp: (text) => agent.followUp({ role: 'user', content: text, timestamp: Date.now() }),
      abort: () => agent.abort(),
    })
    let raw = ''
    // A silence timeout, not a whole-answer one: each request to the model gets `firstTokenMs` to start, then
    // `idleMs` between chunks (thinking counts). A tool that runs pauses it; the next request starts it again.
    let silence: ReturnType<typeof setTimeout> | undefined
    let total: ReturnType<typeof setTimeout> | undefined
    let aborted = false
    const timeUp = (): void => {
      aborted = true
      agent.abort()
    }
    const quiet = (ms: number | undefined): void => {
      if (silence !== undefined) clearTimeout(silence)
      silence = ms === undefined ? undefined : setTimeout(timeUp, ms)
    }
    const unsubscribe = agent.subscribe((event) => {
      if (event.type === 'turn_start') quiet(firstTokenMs)
      if (event.type === 'message_update') quiet(idleMs)
      if (event.type === 'tool_execution_start') quiet(undefined)
      if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
        raw += event.assistantMessageEvent.delta
        onText(raw.replace(THINKING, '').trim())
      }
      if (event.type === 'tool_execution_update') {
        const detail = toolTextOf(event.partialResult)
        completion.onToolUpdate?.(event.toolName, detail)
      }
    })
    const signal = completion.signal
    const stop = (): void => agent.abort()
    const stopped = (): boolean => signal?.aborted === true
    signal?.addEventListener('abort', stop, { once: true })
    try {
      if (stopped()) throw stoppedFailure()
      quiet(firstTokenMs)
      if (completion.onText === undefined) total = setTimeout(timeUp, totalMs)
      const images = completion.images ?? []
      const user: Message = {
        role: 'user',
        content:
          images.length === 0
            ? last.content
            : [
                { type: 'text', text: last.content },
                ...images.map((image) => ({
                  type: 'image' as const,
                  data: image.data,
                  mimeType: image.mimeType,
                })),
              ],
        timestamp: Date.now(),
      }
      const prompt: Message[] = [
        ...(completion.sections === undefined || Object.keys(completion.sections).length === 0
          ? []
          : [
              {
                role: 'system' as const,
                content: '',
                sections: completion.sections,
                timestamp: Date.now(),
              },
            ]),
        user,
      ]
      await agent.prompt(prompt)
      await agent.waitForIdle()
      if (stopped()) throw stoppedFailure()
      const assistant = agent.state.messages.filter((message) => message.role === 'assistant')
      const lastAssistant = assistant.at(-1)
      if (
        lastAssistant !== undefined &&
        (lastAssistant.stopReason === 'error' || lastAssistant.stopReason === 'aborted')
      ) {
        throw piFailureOf(
          new Error(lastAssistant.errorMessage ?? '模型服务没有回应。'),
          lastAssistant.stopReason === 'aborted',
          options.apiKey,
        )
      }
      if (lastAssistant === undefined && aborted) {
        throw new ModelFailure('timeout', '模型超时没有回应。可以重试，或换一个更快的模型。')
      }
      const final =
        raw === ''
          ? assistant.map(textOf).join('').replace(THINKING, '').trim()
          : raw.replace(THINKING, '').trim()
      const tokens = assistant.reduce((sum, message) => sum + message.usage.totalTokens, 0)
      return {
        text: final,
        ...(tokens > 0 ? { tokens } : {}),
        ...(lastAssistant === undefined ? {} : { stopReason: lastAssistant.stopReason }),
      }
    } catch (error) {
      if (stopped()) throw stoppedFailure()
      if (error instanceof ModelFailure) throw error
      throw piFailureOf(error, aborted, options.apiKey)
    } finally {
      quiet(undefined)
      if (total !== undefined) clearTimeout(total)
      signal?.removeEventListener('abort', stop)
      unsubscribe()
    }
  }

  return {
    name: options.model,
    simulated: false,
    async complete(messages, completionOptions) {
      const completion = completionOptions ?? {}
      const first = await completeAgent(messages, completion)
      if (first.text !== '') {
        return first.tokens === undefined
          ? { text: first.text }
          : { text: first.text, tokens: first.tokens }
      }
      const empty = (reply: AgentReply): ModelFailure =>
        new ModelFailure(
          'empty_reply',
          reply.stopReason === 'length'
            ? '模型把输出额度用完了，还没写出回答，多半是都花在思考上了。请调高 EPISTEME_MODEL_MAX_OUTPUT_TOKENS，或把 EPISTEME_MODEL_REASONING_EFFORT 设为 none。'
            : '模型没有返回内容。可以重试。',
        )
      if (
        first.stopReason === 'length' ||
        (completion.tools !== undefined && completion.tools.length > 0)
      ) {
        throw empty(first)
      }
      const second = await completeAgent(messages, completion)
      const tokens =
        first.tokens === undefined && second.tokens === undefined
          ? undefined
          : (first.tokens ?? 0) + (second.tokens ?? 0)
      if (second.text === '') throw empty(second)
      return tokens === undefined ? { text: second.text } : { text: second.text, tokens }
    },
  }
}

/** Stops calling a model once this run has spent its allowance, so no loop or agent can spend without limit. */
export function budgeted(
  model: ModelClient,
  limits: { readonly maxCalls: number; readonly maxTokens: number },
): ModelClient & { readonly spent: () => { calls: number; tokens: number } } {
  let calls = 0
  let tokens = 0
  return {
    name: model.name,
    simulated: model.simulated,
    spent: () => ({ calls, tokens }),
    async complete(messages, options) {
      if (calls >= limits.maxCalls || tokens >= limits.maxTokens) {
        throw new ModelFailure(
          'budget_exhausted',
          `本次运行的模型额度已用完（${calls} 次调用，${tokens} 个 token）。重启服务，或调高 EPISTEME_MODEL_MAX_CALLS / EPISTEME_MODEL_MAX_TOKENS。`,
        )
      }
      calls += 1
      const reply = await model.complete(messages, options)
      tokens += reply.tokens ?? 0
      return reply
    },
  }
}

/** The model the environment configures, if any. Holds the key only inside the client. */
export function modelFromEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
): ModelClient | undefined {
  const baseUrl = environment['EPISTEME_MODEL_BASE_URL']
  const model = environment['EPISTEME_MODEL_NAME']
  if (baseUrl === undefined || baseUrl === '' || model === undefined || model === '') {
    return undefined
  }
  const positive = (name: string, fallback: number): number => {
    const value = Number(environment[name])
    return Number.isFinite(value) && value > 0 ? value : fallback
  }
  const apiKey = environment['EPISTEME_MODEL_API_KEY']
  const reasoningEffort = environment['EPISTEME_MODEL_REASONING_EFFORT']
  return budgeted(
    remoteModel({
      baseUrl,
      model,
      ...(apiKey === undefined || apiKey === '' ? {} : { apiKey }),
      ...(reasoningEffort === undefined || reasoningEffort === '' ? {} : { reasoningEffort }),
      timeoutMs: positive('EPISTEME_MODEL_TIMEOUT_MS', FIRST_TOKEN_MS),
      maxOutputTokens: positive('EPISTEME_MODEL_MAX_OUTPUT_TOKENS', DEFAULT_OUTPUT_TOKENS),
    }),
    {
      maxCalls: positive('EPISTEME_MODEL_MAX_CALLS', 100),
      maxTokens: positive('EPISTEME_MODEL_MAX_TOKENS', 200_000),
    },
  )
}
