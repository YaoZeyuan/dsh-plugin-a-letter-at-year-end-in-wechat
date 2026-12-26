import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { generateLetter } from './model.mjs'
import { fail, isId, LetterService } from './service.mjs'

export const name = 'a-letter-at-year-end-in-wechat'
export const inject = ['webServer', 'llm', 'agentDefaultModel']
export const PREFIX = '/wechat-year-end-letter'
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/selection.js', ['selection.js', 'text/javascript']],
  ['/styles.css', ['styles.css', 'text/css']],
])
const loopback = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i

function requireOwner(request, peer) {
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

function send(response, status, type, payload, additional = {}) {
  response.writeHead(status, {
    'Content-Type': type + '; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...additional,
  })
  response.end(payload)
}

function json(response, status, value) {
  send(response, status, 'application/json', JSON.stringify(value))
}

async function body(request) {
  if (request.headers['x-year-end-letter'] !== '1') fail(403, '请在岁末来信面板中操作')
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    fail(415, '请提交 JSON 请求')
  }
  const chunks = []
  let length = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length
    if (length > 1024 * 1024) fail(413, '所选群聊过多')
    chunks.push(chunk)
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch { /* The response below covers invalid JSON and non-object values. */ }
  fail(400, '请求参数有误')
}

export async function openLocalFile(target) {
  if (process.platform !== 'win32') fail(501, '当前平台请使用浏览器链接或下载 HTML')
  // LiteralPath receives the verified local artifact through the child's environment.
  const script = 'Invoke-Item -LiteralPath $env:DSH_YEAR_END_OPEN_PATH'
  const executable = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const args = ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden',
    '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]
  await new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      windowsHide: true, stdio: 'ignore', env: { ...process.env, DSH_YEAR_END_OPEN_PATH: target },
    })
    child.once('error', reject)
    child.once('exit', code => code === 0 ? resolve() : reject(new Error('系统无法打开此文件')))
  })
}

export function createRoute(service, open = openLocalFile) {
  return async (request, response, peer) => {
    try {
      requireOwner(request, peer)
      const url = new URL(request.url, 'http://localhost')
      if (url.pathname !== PREFIX && !url.pathname.startsWith(PREFIX + '/')) fail(404, '找不到这个岁末来信页面')
      const path = url.pathname.slice(PREFIX.length)
      const { method } = request
      if ((method === 'GET' || method === 'HEAD') && url.pathname === PREFIX) {
        response.writeHead(302, { Location: PREFIX + '/' })
        response.end()
        return
      }
      const asset = assets.get(path)
      if (asset && (method === 'GET' || method === 'HEAD')) {
        const [file, type] = asset
        const bytes = method === 'HEAD' ? undefined : await readFile(new URL('../web/' + file, import.meta.url))
        send(response, 200, type, bytes, {
          'Content-Security-Policy': "default-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'self'",
        })
        return
      }
      if (method === 'GET' && path === '/api/state') {
        json(response, 200, service.state())
        return
      }
      const letter = /^\/letters\/([^/]+)$/.exec(path)
      if (method === 'GET' && letter && isId(letter[1])) {
        const file = await service.artifact(letter[1], 'letter')
        send(response, 200, 'text/html', await readFile(file),
          url.searchParams.get('download') === '1'
            ? { 'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent('来信.html') }
            : {})
        return
      }
      if (method === 'POST') {
        const command = /^\/api\/(start|stop|sources|verify|rank|export)$/.exec(path)
        const task = /^\/api\/tasks\/([^/]+)\/(write|cancel|open|folder)$/.exec(path)
        if (command || (task && isId(task[1]))) {
          const input = await body(request)
          const action = command ? command[1] : task[2]
          if (action === 'open' || action === 'folder') {
            await open(await service.artifact(task[1], action === 'open' ? 'letter' : 'folder'))
            json(response, 200, service.state())
          } else {
            json(response, 200, await service.change(action, input, task?.[1]))
          }
          return
        }
      }
      fail(404, '找不到这个岁末来信页面')
    } catch (error) {
      if (response.headersSent || response.destroyed) return
      const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : 500
      json(response, status, { error: status === 500 ? '岁末来信未能完成本机操作' : error.message })
    }
  }
}

export function apply(ctx, config = {}) {
  const dataDir = config.dataDir || join(process.env.LOCALAPPDATA || join(homedir(), '.local', 'share'),
    'a-letter-at-year-end-in-wechat')
  const service = new LetterService({
    dataDir,
    generate: input => generateLetter(ctx, input),
    ...(config.scanLocal === false ? { discover: async () => [] } : {}),
  })
  ctx.effect(() => {
    const unregister = ctx.webServer.register({
      kind: 'prefix', path: PREFIX, auth: 'required', handler: createRoute(service),
    })
    return async () => { unregister(); await service.change('stop') }
  })
}
