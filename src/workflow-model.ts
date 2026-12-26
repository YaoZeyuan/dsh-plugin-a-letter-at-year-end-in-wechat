import { setTimeout as delay } from 'node:timers/promises'

interface Route { provider: string; model: string; reasoningEffort?: string }
interface Config extends Route { maxTokens?: number }
interface Info {
  defaultMaxTokens?: number
  context?: { contextWindow?: number }
  reasoning?: { efforts?: readonly { id: string }[] }
}
export interface Prompt {
  system: string
  messages: Array<{ role: 'user'; content: Array<{ type: 'text'; text: string }> }>
}
interface Failure { code?: string; providerRetryAfterMs?: number; status?: number }
type Usage = { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number }
type Chunk =
  | { type: 'text-delta'; index: number; text: string }
  | { type: 'block-end'; index: number; block: { type: string; text?: string } }
  | { type: 'finish'; reason: { kind: string; maxTokens?: number; failure?: Failure } }
  | { type: 'usage'; usage: Usage }
  | { type: 'block-start' | 'reasoning-delta' | 'tool-call-delta' }
interface Stream {
  stream(request: Config & Prompt & { signal: AbortSignal }): AsyncIterable<Chunk>
}
interface Prepared extends Stream { config: Config; context?: Info['context'] }
export interface DshModelContext {
  agentDefaultModel: { currentSelection(): Route | null | undefined }
  llm: Stream & {
    resolveModelInfo?(provider: string, model: string, signal?: AbortSignal): Promise<Info>
    prepareCall?(route: Route, signal?: AbortSignal): Promise<Prepared>
  }
}

export type Stage = '摘记' | '合并' | '写信'
export class QuickUnavailableError extends Error {}
const missing = '未能确认当前模型的最大输出额度，已为你选择 DSH 对话。'
const valid = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0

export function inputBudget(maxTokens: number, context?: number) {
  if (!valid(maxTokens)) throw new QuickUnavailableError(missing)
  return Math.floor(Math.min(maxTokens, valid(context) ? context : maxTokens) * 0.30)
}

// Count Unicode code points, including the actual prompt's JSON framing and escapes.
export function characters(text: string) {
  let n = 0
  for (const _ of text) n++
  return n
}
export const inputSize = (prompt: Prompt) => characters(JSON.stringify(prompt))

async function metadata(ctx: DshModelContext, route: Route, signal: AbortSignal) {
  const { llm } = ctx
  let info: Info | undefined
  if (llm.resolveModelInfo) {
    try { info = await llm.resolveModelInfo(route.provider, route.model, signal) }
    catch { signal.throwIfAborted() }
  }
  if (!valid(info?.defaultMaxTokens) && llm.prepareCall) {
    const prepared = await llm.prepareCall(route, signal)
    info = { ...info, defaultMaxTokens: prepared.config.maxTokens, context: prepared.context ?? info?.context }
  }
  if (!valid(info?.defaultMaxTokens)) throw new QuickUnavailableError(missing)
  return { maxTokens: info.defaultMaxTokens, context: info.context?.contextWindow,
    efforts: info.reasoning?.efforts?.map(item => item.id) ?? [] }
}

// A metadata provider may never resolve, even after cancellation. This timeout
// applies to discovery only, never to generation or a running task.
async function lookup<T>(signal: AbortSignal, work: (lookupSignal: AbortSignal) => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  const timer = new AbortController()
  const scoped = AbortSignal.any([signal, timer.signal])
  const timeout = setTimeout(() => timer.abort(), 5000)
  let rejectLookup: (reason: unknown) => void
  const stopped = new Promise<never>((_, reject) => { rejectLookup = reject })
  const stop = () => rejectLookup(scoped.reason)
  scoped.addEventListener('abort', stop, { once: true })
  try {
    return await Promise.race([stopped, work(scoped)])
  } finally {
    clearTimeout(timeout)
    scoped.removeEventListener('abort', stop)
  }
}

export async function resolveRoute(ctx: DshModelContext, signal: AbortSignal) {
  signal.throwIfAborted()
  try {
    const selected = ctx.agentDefaultModel.currentSelection()
    if (!selected?.provider || !selected.model) throw new QuickUnavailableError(missing)
    const route = { provider: selected.provider, model: selected.model }
    const info = await lookup(signal, scope => metadata(ctx, route, scope))
    signal.throwIfAborted()
    return { ...info, route, effort: selected.reasoningEffort, budget: inputBudget(info.maxTokens, info.context) }
  } catch {
    signal.throwIfAborted()
    throw new QuickUnavailableError(missing)
  }
}

export async function quickCapability(ctx: DshModelContext, signal = new AbortController().signal) {
  try {
    await resolveRoute(ctx, signal)
    return { available: true }
  } catch {
    signal.throwIfAborted()
    return { available: false, reason: missing }
  }
}

type BoundRoute = Awaited<ReturnType<typeof resolveRoute>>
type Cause = 'context' | 'limit' | 'temporary' | 'throttle' | 'blocked'
export class RequestProblem extends Error {
  constructor(readonly kind: Cause, message: string, readonly retryMs?: number) { super(message) }
}

function providerProblem(failure?: Failure) {
  switch (failure?.code) {
    case 'CONTEXT_WINDOW_EXCEEDED': return new RequestProblem('context', '当前材料超出了模型的上下文窗口。')
    case 'AUTH': return new RequestProblem('blocked', '请先在 DSH 重新登录模型服务，再继续写信。')
    case 'QUOTA': return new RequestProblem('blocked', '模型额度不足，已保留笔记。请在 DSH 检查额度后继续。')
    case 'RATE_LIMIT': return new RequestProblem('throttle', '模型请求较多，已保留笔记，请稍后继续。', failure.providerRetryAfterMs)
    case 'NETWORK': case 'TIMEOUT': case 'SERVER': case 'ECONNRESET': case 'ETIMEDOUT':
      return new RequestProblem('temporary', '暂时没能连接模型，已保留笔记，请稍后继续。')
    default:
      if (failure?.status === 429) return providerProblem({ ...failure, code: 'RATE_LIMIT' })
      return new RequestProblem('blocked', 'DSH 模型调用失败，请检查默认模型配置后继续。')
  }
}

// One pool per plugin process, shared by initial attempts, retries and all stages.
export const concurrency = 32
class Pool {
  private busy = 0
  private waiters: (() => void)[] = []
  async enter(signal: AbortSignal) {
    signal.throwIfAborted()
    if (this.busy < concurrency) { this.busy++; return }
    await new Promise<void>((resolve, reject) => {
      const grant = () => { signal.removeEventListener('abort', cancel); resolve() }
      const cancel = () => {
        this.waiters.splice(this.waiters.indexOf(grant), 1)
        reject(signal.reason)
      }
      this.waiters.push(grant)
      signal.addEventListener('abort', cancel, { once: true })
    })
  }
  leave() {
    const next = this.waiters.shift()
    if (next) next()
    else this.busy--
  }
}
const pool = new Pool()

// A letter service runs one task at a time. Back off the entire route on a 429.
export class WorkflowClient {
  active = 0
  private ceiling = concurrency
  private resumeAfter = 0
  private successes = 0
  private stopped?: RequestProblem
  private readonly stopWait = new AbortController()
  private ready: (() => void)[] = []
  constructor(private ctx: DshModelContext, readonly model: BoundRoute,
    private signal: AbortSignal, private log: (entry: object) => Promise<void>) {}

  effort(stage: Stage) {
    const { efforts, effort } = this.model
    if (stage !== '写信' && efforts.includes('off')) return 'off'
    return effort && efforts.includes(effort) ? effort : undefined
  }

  private async acquire() {
    for (;;) {
      this.signal.throwIfAborted()
      if (this.stopped) throw this.stopped
      const wait = this.resumeAfter - Date.now()
      if (wait > 0) {
        const signal = AbortSignal.any([this.signal, this.stopWait.signal])
        await delay(Math.min(wait, 30000), undefined, { signal }).catch(error => {
          if (!this.stopped) throw error
        })
        continue
      }
      if (this.active >= this.ceiling) {
        await new Promise<void>(resolve => this.ready.push(resolve))
        continue
      }
      await pool.enter(this.signal)
      if (!this.stopped && !this.signal.aborted && Date.now() >= this.resumeAfter && this.active < this.ceiling) {
        this.active++
        return
      }
      pool.leave()
    }
  }

  private restrict(problem: RequestProblem, attempt: number) {
    if (problem.kind === 'blocked' || (problem.kind === 'throttle' && attempt > 1)) {
      this.stopped = problem
      this.stopWait.abort()
      return
    }
    if (problem.kind !== 'throttle') return
    const now = Date.now()
    if (now >= this.resumeAfter) this.ceiling = Math.max(1, Math.floor(this.ceiling / 2))
    this.successes = 0
    this.resumeAfter = Math.max(this.resumeAfter, now +
      (valid(problem.retryMs) ? problem.retryMs : 1000 + Math.floor(Math.random() * 500)))
  }

  async complete(stage: Stage, batch: string, prompt: Prompt, attempt: number) {
    const { signal, ctx, model } = this
    const started = Date.now()
    const size = inputSize(prompt)
    if (size > model.budget) throw new RequestProblem('context', '这段材料超出了当前输入预算。')
    await this.acquire()
    const dispatch = Date.now()
    const effort = this.effort(stage)
    const route = { ...model.route, ...(effort ? { reasoningEffort: effort } : {}) }
    let reason: string | undefined
    let lowered: number | undefined
    let usage: Usage | undefined
    let maxTokens = model.maxTokens
    let budget = model.budget
    let outcome = 'error'
    const active = this.active
    try {
      signal.throwIfAborted()
      const prepared = ctx.llm.prepareCall ? await lookup(signal, scope => ctx.llm.prepareCall!(route, scope)) : undefined
      const latest = prepared
        ? { maxTokens: prepared.config.maxTokens, context: prepared.context?.contextWindow }
        : await lookup(signal, scope => metadata(ctx, model.route, scope))
      if (!valid(latest.maxTokens)) throw new RequestProblem('blocked', '当前模型额度有变，已暂停。请重新选择写法。')
      maxTokens = latest.maxTokens
      budget = inputBudget(maxTokens, latest.context ?? model.context)
      if (size > budget) throw new RequestProblem('context', '模型可用额度减少，请用更小的批次继续。')
      signal.throwIfAborted()
      const stream = (prepared ?? ctx.llm).stream({ ...(prepared?.config ?? route), ...prompt, signal })
      const blocks = new Map<number, string>()
      for await (const chunk of stream) {
        signal.throwIfAborted()
        if (chunk.type === 'text-delta') blocks.set(chunk.index, (blocks.get(chunk.index) ?? '') + chunk.text)
        if (chunk.type === 'block-end' && chunk.block.type === 'text' && typeof chunk.block.text === 'string') {
          blocks.set(chunk.index, chunk.block.text)
        }
        if (chunk.type === 'usage') usage = chunk.usage
        if (chunk.type === 'finish') {
          reason = chunk.reason.kind
          if (reason === 'error' || reason === 'aborted') throw providerProblem(chunk.reason.failure)
          if (reason === 'max-tokens') {
            lowered = chunk.reason.maxTokens
            throw new RequestProblem(valid(lowered) ? 'context' : 'limit',
              'DSH 模型输出达到上限，未完成' + stage + '。已保存完整笔记，可以继续或交给 DSH 对话。')
          }
        }
      }
      signal.throwIfAborted()
      const text = [...blocks].sort(([left], [right]) => left - right).map(([, value]) => value).join('\n').trim()
      if (reason !== 'stop' || !text) throw new RequestProblem('temporary', 'DSH 模型没有返回完整正文，请稍后继续。')
      if (this.ceiling < concurrency && ++this.successes >= this.ceiling) {
        this.successes = 0
        this.ceiling++
      }
      outcome = 'ok'
      return text
    } catch (error) {
      signal.throwIfAborted()
      const failure = (error as { failure?: Failure } | null)?.failure ?? error as Failure
      const problem = error instanceof RequestProblem ? error : providerProblem(failure)
      outcome = problem.kind
      this.restrict(problem, attempt)
      throw problem
    } finally {
      this.active--
      pool.leave()
      for (const wake of this.ready.splice(0)) wake()
      await this.log({ stage, batch, attempt, active, limit: this.ceiling, inputEstimate: size, budget,
        maxTokens, lowered, reason, outcome: signal.aborted ? 'cancelled' : outcome,
        queuedMs: dispatch - started, elapsedMs: Date.now() - dispatch,
        inputTokens: usage?.inputTokens, outputTokens: usage?.outputTokens, cacheReadTokens: usage?.cacheReadTokens })
    }
  }
}
