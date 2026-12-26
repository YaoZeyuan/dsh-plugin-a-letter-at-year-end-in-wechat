// node test/flow-preview.mjs 3102  →  http://127.0.0.1:3102/?scene=compose
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { renderLetter } from '../dist/letter-html.js'

const port = Number(process.argv[2])
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('node test/flow-preview.mjs <port>')
const web = join(import.meta.dirname, '..', 'dist', 'web')
const base = '/dsh/wechat-year-end-letter/'
const origin = 'http://127.0.0.1:' + port
const pages = new Map()
const accounts = ['南枝', '林间小鹿'].map((label, i) => ({ id: 'demo-' + i, account: 'demo_only_' + i, label }))
const groups = ['小满', '有空回家吃饭', '山野手记', '旧书交换所', '阿宁', '巷口咖啡馆', '下班去打球', '春天见',
  '今晚读什么', '北方来信', '周末厨房', '新年好'].map((name, i) =>
  ({ id: 'chat-' + i, kind: [0, 4].includes(i) ? 'private' : 'group', name,
    count: [1830, 1575, 1295, 1020, 780, 665, 555, 480, 470, 455, 445, 430][i] }))
const range = { start: '2026-01-01', end: '2026-12-26' }
const rank = (dates = range) => ({ id: randomUUID(), ...dates, status: 'completed', progress: { checked: 36, total: 36 }, groups })
const record = (attrs = {}) => ({ id: randomUUID(), createdAt: '2026-12-26T09:16:00Z', groupCount: 8,
  title: '2026-01-01 至 2026-12-26', status: 'ready', hasMaterials: true, hasLetter: false, ...attrs })
const writing = (stage = 'reading') => ({ status: 'writing', stage, hasLetter: false,
  progress: stage === 'reading' ? { checked: 15, total: 24, active: 9 }
    : stage === 'merging' ? { checked: 2, total: 4, active: 2, round: 1 } : undefined })
const complete = { status: 'completed', hasLetter: true }
const free = { mode: 'free', status: 'submitted', sessionId: 'session-preview' }

function scene(name) {
  const arrival = ['boot', 'construction', 'account', 'multi', 'missing', 'inactive', 'unknown', 'consent'].includes(name)
  const accountStatus = ['missing', 'inactive', 'unknown'].includes(name) ? name : 'active'
  const state = {
    running: !['boot', 'construction'].includes(name), startSupported: name !== 'construction', accountStatus,
    sources: accountStatus !== 'active' ? [] : accounts.slice(0, name === 'multi' ? 2 : 1),
    verified: arrival ? undefined : accounts[0], validating: false, tasks: [], savedLetters: [],
    quickAvailable: name !== 'no-limit', handoffAvailable: true, rank: arrival || name === 'blank' ? undefined : rank(),
    quickUnavailableReason: name === 'no-limit' ? '当前模型没有提供输出上限，请使用 DSH 对话。' : undefined,
  }
  const example = {
    quick: { mode: 'quick', quick: writing() }, free, done: { mode: 'quick', quick: complete },
    interrupted: { mode: 'quick', quick: { status: 'failed', stage: 'reading', hasLetter: false,
      progress: { checked: 18, total: 24 }, error: '有一段没能读完，其他笔记都已保存。' } },
    merging: { mode: 'quick', quick: writing('merging') }, writing: { mode: 'quick', quick: writing('writing') },
    ready: {}, collect: { mode: 'quick', status: 'exporting', hasMaterials: false, stage: 'writing', progress: { checked: 4300, total: 16428 } },
  }
  const detail = Object.hasOwn(example, name)
  if (detail) state.tasks.push(record(example[name]))
  if (['archive', 'letters', 'tasks', 'no-limit'].includes(name)) {
    state.tasks.push(record(), record({ title: '2025-01-01 至 2025-12-31', groupCount: 12,
      createdAt: '2026-01-01T02:35:00Z', ...free, ...complete, quick: complete }))
  }
  const path = !state.running ? '' : detail ? 'tasks/' + state.tasks[0].id : 'workspace'
  return { state, path }
}

function update(state, action, input) {
  if (action === 'logout') Object.assign(state, { verified: undefined, rank: undefined })
  if (action === 'stop') Object.assign(state, { running: false, verified: undefined, rank: undefined })
  if (['start', 'detect', 'sources/discover'].includes(action)) {
    Object.assign(state, { running: true, accountStatus: 'active', sources: accounts.slice(0, 1) })
  }
  if (action === 'prepare' && input.consent) state.verified = state.sources.find(source => source.id === input.id)
  if (action === 'rank') state.rank = rank({ start: input.start, end: input.end })
  const [, id, command] = action.split('/')
  let task = state.tasks.find(item => item.id === id)
  if (action === 'export' || command === 'resume') {
    task = record({ title: task?.title ?? state.rank.start + ' 至 ' + state.rank.end, archiveId: task?.id,
      groupCount: task?.groupCount ?? input.groupIds.length, mode: input.mode })
    state.tasks.unshift(task)
  }
  if (task) {
    if (command === 'delete' && input.confirm) state.tasks = state.tasks.filter(item => item !== task)
    if (command === 'cancel') {
      if (task.quick?.status === 'writing') task.quick = { status: 'cancelled', hasLetter: false }
      else task.status = 'cancelled'
    }
    if (input.mode === 'free' || command === 'handoff') Object.assign(task, free)
    if (input.mode === 'quick' || command === 'quick') {
      task.quick = writing()
      const pending = task.quick
      ;['merging', 'writing', 'rendering', 'complete'].forEach((phase, i) => {
        setTimeout(() => {
          if (task.quick !== pending || !state.running) return
          if (phase === 'complete') task.quick = complete
          else Object.assign(pending, writing(phase))
        }, 2000 * (i + 1))
      })
    }
  }
  state.savedLetters = state.tasks.filter(item => item.hasLetter || item.quick?.hasLetter)
    .map(item => ({ ...item, hasMaterials: false, status: 'completed' }))
  return state
}

function parent(name) {
  const id = randomUUID()
  const { state, path } = scene(name)
  if (pages.size >= 100) pages.delete(pages.keys().next().value)
  pages.set(id, state)
  const selectors = { archive: '#archives', letters: '#history',
    tasks: '#history', choices: '#adjust-groups', confirm: '#write-letter',
    consent: '#verify' }
  const selector = Object.hasOwn(selectors, name) ? selectors[name] : ''
  return `<!doctype html><meta charset="utf-8"><title>岁末来信 · 交互预览</title>
    <style>html,body,iframe{width:100%;height:100%;margin:0;display:block;border:0}</style>
    <iframe title="岁末来信" name="${id}" src="${base}${path}"></iframe>
    <script>
      const frame = document.querySelector('iframe')
      addEventListener('message', ({ source, origin, data }) => {
        if (source !== frame.contentWindow || origin !== location.origin) return
        const reply = data.type === 'year-end-letter:pick-directory'
          ? { type: 'year-end-letter:directory-result', status: 'picked', directory: 'demo-only' }
          : { type: 'year-end-letter:session-result', status: 'opened' }
        source.postMessage({ ...reply, requestId: data.requestId }, origin)
      })
      const selector = ${JSON.stringify(selector)}
      if (selector) frame.onload = () => {
        const click = target => {
          const button = frame.contentDocument.querySelector(target)
          if (!button || button.disabled) return requestAnimationFrame(() => click(target))
          button.click()
        }
        click(selector)
        if (${name === 'tasks'}) click('.shelf-tabs button:nth-child(3)')
      }
    </script>`
}

const types = { css: 'text/css', js: 'text/javascript', svg: 'image/svg+xml', webp: 'image/webp', png: 'image/png', woff2: 'font/woff2' }
createServer(async (req, res) => {
  const url = URL.parse(req.url, origin)
  const send = (body, type = 'text/html; charset=utf-8', status = 200) => {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'self'" })
    res.end(body)
  }
  if (!url || req.headers.host !== url.host || url.origin !== origin) return send('', 'text/plain', 403)
  try {
    if (url.pathname === '/') return send(parent(url.searchParams.get('scene') || 'compose'))
    if (!url.pathname.startsWith(base)) return send('', 'text/plain', 404)
    const path = url.pathname.slice(base.length)
    const asset = /^assets\/[\w-]+\.(js|css|webp|svg|png|woff2)$/.exec(path)
    if (asset) return send(await readFile(join(web, path)), types[asset[1]])
    if (path.startsWith('api/')) {
      const state = pages.get(req.headers['x-preview-id'])
      if (!state) return send('{}', 'application/json', 404)
      let text = ''
      for await (const chunk of req) {
        text += chunk
        if (text.length > 1024 * 1024) return send('', 'text/plain', 413)
      }
      const output = path === 'api/analytics' ? {} : update(state, path.slice(4), JSON.parse(text || '{}'))
      return send(JSON.stringify(output), 'application/json')
    }
    if (/^letters\/[\da-f-]+$/.test(path)) {
      const task = [...pages.values()].flatMap(snapshot => snapshot.tasks).find(item => item.id === path.slice('letters/'.length))
      return send(renderLetter(
        '南枝，见字如面。\n\n那年冬天，天一放晴，你就把阳台上的薄荷搬到了窗边。你说，等春天到了，要分给朋友们，一人一小盆。\n\n愿来年，你也记得给自己留一盆。',
        { dateRange: task?.title },
      ))
    }
    if (!path || path === 'workspace' || /^tasks\/[\da-f-]+$/.test(path)) {
      const html = await readFile(join(web, 'index.html'), 'utf8')
      // Each iframe keeps its own synthetic session across Vue Router navigation.
      return send(html.replace('<head>', `<head><script>
        const request = window.fetch.bind(window)
        window.fetch = (url, opts = {}) => request(url, { ...opts, headers: { ...opts.headers, 'X-Preview-ID': window.name } })
      </script>`))
    }
  } catch {}
  send('', 'text/plain', 404)
}).listen(port, '127.0.0.1', () => console.log(origin + '/?scene=compose'))
