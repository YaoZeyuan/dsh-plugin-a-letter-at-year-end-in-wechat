import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rename } from 'node:fs/promises'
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
const signal = AbortSignal.timeout(180_000)

async function request(path, body) {
  const cookie = process.env.YEAR_END_LETTER_SMOKE_COOKIE
  const headers = cookie ? { Cookie: cookie } : {}
  const response = await fetch(new URL(base + path, url), body === undefined ? { signal, headers } : {
    method: 'POST', signal, headers: { ...headers, 'Content-Type': 'application/json', 'X-Year-End-Letter': '1' },
    body: JSON.stringify(body),
  })
  const text = await response.text()
  assert.ok(response.ok, path + ' ' + response.status + ' ' + text)
  return response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text
}

async function watch(check, label) {
  for (;;) {
    const state = await request('/api/state')
    const result = check(state)
    if (result && ['failed', 'cancelled'].includes(result.status)) assert.fail(label + ' · ' + result.error)
    if (result && ['completed', 'ready'].includes(result.status)) return result
    await delay(250, undefined, { signal })
  }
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
assert.equal(added.verified, undefined)
assert.equal((await request('/api/verify', { id: added.selectedId })).verified.id, added.selectedId)
await request('/api/rank', { start, end })
const rank = await watch(state => state.rank, '统计群聊发言失败')
assert.ok(rank.groups.length > 0)
assert.equal(rank.progress.checked, rank.progress.total)
assert.ok(rank.progress.total >= 2)
const groupIds = rank.groups.map(group => group.id)
const submitted = await request('/api/export', { rankId: rank.id, groupIds })
const id = submitted.tasks[0].id
assert.match(await request('/tasks/' + id), /岁末来信/u)
const ready = await watch(state => state.tasks.find(task => task.id === id), '导出失败')
assert.equal(ready.hasMaterials, true)
if (process.env.YEAR_END_LETTER_SMOKE_DATA) {
  const taskDirectory = join(process.env.YEAR_END_LETTER_SMOKE_DATA, 'tasks', id)
  assert.match(await readFile(join(taskDirectory, '聊天记录', '导出索引.txt'), 'utf8'), /岁末来信/u)
}
await request('/api/tasks/' + id + '/write', {})
const completed = await watch(state => state.tasks.find(task => task.id === id), '写信失败')
assert.equal(completed.hasLetter, true)
const markup = await request('/letters/' + id)
assert.match(markup, /<!DOCTYPE html>[\s\S]+<h1>岁末来信<\/h1>/u)
if (process.argv.includes('--open')) await request('/api/tasks/' + id + '/open', {})
console.log(JSON.stringify({ fixture: root, groups: rank.groups.length, shards: rank.progress.total, taskId: id,
  letter: new URL(base + '/letters/' + id, url).href, opened: process.argv.includes('--open') }))
