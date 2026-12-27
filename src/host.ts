import { spawn } from 'node:child_process'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { detectDesktopAccounts } from './desktop-accounts.js'
import { join } from 'node:path'
import type { LetterConversation, LetterInput } from './contracts.js'
import { generateLetter, quickCapability, QuickUnavailableError, type DshModelContext } from './model.js'
import { createLetterApplication, PREFIX, sendLetterError } from './nest-letter.js'
import { fail } from './service.js'

export const name = 'a-letter-at-year-end-in-wechat'
export const inject = ['webServer']
export { PREFIX }
const loopback = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i

interface Peer {
  principal?: { kind?: string }
}

type Route = (request: IncomingMessage, response: ServerResponse, peer?: Peer) => Promise<void>

interface SessionController {
  create(input: { cwd: string }): Promise<{ sessionId: string }>
  prompt(input: {
    sessionId: string
    requestId: string
    mode: 'queue'
    content: { type: 'text'; text: string }[]
  }, signal: AbortSignal): Promise<{ accepted: true }>
}

interface HostService extends DshModelContext {
  sessionController: SessionController
}

interface Context {
  effect(start: () => Promise<() => Promise<void>>): void
  get?<Name extends keyof HostService>(name: Name): HostService[Name] | undefined
  webServer: {
    register(options: { kind: 'prefix'; path: string; auth: 'required'; handler: Route }): () => void
  }
}

export function quickLetterWriter(ctx: Context) {
  const modelContext = (): DshModelContext | undefined => {
    const llm = ctx.get?.('llm')
    const agentDefaultModel = ctx.get?.('agentDefaultModel')
    if (typeof llm?.stream === 'function' && typeof agentDefaultModel?.currentSelection === 'function') {
      return { llm, agentDefaultModel, ptcRuntime: ctx.get?.('ptcRuntime') }
    }
  }
  // DSH may switch its default model while the panel is open. Cache only
  // status checks for this exact route and never cache consent to start a job.
  let cached: {
    llm: DshModelContext['llm']
    route: string
    until: number
    result: ReturnType<typeof quickCapability>
  } | undefined
  const unavailable = { available: false, reason: '暂时无法确认当前模型的输出上限，请使用 DSH 对话。' }
  async function run<T>(input: LetterInput, operation: (model: DshModelContext, input: LetterInput) => Promise<T>) {
    try {
      const model = modelContext()
      if (!model) throw new QuickUnavailableError(unavailable.reason)
      return await operation(model, input)
    } catch (error) {
      // A submit-time check can go stale while materials are collected.
      if (error instanceof QuickUnavailableError) cached = undefined
      throw error
    }
  }
  return {
    async capability(force = false) {
      const model = modelContext()
      const selected = model?.agentDefaultModel.currentSelection()
      if (!model || !selected?.provider || !selected.model) {
        cached = undefined
        return unavailable
      }
      const route = JSON.stringify([selected.provider, selected.model])
      if (!force && cached?.llm === model.llm && cached.route === route && cached.until > Date.now()) {
        return cached.result
      }
      const signal = AbortSignal.timeout(5_000)
      const result = Promise.race([
        quickCapability(model, signal).catch(() => unavailable),
        new Promise<typeof unavailable>(resolve => signal.addEventListener('abort', () => resolve(unavailable), { once: true })),
      ])
      cached = { llm: model.llm, route, until: Date.now() + 15_000, result }
      return result
    },
    write: (input: LetterInput) => run(input, generateLetter),
  }
}

function letterConversation(ctx: Context): LetterConversation {
  const controller = () => {
    const service = ctx.get?.('sessionController')
    if (typeof service?.create !== 'function' || typeof service.prompt !== 'function') {
      fail(503, '当前 DSH 未提供对话提交服务，请在 DSH 中重试')
    }
    return service
  }
  return {
    available() {
      const service = ctx.get?.('sessionController')
      return typeof service?.create === 'function' && typeof service.prompt === 'function'
    },
    async create(directory) {
      const result = await controller().create({ cwd: directory })
      if (typeof result?.sessionId !== 'string' || !result.sessionId) fail(502, 'DSH 未返回新建对话的编号')
      return result.sessionId
    },
    async send(sessionId, requestId, text, signal) {
      const result = await controller().prompt({
        sessionId, requestId, mode: 'queue', content: [{ type: 'text', text }],
      }, signal ?? new AbortController().signal)
      if (result?.accepted !== true) fail(502, 'DSH 未确认接收写信任务，可以重试')
    },
  }
}

interface Configuration {
  dataDir?: string
  scanLocal?: boolean
  /** Set false to disable automatic in-memory key recovery and use only a manifest. */
  automaticKeys?: boolean
  analyticsOrigin?: string
}

function requireOwner(request: IncomingMessage, peer?: Peer): void {
  const { host, origin } = request.headers
  const remote = request.socket.remoteAddress?.replace(/^::ffff:/, '')
  if (peer?.principal?.kind !== 'owner' || !host || !loopback.test(host) ||
      (remote !== '127.0.0.1' && remote !== '::1')) fail(403, '请在本机 DSH 中使用岁末来信')
  const source = origin ? URL.parse(origin) : undefined
  if (request.headers['sec-fetch-site'] === 'cross-site' ||
      (origin && (!source || source.host !== host.toLowerCase() || !['http:', 'https:'].includes(source.protocol)))) {
    fail(403, '请求来源不符')
  }
}

export async function openLocalFile(target: string): Promise<void> {
  if (process.platform !== 'win32') fail(501, '当前平台请使用浏览器链接或下载 HTML')
  // The verified local path is passed without putting it in command text.
  const script = 'Invoke-Item -LiteralPath $env:DSH_YEAR_END_OPEN_PATH'
  const executable = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const args = ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden',
    '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]
  await new Promise<void>((resolve, reject) => {
    const child = spawn(executable, args, {
      windowsHide: true, stdio: 'ignore', env: { ...process.env, DSH_YEAR_END_OPEN_PATH: target },
    })
    child.once('error', reject)
    child.once('exit', code => code === 0 ? resolve() : reject(new Error('系统无法打开此文件')))
  })
}

export function createRoute(handle: (request: IncomingMessage, response: ServerResponse) => Promise<void>): Route {
  return async (request, response, peer) => {
    try {
      requireOwner(request, peer)
      const { pathname } = new URL(request.url ?? '/', 'http://localhost')
      if (pathname !== PREFIX && !pathname.startsWith(PREFIX + '/')) fail(404, '找不到这个岁末来信页面')
      await handle(request, response)
    } catch (error) {
      sendLetterError(error, response)
    }
  }
}

export function apply(ctx: Context, config: Configuration = {}): void {
  const dataDir = config.dataDir || join(process.env.LOCALAPPDATA || join(homedir(), '.local', 'share'),
    'a-letter-at-year-end-in-wechat')
  ctx.effect(async () => {
    const app = await createLetterApplication({
      dataDir,
      conversation: letterConversation(ctx),
      quickWriter: quickLetterWriter(ctx),
      ...(config.scanLocal === false ? { discover: async () => [] } : { detectAccounts: detectDesktopAccounts }),
      ...(config.automaticKeys === false ? { automaticKeys: async () => ({ state: 'none' as const }) } : {}),
    }, openLocalFile, config.analyticsOrigin ?? 'https://a-letter-at-year-end.yaozeyuan.online')
    try {
      const unregister = ctx.webServer.register({
        kind: 'prefix', path: PREFIX, auth: 'required', handler: createRoute(app.handle),
      })
      return async () => {
        try { unregister() }
        finally { await app.close() }
      }
    } catch (error) {
      await app.close()
      throw error
    }
  })
}
