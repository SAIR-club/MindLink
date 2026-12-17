import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  budgeted,
  DEFAULT_OUTPUT_TOKENS,
  ModelFailure,
  NoModelFailure,
  remoteModel,
  withoutKeys,
  type ModelClient,
} from './model.js'
import { replaceFile } from './replace-file.js'

/**
 * The model the person chose on the page, kept in a small file beside the graph, and a client that follows it.
 *
 * The environment still wins: a model configured there is shown and cannot be changed from the page. The key is
 * written only to that file (owner-readable where the system supports it) and never sent back to any page.
 */

export interface SavedModel {
  readonly baseUrl: string
  readonly model: string
  readonly apiKey?: string
  readonly reasoningEffort?: string
}

/** What a page may see of the settings: never the key itself. */
export interface ModelSettingsView {
  readonly name: string
  readonly simulated: boolean
  /** `environment`: fixed by EPISTEME_MODEL_*; `settings`: chosen on the page; `none`: no model yet. */
  readonly source: 'environment' | 'settings' | 'none'
  readonly baseUrl?: string
  readonly model?: string
  readonly hasKey: boolean
  readonly reasoningEffort?: string
}

const LIMITS = { maxCalls: 100, maxTokens: 200_000 }
/** Silence allowed before the first token; see `RemoteModelOptions.timeoutMs`. */
const TIMEOUT_MS = 60_000
/** A check of the connection: one short question, one short answer. */
const PROBE = [{ role: 'user' as const, content: '只回答一个字：好' }]

/** What a check of the settings found wrong, in words that say what to fix on the page. */
export type ModelCheckProblem =
  | 'unreachable'
  | 'wrong_address'
  | 'key_rejected'
  | 'model_unknown'
  | 'timeout'
  | 'not_compatible'
  | 'rate_limited'
  | 'empty_reply'
  | 'busy'
  | 'unavailable'

export type ModelCheck =
  | { readonly ok: true; readonly model: string; readonly milliseconds: number }
  | { readonly ok: false; readonly problem: ModelCheckProblem; readonly message: string }

/** A check waits less than an answer does, in all: a wrong address should not keep the page waiting a minute. */
const CHECK_TIMEOUT_MS = 20_000

/**
 * Says what a failed call means for the form. The model's own messages point at environment variables; here they
 * name the field to fix. The service's words are shown only where nothing plainer fits, with the key taken out.
 */
export function diagnose(
  error: unknown,
  apiKey?: string,
): { readonly problem: ModelCheckProblem; readonly message: string } {
  if (!(error instanceof ModelFailure)) {
    return { problem: 'unavailable', message: '服务出错了，请重试。' }
  }
  const detail = error.detail ?? ''
  switch (error.code) {
    case 'timeout':
      return {
        problem: 'timeout',
        message: '等了很久没有回应。请检查服务地址；本机模型第一次加载会慢一些，可以再试一次。',
      }
    case 'unauthorized':
      return {
        problem: 'key_rejected',
        message: '服务拒绝了这个密钥。请检查密钥是否填对、是否还有效、是不是这个服务的密钥。',
      }
    case 'rate_limited':
      return {
        problem: 'rate_limited',
        message: '服务说请求太多或额度不足。密钥本身能用；请稍后再试，或检查账户余额。',
      }
    case 'empty_reply':
      return {
        problem: 'empty_reply',
        message: '连上了，但模型没有写出回答。如果是思考型模型，勾上“关掉思考”再试。',
      }
    case 'budget_exhausted':
      return { problem: 'unavailable', message: error.message }
    case 'unavailable':
      break
  }
  if (
    /connection error|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|ECONNRESET|bad port|fetch failed|certificate|self.signed/i.test(
      detail,
    )
  ) {
    return {
      problem: 'unreachable',
      message: '连不上这个服务地址。请检查地址有没有拼错；本机模型请确认 Ollama 已经启动。',
    }
  }
  if (/^\s*(400|404|422)\b/.test(detail) && /model/i.test(detail)) {
    return {
      problem: 'model_unknown',
      message: '服务不认识这个模型名。请对照服务商的文档，检查模型名的拼写和大小写。',
    }
  }
  if (/^\s*(404|405)\b/.test(detail)) {
    return {
      problem: 'wrong_address',
      message: '这个地址上没有对话接口。兼容 OpenAI 的地址通常以 /v1 结尾，请对照服务商的文档。',
    }
  }
  if (/without finish_reason|unexpected token|not valid json|invalid json|<html/i.test(detail)) {
    return {
      problem: 'not_compatible',
      message: '这个地址有回应，但不是兼容 OpenAI 的接口。请检查服务地址。',
    }
  }
  // The client already took its own key out (`remoteModel`); this is for a key it never had, and for the pattern.
  const said = withoutKeys(detail, apiKey).slice(0, 160)
  return {
    problem: 'unavailable',
    message: said === '' ? '服务暂时不可用，请稍后再试。' : `服务出错了：${said}`,
  }
}

function clientFor(
  saved: SavedModel,
  timeoutMs = TIMEOUT_MS,
  totalTimeoutMs?: number,
): ModelClient {
  return budgeted(
    remoteModel({
      baseUrl: saved.baseUrl,
      model: saved.model,
      ...(saved.apiKey === undefined ? {} : { apiKey: saved.apiKey }),
      ...(saved.reasoningEffort === undefined ? {} : { reasoningEffort: saved.reasoningEffort }),
      timeoutMs,
      ...(totalTimeoutMs === undefined ? {} : { totalTimeoutMs }),
      maxOutputTokens: DEFAULT_OUTPUT_TOKENS,
    }),
    LIMITS,
  )
}

/** Fails with a message that names what to fix in the form. */
function onPage(error: unknown, apiKey?: string): unknown {
  if (!(error instanceof ModelFailure)) return error
  return new ModelFailure(error.code, diagnose(error, apiKey).message)
}

function savedFrom(value: unknown): SavedModel | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  const string = (key: string): string | undefined =>
    typeof record[key] === 'string' && record[key] !== '' ? record[key] : undefined
  const baseUrl = string('baseUrl')
  const model = string('model')
  if (baseUrl === undefined || model === undefined) return undefined
  const apiKey = string('apiKey')
  const reasoningEffort = string('reasoningEffort')
  return {
    baseUrl,
    model,
    ...(apiKey === undefined ? {} : { apiKey }),
    ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
  }
}

/**
 * The model a service runs with, and whether the page may change it.
 *
 * On one person's own service the page may choose the model. A shared service has one model for everyone, so no
 * signed-in person may change or clear it: it comes from EPISTEME_MODEL_* or a `model.json` the person running the
 * service put beside the graph, and the page settings are not offered at all (their routes answer `not_found`).
 */
export async function serviceModel(options: {
  readonly file: string
  readonly fromEnvironment?: ModelClient
  readonly shared: boolean
}): Promise<{ readonly model: ModelClient; readonly modelSettings?: ModelSettings }> {
  const model = await ModelSettings.open(options.file, options.fromEnvironment, options.shared)
  return options.shared ? { model } : { model, modelSettings: model }
}

/** A model whose provider can change while the service runs. Every call goes to the current one. */
export class ModelSettings implements ModelClient {
  #client: ModelClient | undefined
  #saved: SavedModel | undefined
  #checking = false

  private constructor(
    readonly file: string,
    readonly fromEnvironment: ModelClient | undefined,
    saved: SavedModel | undefined,
    /** On a shared service nobody sets the model from the page, so a missing one is not theirs to set. */
    readonly shared: boolean,
  ) {
    this.#saved = saved
    this.#client = fromEnvironment ?? (saved === undefined ? undefined : clientFor(saved))
  }

  /**
   * `fromEnvironment` is the model EPISTEME_MODEL_* configures, if any. A settings file that cannot be read is
   * ignored, so a damaged file never stops the service; saving again replaces it.
   */
  static async open(
    file: string,
    fromEnvironment?: ModelClient,
    shared = false,
  ): Promise<ModelSettings> {
    let saved: SavedModel | undefined
    try {
      saved = savedFrom(JSON.parse(await readFile(file, 'utf8')))
    } catch {
      saved = undefined
    }
    return new ModelSettings(file, fromEnvironment, saved, shared)
  }

  get name(): string {
    return this.#client?.name ?? '未设置'
  }

  get simulated(): boolean {
    return this.#client?.simulated ?? false
  }

  complete(...args: Parameters<ModelClient['complete']>): ReturnType<ModelClient['complete']> {
    if (this.#client === undefined) {
      return Promise.reject(new NoModelFailure(!this.shared))
    }
    return this.#client.complete(...args)
  }

  view(): ModelSettingsView {
    if (this.fromEnvironment !== undefined) {
      return {
        name: this.name,
        simulated: this.simulated,
        source: 'environment',
        hasKey: false,
      }
    }
    const saved = this.#saved
    if (saved === undefined) {
      return { name: this.name, simulated: false, source: 'none', hasKey: false }
    }
    return {
      name: this.name,
      simulated: false,
      source: 'settings',
      baseUrl: saved.baseUrl,
      model: saved.model,
      hasKey: saved.apiKey !== undefined,
      ...(saved.reasoningEffort === undefined ? {} : { reasoningEffort: saved.reasoningEffort }),
    }
  }

  /**
   * Tries the model with one short question and keeps it only if it answers. `apiKey` undefined keeps the saved
   * key when the address is unchanged; an empty string removes it. A failure leaves everything as it was.
   */
  async save(next: {
    readonly baseUrl: string
    readonly model: string
    readonly apiKey?: string
    readonly reasoningEffort?: string
  }): Promise<ModelSettingsView> {
    if (this.fromEnvironment !== undefined) {
      throw new ModelFailure(
        'unauthorized',
        '模型由环境变量 EPISTEME_MODEL_* 指定，不能在这里修改。',
      )
    }
    const saved = this.#settingsFrom(next)
    const client = clientFor(saved)
    try {
      await client.complete(PROBE)
    } catch (error) {
      throw onPage(error, saved.apiKey)
    }
    await this.#write(saved)
    this.#saved = saved
    this.#client = client
    return this.view()
  }

  /**
   * Asks one short question with these settings, without keeping them, and says how it went. The key follows the
   * same rule as saving. With a model from the environment, that model is tried and `next` is not used. One check
   * runs at a time; another asked meanwhile is turned away rather than sent.
   */
  async check(next?: {
    readonly baseUrl: string
    readonly model: string
    readonly apiKey?: string
    readonly reasoningEffort?: string
  }): Promise<ModelCheck> {
    if (this.#checking) {
      return { ok: false, problem: 'busy', message: '上一次还没试完，请稍等。' }
    }
    let client: ModelClient
    let apiKey: string | undefined
    if (this.fromEnvironment !== undefined) {
      client = this.fromEnvironment
    } else if (next !== undefined) {
      const settings = this.#settingsFrom(next)
      client = clientFor(settings, CHECK_TIMEOUT_MS, CHECK_TIMEOUT_MS)
      apiKey = settings.apiKey
    } else {
      return { ok: false, problem: 'unavailable', message: '先填服务地址和模型名。' }
    }
    this.#checking = true
    const started = performance.now()
    try {
      await client.complete(PROBE)
      return { ok: true, model: client.name, milliseconds: Math.round(performance.now() - started) }
    } catch (error) {
      if (!(error instanceof ModelFailure)) throw error
      return { ok: false, ...diagnose(error, apiKey) }
    } finally {
      this.#checking = false
    }
  }

  /** Left out, the key is the saved one while the address stays the same; an empty string means none. */
  #settingsFrom(next: {
    readonly baseUrl: string
    readonly model: string
    readonly apiKey?: string
    readonly reasoningEffort?: string
  }): SavedModel {
    const keptKey =
      next.apiKey === undefined && this.#saved?.baseUrl === next.baseUrl
        ? this.#saved.apiKey
        : next.apiKey
    return {
      baseUrl: next.baseUrl,
      model: next.model,
      ...(keptKey === undefined || keptKey === '' ? {} : { apiKey: keptKey }),
      ...(next.reasoningEffort === undefined || next.reasoningEffort === ''
        ? {}
        : { reasoningEffort: next.reasoningEffort }),
    }
  }

  /** Back to no model; the file and its key are removed. */
  async clear(): Promise<ModelSettingsView> {
    if (this.fromEnvironment !== undefined) {
      throw new ModelFailure(
        'unauthorized',
        '模型由环境变量 EPISTEME_MODEL_* 指定，不能在这里修改。',
      )
    }
    await rm(this.file, { force: true })
    this.#saved = undefined
    this.#client = undefined
    return this.view()
  }

  async #write(saved: SavedModel): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true })
    const temporary = `${this.file}.${process.pid}.tmp`
    await writeFile(temporary, `${JSON.stringify(saved, null, 2)}\n`, { mode: 0o600 })
    // Windows does not apply the mode; the file then keeps its folder's permissions.
    await chmod(temporary, 0o600).catch(() => undefined)
    await replaceFile(temporary, this.file)
  }
}
