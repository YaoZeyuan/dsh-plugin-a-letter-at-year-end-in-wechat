import { spawn } from 'node:child_process'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { generateLetter } from './model.js'
import type { DshModelContext } from './model.js'
import { createLetterApplication, PREFIX, sendLetterError } from './nest-letter.js'
import { fail } from './service.js'

export const name = 'a-letter-at-year-end-in-wechat'
export const inject = ['webServer', 'llm', 'agentDefaultModel']
export { PREFIX }
const loopback = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i

interface Peer {
  principal?: { kind?: string }
}

type Route = (request: IncomingMessage, response: ServerResponse, peer?: Peer) => Promise<void>

interface Context extends DshModelContext {
  effect(start: () => Promise<() => Promise<void>>): void
  webServer: {
    register(options: { kind: 'prefix'; path: string; auth: 'required'; handler: Route }): () => void
  }
}

interface Configuration {
  dataDir?: string
  scanLocal?: boolean
  /** Set false to keep the manual manifest fallback and avoid reading Weixin.exe memory. */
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
      generate: input => generateLetter(ctx, input),
      ...(config.scanLocal === false ? { discover: async () => [] } : {}),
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
