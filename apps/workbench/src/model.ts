import { Agent, type AgentTool } from '@earendil-works/pi-agent-core'
import { getModel, streamSimple } from '@earendil-works/pi-ai/compat'
import type { Message } from '@earendil-works/pi-ai'
import OpenAI from 'openai'
import { tokenize } from './tokens.js'

/**
 * The language model behind answers, kept behind one small interface so the provider can be replaced.
 *
 * Every OpenAI-compatible service works through one client: Ollama, DeepSeek, OpenRouter, OpenAI. With nothing
 * configured the workbench runs on `SimulatedModel`, which makes no network call and says so.
 */

export interface ModelMessage {
  readonly role: 'system' | 'user' | 'assistant'
  readonly content: string
}

export interface ModelReply {
  readonly text: string
  readonly tokens?: number
}

export interface CompletionOptions {
  /** Called with the plain text generated so far, while the model is still writing. */
  readonly onText?: (soFar: string) => void
  /** Tools from MCP servers, handed to the pi agent for this answer. */
  readonly tools?: readonly AgentTool[]
  /** Named system sections, used here to load the person's enabled skills. */
  readonly sections?: Readonly<Record<string, string>>
  /** Called when a tool starts, so the page can show what the agent is doing. */
  readonly onToolCall?: (label: string) => void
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

/** A model call that did not produce a reply. Nothing the person said is lost; they can retry. */
export class ModelFailure extends Error {
  constructor(
    readonly code: ModelFailureCode,
    message: string,
  ) {
    super(message)
    this.name = 'ModelFailure'
  }

  /** Whether trying again, unchanged, could work. */
  get retryable(): boolean {
    return this.code === 'timeout' || this.code === 'rate_limited' || this.code === 'unavailable'
  }
}

export interface RemoteModelOptions {
  readonly baseUrl: string
  readonly model: string
  /** Local servers such as Ollama need none. */
  readonly apiKey?: string
  readonly timeoutMs?: number
  readonly maxOutputTokens?: number
  /** Sent as `reasoning_effort`. A local thinking model can spend its whole allowance thinking; `none` stops it. */
  readonly reasoningEffort?: string
}

function failureOf(error: unknown): ModelFailure {
  if (error instanceof OpenAI.APIConnectionTimeoutError) {
    return new ModelFailure('timeout', '模型超时没有回应。可以重试，或换一个更快的模型。')
  }
  if (
    error instanceof OpenAI.AuthenticationError ||
    error instanceof OpenAI.PermissionDeniedError
  ) {
    return new ModelFailure('unauthorized', '模型服务拒绝了凭据。请检查 EPISTEME_MODEL_API_KEY。')
  }
  if (error instanceof OpenAI.RateLimitError) {
    return new ModelFailure('rate_limited', '模型服务限流或额度不足。请稍后重试。')
  }
  if (error instanceof OpenAI.APIError) {
    return new ModelFailure(
      'unavailable',
      `模型服务暂时不可用（${String(error.status ?? '无响应')}）。`,
    )
  }
  throw error
}

function piFailureOf(error: unknown, aborted = false): ModelFailure {
  if (aborted) {
    return new ModelFailure('timeout', '模型超时没有回应。可以重试，或换一个更快的模型。')
  }
  const message = error instanceof Error ? error.message : String(error)
  if (/timeout|timed out|abort/i.test(message)) {
    return new ModelFailure('timeout', '模型超时没有回应。可以重试，或换一个更快的模型。')
  }
  if (/401|403|unauthor|api key|credential/i.test(message)) {
    return new ModelFailure('unauthorized', '模型服务拒绝了凭据。请检查模型配置。')
  }
  if (/429|rate limit|quota/i.test(message)) {
    return new ModelFailure('rate_limited', '模型服务限流或额度不足。请稍后重试。')
  }
  return new ModelFailure('unavailable', `模型服务暂时不可用：${message.slice(0, 160)}`)
}

/** Models that think aloud put it in these tags. It is not the answer. */
const THINKING = /<think>[\s\S]*?<\/think>/g

export const DEFAULT_OUTPUT_TOKENS = 2048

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

/**
 * The model client. Ordinary calls keep the bounded OpenAI-compatible transport; calls that ask for progress use
 * pi-agent-core, whose event stream drives the live answer on the page. The workbench's evidence and organisation
 * rules stay above this boundary.
 */
export function remoteModel(options: RemoteModelOptions): ModelClient {
  const client = new OpenAI({
    baseURL: options.baseUrl,
    // The client insists on a key; a local server ignores it. Never written to a log or a response.
    apiKey: options.apiKey ?? 'not-needed',
    timeout: options.timeoutMs ?? 60_000,
    maxRetries: 1,
  })
  const catalog = getModel('openai', 'gpt-4o-mini')
  const piModel = {
    ...catalog,
    api: 'openai-completions',
    id: options.model,
    name: options.model,
    baseUrl: options.baseUrl,
    maxTokens: options.maxOutputTokens ?? DEFAULT_OUTPUT_TOKENS,
    reasoning: false,
  }
  const timeout = options.timeoutMs ?? 60_000

  const completeOnce = async (
    messages: readonly ModelMessage[],
  ): Promise<{
    readonly text: string
    readonly tokens: number | undefined
    readonly cutOff: boolean
  }> => {
    let completion: OpenAI.Chat.Completions.ChatCompletion
    try {
      completion = await client.chat.completions.create({
        model: options.model,
        messages: messages.map(({ role, content }) => ({ role, content })),
        max_tokens: options.maxOutputTokens ?? DEFAULT_OUTPUT_TOKENS,
        temperature: 0.2,
        ...(options.reasoningEffort === undefined
          ? {}
          : {
              reasoning_effort: options.reasoningEffort as OpenAI.ReasoningEffort & string,
            }),
      })
    } catch (error) {
      throw failureOf(error)
    }
    const choice = completion.choices[0]
    return {
      text: (choice?.message.content ?? '').replace(THINKING, '').trim(),
      tokens: completion.usage?.total_tokens,
      cutOff: choice?.finish_reason === 'length',
    }
  }

  const completeStream = async (
    messages: readonly ModelMessage[],
    completion: CompletionOptions,
  ): Promise<ModelReply> => {
    const onText = completion.onText ?? (() => undefined)
    const system = messages
      .filter((message) => message.role === 'system')
      .map((message) => message.content)
      .join('\n\n')
    const prompt = messages
      .filter((message) => message.role !== 'system')
      .map((message) => `${message.role}: ${message.content}`)
      .join('\n\n')
    const agent = new Agent({
      initialState: {
        systemPrompt: system,
        model: piModel,
        tools: [...(completion.tools ?? [])],
        messages: [] as Message[],
      },
      streamFn: (model, context, streamOptions) => streamSimple(model, context, streamOptions),
      getApiKey: () => options.apiKey ?? 'not-needed',
    })
    let soFar = ''
    const unsubscribe = agent.subscribe((event) => {
      if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
        soFar = textOf(event.message).replace(THINKING, '').trim()
        onText(soFar)
      }
      if (event.type === 'tool_execution_start') {
        completion.onToolCall?.(event.toolName)
      }
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    let aborted = false
    try {
      timer = setTimeout(() => {
        aborted = true
        agent.abort()
      }, timeout)
      const sections = completion.sections
      if (sections === undefined || Object.keys(sections).length === 0) {
        await agent.prompt(prompt)
      } else {
        await agent.prompt([
          { role: 'system' as const, content: '', sections, timestamp: Date.now() },
          { role: 'user' as const, content: prompt, timestamp: Date.now() },
        ])
      }
      await agent.waitForIdle()
      const final =
        soFar === ''
          ? agent.state.messages
              .filter((message) => message.role === 'assistant')
              .map(textOf)
              .join('')
              .replace(THINKING, '')
              .trim()
          : soFar
      if (final === '') throw new ModelFailure('empty_reply', '模型没有返回内容。可以重试。')
      return { text: final }
    } catch (error) {
      if (error instanceof ModelFailure) throw error
      throw piFailureOf(error, aborted)
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      unsubscribe()
    }
  }

  return {
    name: options.model,
    simulated: false,
    async complete(messages, completionOptions) {
      if (
        completionOptions?.onText !== undefined ||
        (completionOptions?.tools !== undefined && completionOptions.tools.length > 0) ||
        completionOptions?.sections !== undefined
      ) {
        return completeStream(messages, completionOptions ?? {})
      }
      let reply = await completeOnce(messages)
      let spent = reply.tokens
      if (reply.text === '' && !reply.cutOff) {
        reply = await completeOnce(messages)
        spent =
          spent === undefined && reply.tokens === undefined
            ? undefined
            : (spent ?? 0) + (reply.tokens ?? 0)
      }
      if (reply.text === '') {
        throw new ModelFailure(
          'empty_reply',
          reply.cutOff
            ? '模型把输出额度用完了，还没写出回答，多半是都花在思考上了。请调高 EPISTEME_MODEL_MAX_OUTPUT_TOKENS，或把 EPISTEME_MODEL_REASONING_EFFORT 设为 none。'
            : '模型连续两次没有返回内容。可以重试。',
        )
      }
      return spent === undefined ? { text: reply.text } : { text: reply.text, tokens: spent }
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

const SENTENCE = /[^。！？.!?\n]+[。！？.!?]?/g

/**
 * Answers by quoting the numbered excerpts it was given: no language model, no network.
 *
 * It does not understand anything. It exists so the workbench can be demonstrated and tested without a key, and it
 * follows the same reply format as a real model.
 */
export class SimulatedModel implements ModelClient {
  readonly name = 'simulated'
  readonly simulated = true

  complete(messages: readonly ModelMessage[]): Promise<ModelReply> {
    const last = messages.at(-1)?.content ?? ''
    const question = /<question>([\s\S]*?)<\/question>/.exec(last)?.[1] ?? ''
    const wanted = new Set(tokenize(question))
    const picks: { readonly n: string; readonly sentence: string; readonly hits: number }[] = []
    for (const match of last.matchAll(/<excerpt n="(\d+)"[^>]*>([\s\S]*?)<\/excerpt>/g)) {
      let best = { sentence: '', hits: 0 }
      for (const sentence of (match[2] ?? '').match(SENTENCE) ?? []) {
        // A heading repeats the question's words and answers nothing.
        if (sentence.trimStart().startsWith('#')) continue
        const hits = new Set(tokenize(sentence).filter((token) => wanted.has(token))).size
        if (hits > best.hits) best = { sentence: sentence.trim(), hits }
      }
      if (best.hits > 0) picks.push({ n: match[1] ?? '', ...best })
    }
    if (picks.length === 0) return Promise.resolve({ text: '[证据不足]' })
    const lines = picks
      .sort((left, right) => right.hits - left.hits)
      .slice(0, 2)
      .map(({ n, sentence }) => `${sentence}[${n}]`)
    return Promise.resolve({ text: lines.join('\n') })
  }
}

/** The model the environment configures, or the simulated one. Holds the key only inside the client. */
export function modelFromEnvironment(environment: NodeJS.ProcessEnv = process.env): ModelClient {
  const baseUrl = environment['EPISTEME_MODEL_BASE_URL']
  const model = environment['EPISTEME_MODEL_NAME']
  if (baseUrl === undefined || baseUrl === '' || model === undefined || model === '') {
    return new SimulatedModel()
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
      timeoutMs: positive('EPISTEME_MODEL_TIMEOUT_MS', 60_000),
      maxOutputTokens: positive('EPISTEME_MODEL_MAX_OUTPUT_TOKENS', DEFAULT_OUTPUT_TOKENS),
    }),
    {
      maxCalls: positive('EPISTEME_MODEL_MAX_CALLS', 100),
      maxTokens: positive('EPISTEME_MODEL_MAX_TOKENS', 200_000),
    },
  )
}
