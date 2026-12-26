import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createFixture } from './data-fixture.mjs'

const url = new URL(process.argv[2] || 'http://127.0.0.1:3088')
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), '使用本机 DSH 服务')
const base = '/dsh/wechat-year-end-letter'
const root = await mkdtemp(join(tmpdir(), 'dsh-year-end-smoke-'))
const fixture = await createFixture(root)
const dataLocation = join(root, 'xwechat_files')
const accountDirectory = join(dataLocation, fixture.source.account)
await mkdir(accountDirectory, { recursive: true })
await rename(fixture.source.databasePath, join(accountDirectory, 'db_storage'))
const format = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
})
const start = format.format(fixture.bounds.start)
const end = format.format(fixture.bounds.end - 1)
const downloadName = end.slice(0, 4) + '岁末来信-合成账号亲启.html'
const signal = AbortSignal.timeout(180_000)

async function request(path, body, { denied = false, download = false } = {}) {
  const cookie = process.env.YEAR_END_LETTER_SMOKE_COOKIE
  const headers = cookie ? { Cookie: cookie } : {}
  const response = await fetch(new URL(base + path, url), body === undefined ? { signal, headers } : {
    method: 'POST', signal, headers: { ...headers, 'Content-Type': 'application/json', 'X-Year-End-Letter': '1' },
    body: JSON.stringify(body),
  })
  const text = await response.text()
  if (denied) {
    assert.ok(response.status >= 400 && response.status < 500, path + ' 应拒绝未授权请求，实际 HTTP ' + response.status)
    return
  }
  assert.ok(response.ok, path + ' ' + response.status + ' ' + text)
  if (download) {
    assert.equal(response.headers.get('content-disposition'),
      "attachment; filename*=UTF-8''" + encodeURIComponent(downloadName), path + ' 应使用结束年份和收信人昵称命名')
  }
  return response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text
}

async function watch(check, label) {
  for (;;) {
    const state = await request('/api/state')
    const result = check(state)
    if (result && ['failed', 'cancelled'].includes(result.status)) assert.fail(label + ' · ' + result.error)
    assert.notEqual(result?.status, 'review', '快速模式应继续写信，不应停在材料确认')
    if (result && ['completed', 'ready'].includes(result.status)) return result
    await delay(250, undefined, { signal })
  }
}

async function watchQuickLetter(taskId) {
  const finished = await watch(state => {
    const task = state.tasks.find(item => item.id === taskId)
    if (task && ['failed', 'cancelled'].includes(task.status)) return task
    const quick = task?.quick
    if (quick) assert.ok(!('notes' in quick) && !('evidence' in quick), '轮询时不返回摘记和聊天原文')
    return quick
  }, '快速模式自动写信失败')
  assert.equal(finished.status, 'completed')
  assert.equal(finished.hasLetter, true)
}

const expectedAnalyticsOrigin = process.env.YEAR_END_LETTER_EXPECTED_ANALYTICS_ORIGIN
if (expectedAnalyticsOrigin) {
  const analytics = await request('/api/analytics')
  assert.equal(analytics.origin, expectedAnalyticsOrigin)
}

const page = await request('/')
assert.match(page, /岁末来信/u)
const script = /<script\b[^>]*\bsrc="([^"]+)"[^>]*>/iu.exec(page)?.[1]
assert.ok(script, '须加载 Vue 构建产物')
const scriptPath = new URL(script, new URL(base + '/', url)).pathname
assert.ok(scriptPath.startsWith(base + '/assets/'))
assert.ok((await request(scriptPath.slice(base.length))).length > 0)
assert.match(await request('/workspace'), /岁末来信/u)
assert.equal((await request('/api/state')).running, false)
assert.equal((await request('/api/start', {})).running, true)
const added = await request('/api/sources/discover', { location: dataLocation })
assert.equal(added.sources.length, 1)
assert.equal(added.sources[0].account, fixture.source.account)
assert.equal(added.sources[0].label, fixture.source.account, '授权前只展示发现的账号信息')
assert.equal(added.verified, undefined)
await request('/api/prepare', { id: added.selectedId }, { denied: true })
await request('/api/rank', { start, end }, { denied: true })
const prepared = await request('/api/prepare', { id: added.selectedId, consent: true })
assert.equal(prepared.verified.id, added.selectedId)
assert.equal(prepared.sources[0].label, '合成账号')
await request('/api/rank', { start, end })
const rank = await watch(state => state.rank, '统计会话发言失败')
assert.deepEqual(rank.groups, fixture.expected)
assert.equal(rank.groups.reduce((sum, item) => sum + item.count, 0), 175)
assert.equal(rank.progress.checked, rank.progress.total)
assert.ok(rank.progress.total >= 2)
const groupIds = rank.groups.slice(0, 2).map(group => group.id)
const submitted = await request('/api/export', { rankId: rank.id, groupIds, mode: 'quick' })
assert.equal(submitted.quickAvailable, true, '可读取 DSH 模型的输出上限时应允许使用快速模式')
const id = submitted.tasks[0].id
assert.equal(submitted.tasks[0].mode, 'quick')
assert.match(await request('/tasks/' + id), /岁末来信/u)
await watchQuickLetter(id)
const taskLookup = state => state.tasks.find(task => task.id === id)
const ready = taskLookup(await request('/api/state'))
assert.equal(ready.hasMaterials, true)
assert.equal(ready.sessionId, undefined, '快速模式不应创建 DSH 对话')
if (process.env.YEAR_END_LETTER_SMOKE_DATA) {
  const taskDirectory = join(process.env.YEAR_END_LETTER_SMOKE_DATA, 'tasks', id)
  const index = await readFile(join(taskDirectory, '聊天记录', '导出索引.txt'), 'utf8')
  assert.match(index, /岁末来信/u)
  assert.match(index, /同行者\.txt · 范围内本人 75 条 · 导出 76 条/u)
  assert.match(index, /测试群 1\.txt · 范围内本人 40 条 · 导出 41 条/u)
  assert.doesNotMatch(index, /测试群 [234]|旁听群|未回复的朋友/u)
}
const quickPath = '/letters/' + id + '?mode=quick'
const quickHtml = await request(quickPath)
assert.match(quickHtml, /<strong>快速模式<\/strong>/u, 'Markdown 应由插件解析成 HTML')
assert.match(quickHtml, /TsangerJinKai02/u, '应沿用字体配置')
assert.doesNotMatch(quickHtml, /<script\b/iu)
const signature = quickHtml.match(/<footer\b[^>]*>([\s\S]*?)<\/footer>/iu)?.[1]?.replace(/<[^>]+>/gu, ' ').trim()
assert.ok(signature, '快速来信应显示落款')
assert.match(signature, /^我\s+[〇零一二三四五六七八九]{4}年[一二三四五六七八九十]{1,3}月[一二三四五六七八九十]{1,3}日\s+见字如面$/u,
  '合成信正文没有署名时应补上「我」和中文年月日，并附「见字如面」方印')
const handoffPath = '/api/tasks/' + id + '/handoff'
const handedOff = taskLookup(await request(handoffPath, {}))
assert.equal(handedOff.status, 'submitted')
assert.match(handedOff.sessionId, /^session-[0-9a-f-]{36}$/u, '应创建普通 DSH 对话')
const handedOffAgain = taskLookup(await request(handoffPath, {}))
assert.equal(handedOffAgain.sessionId, handedOff.sessionId, '写信任务应复用已经提交的对话')
const completed = await watch(state => state.tasks.find(task => task.id === id), '写信失败')
assert.equal(completed.hasLetter, true)
assert.equal(completed.sessionId, handedOff.sessionId)
const markup = await request('/letters/' + id)
assert.match(markup, /<!DOCTYPE html>[\s\S]+<h1>岁末来信<\/h1>/u)
assert.match(markup, /TsangerJinKai02/u, '成品应内嵌字体配置')
assert.notEqual(quickHtml, markup, '快速模式和自由模式应分别保存')
for (const [path, original] of [[quickPath, quickHtml], ['/letters/' + id + '?mode=free', markup]]) {
  const preview = await request(path + '&preview=1')
  assert.match(preview, /scrollbar-width: none/u, '嵌入预览隐藏滚动条')
  assert.equal(await request(path + '&preview=1&download=1', undefined, { download: true }), original, '下载必须返回原信')
  assert.equal(await request(path), original, '预览不修改原信')
}
assert.equal(await request(quickPath), quickHtml, 'DSH 自由版不得覆盖快速版')
let fallbackSessionId
// Only exercise deletion on a new task from this isolated synthetic profile.
if (process.env.YEAR_END_LETTER_SMOKE_DATA && process.env.YEAR_END_LETTER_SMOKE_COOKIE) {
  const resumed = await request('/api/tasks/' + id + '/resume', { mode: 'quick' })
  const copy = resumed.tasks.find(item => item.archiveId === id && item.id !== id)
  assert.ok(copy)
  await watchQuickLetter(copy.id)
  const remove = '/api/tasks/' + copy.id + '/delete'
  await request(remove, {}, { denied: true })
  const deleted = await request(remove, { confirm: true })
  assert.ok(!deleted.tasks.some(item => item.id === copy.id))
  await request('/letters/' + copy.id + '?mode=quick', undefined, { denied: true })
  assert.equal(await request(quickPath), quickHtml)

  // Simulate a stale quick selection after the provider stops exposing its cap.
  const data = process.env.YEAR_END_LETTER_SMOKE_DATA
  assert.match(data, /[\\/]dsh-year-end-package-[a-f0-9]{32}[\\/]letter-data$/u)
  const marker = join(data, '.fixture-omit-output-cap')
  await writeFile(marker, '', { flag: 'wx' })
  try {
    const fallback = await request('/api/tasks/' + id + '/resume', { mode: 'quick' })
    const entry = fallback.tasks.find(item => item.archiveId === id && item.id !== id)
    assert.equal(fallback.quickAvailable, false, '仅有上下文窗口不能启用快速模式')
    assert.ok(fallback.quickUnavailableReason)
    assert.equal(entry?.mode, 'free')
    const finished = await watch(state => state.tasks.find(item => item.id === entry.id), '缺少额度时应改用 DSH 对话')
    assert.ok(finished.hasLetter)
    assert.equal(finished.quick, undefined)
    assert.match(finished.sessionId, /^session-[0-9a-f-]{36}$/u)
    assert.notEqual(finished.sessionId, handedOff.sessionId)
    fallbackSessionId = finished.sessionId
    assert.equal(await request(quickPath), quickHtml, '新任务不应改变原存档的来信')
  } finally {
    await unlink(marker)
  }
}
const stopped = await request('/api/stop', {})
assert.equal(stopped.running, false)
assert.equal(stopped.verified, undefined)
assert.ok(stopped.savedLetters.some(letter => letter.id === id), '停服后仍可列出已生成来信')
assert.equal(stopped.savedLetters.find(letter => letter.id === id).sessionId, handedOff.sessionId)
assert.equal(await request('/letters/' + id), markup, '停服后可直接读取静态来信')
assert.equal(await request(quickPath + '&download=1', undefined, { download: true }), quickHtml, '停服后仍可下载快速版')
assert.equal(await request('/letters/' + id + '?download=1', undefined, { download: true }), markup, '停服后仍可下载自由版')
if (process.env.YEAR_END_LETTER_SMOKE_COOKIE) {
  const withoutOwner = await fetch(new URL(base + '/letters/' + id, url), { signal, redirect: 'manual' })
  assert.ok(withoutOwner.status >= 300 && withoutOwner.status < 500, '已生成来信仍需通过 DSH 本机所有者会话访问')
}
if (process.argv.includes('--open')) await request('/api/tasks/' + id + '/open', {})

const restarted = await request('/api/start', {})
assert.equal(restarted.running, true)
assert.equal(restarted.verified, undefined)
assert.ok(restarted.savedLetters.some(letter => letter.id === id))
await request('/api/rank', { start, end }, { denied: true })
assert.equal((await request('/api/prepare', { id: added.selectedId, consent: true })).verified.id, added.selectedId)
await request('/api/stop', {})

console.log(JSON.stringify({ fixture: root, groups: rank.groups.filter(item => item.kind === 'group').length,
  conversations: rank.groups.length, selected: groupIds.length, shards: rank.progress.total, taskId: id,
  letter: new URL(base + '/letters/' + id, url).href, sessionId: completed.sessionId, opened: process.argv.includes('--open'),
  quickLetter: new URL(base + quickPath, url).href, consentRequired: true, fallbackSessionId,
  automaticQuickWorkflow: true, separateLetters: true, letterReadableAfterStop: true, reauthorizationAfterRestart: true }))
