import assert from 'node:assert/strict'
import { lstat, mkdir, mkdtemp, readFile, rename, rm, symlink, unlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { dateBounds, LetterService } from '../dist/service.js'
import { attachmentHeader, letterFilename } from '../dist/letter-file.js'
import { letterOpening } from '../dist/letter-prompt.js'
import { QuickUnavailableError } from '../dist/model.js'
import { quickLetterWriter } from '../dist/host.js'

test('letter downloads preserve nicknames and use the final calendar year of the selected range', () => {
  const task = { title: '2024-11-30 至 2025-11-29', createdAt: '2026-12-31T16:01:00Z' }
  const filename = letterFilename(task, '  小/明:\\<>"*?|\n🐈  ')
  assert.equal(filename, '2025岁末来信-小／明：＼＜＞＂＊？｜🐈亲启.html')
  assert.equal(letterFilename({ ...task, title: '岁末来信' }), '2027岁末来信-自己亲启.html')
  assert.equal(attachmentHeader("O'Neil(1).html"), "attachment; filename*=UTF-8''O%27Neil%281%29.html")
  const long = letterFilename(task, '🧡'.repeat(180))
  assert.ok(Buffer.byteLength(long) <= 255)
  assert.match(long, /^2025岁末来信-🧡+亲启\.html$/u)
})

test('offline downloads prefer the original recipient and only look up the matching profile for older letters', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'year-end-letter-offline-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const sourceId = '30000000-0000-0000-0000-000000000001'
  const ids = [1, 2, 3].map(n => '40000000-0000-0000-0000-00000000000' + n)
  await writeFile(join(dataDir, 'account-profiles.json'), JSON.stringify({ [sourceId]: { label: '后来:昵称' } }))
  for (const [i, id] of ids.entries()) {
    const root = join(dataDir, 'tasks', id)
    await mkdir(root, { recursive: true })
    await writeFile(join(root, '来信.html'), '<p>合成来信</p>')
    await writeFile(join(root, 'task.json'), JSON.stringify({
      id, sourceId: i === 2 ? id : sourceId, recipient: i === 0 ? '当年/昵称' : undefined,
      status: 'submitted', createdAt: '2026-02-02T00:00:00Z', title: '2025-01-01 至 2025-12-31',
    }))
  }
  const history = new LetterService({ dataDir })
  await history.loadHistory()
  assert.deepEqual(ids.map(id => history.downloadFilename(id)), [
    '2025岁末来信-当年／昵称亲启.html', '2025岁末来信-后来：昵称亲启.html', '2025岁末来信-自己亲启.html',
  ])
  assert.doesNotMatch(JSON.stringify(history.state()), /当年|后来/u)
})

test('Beijing end date includes the whole day and rejects invalid calendar dates', () => {
  const result = dateBounds('2024-02-29', '2024-02-29')
  assert.deepEqual(result, { start: Date.parse('2024-02-28T16:00:00Z'), end: Date.parse('2024-02-29T16:00:00Z') })
  assert.throws(() => dateBounds('2025-02-29', '2025-03-01'), { status: 422 })
  assert.throws(() => dateBounds('2025-03-01', '2025-02-28'), { status: 422 })
})

test('profiles and read configuration are loaded only after consent and cached metadata survives restart', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'year-end-letter-profiles-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const sources = ['first', 'second'].map((account, index) => ({
    id: '20000000-0000-0000-0000-00000000000' + index,
    account, label: account, databasePath: join(dataDir, account),
  }))
  const manifestPath = join(dataDir, 'authorized-fixture.json')
  const manifestText = '{"test":"synthetic-only"}'
  await writeFile(manifestPath, manifestText)
  const avatarUrl = 'https://wx.qlogo.cn/fixture-avatar'
  let preparedBytes
  let calls = 0
  const backend = {
    async verifySource(source) {
      calls++
      assert.equal(source.manifestPath, undefined)
      preparedBytes = source.manifestBytes
      assert.equal(preparedBytes?.toString('utf8'), manifestText)
      return { label: '合成昵称', avatarUrl }
    },
    async rankGroups(source) {
      assert.equal(source.manifestBytes?.toString('utf8'), manifestText)
      return []
    },
  }
  const options = { dataDir, generate: async () => '', discover: async () => sources }
  const service = new LetterService({ ...options, backend })
  const started = await service.change('start')
  assert.equal(started.verified, undefined)
  const registered = await service.change('sources', { ...sources[0], manifestPath })
  assert.equal(registered.selectedId, sources[0].id)
  await assert.rejects(service.change('prepare', { id: sources[0].id }), { status: 403 })
  await assert.rejects(service.change('verify', { id: sources[0].id }), { status: 403 })
  assert.equal(calls, 0)
  const authorized = await service.change('prepare', { id: sources[0].id, consent: true })
  assert.equal(authorized.verified?.id, sources[0].id)
  assert.equal(authorized.sources[0].label, '合成昵称')
  assert.equal(authorized.sources[0].avatarUrl, avatarUrl)
  assert.equal(JSON.stringify(authorized).includes('synthetic-only'), false)
  await rm(manifestPath)
  await service.change('rank', { start: '2026-01-01', end: '2026-12-31' })
  await delay(20)
  assert.equal(service.state().rank.status, 'completed')
  await service.change('stop')
  assert.ok(preparedBytes.every(byte => byte === 0), 'the service-owned credential buffer was cleared')

  const restarted = new LetterService({ ...options, backend })
  assert.deepEqual((await restarted.change('start')).sources.map(source => [source.label, source.avatarUrl]), [
    ['合成昵称', avatarUrl], ['second', undefined],
  ])
  assert.equal(calls, 1)
  await assert.rejects(restarted.change('rank', { start: '2026-01-01', end: '2026-12-31' }), { status: 409 })
  assert.equal((await restarted.change('prepare', { id: sources[0].id, consent: true })).prepareFileRequired, true)
  assert.equal(calls, 1)
  const fromPicker = await restarted.change('prepare', { id: sources[0].id, consent: true, manifestText })
  assert.equal(fromPicker.verified?.id, sources[0].id)
  assert.doesNotMatch(await readFile(join(dataDir, 'sources.json'), 'utf8'), /synthetic-only/)
  await restarted.change('stop')
})

test('a selected data location stays available after restarting without replacing saved sources', async t => {
  const root = await mkdtemp(join(tmpdir(), 'year-end-letter-source-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dataDir = join(root, 'plugin')
  const location = join(root, 'WeChat Files')
  const messageDir = join(location, 'wxid_selected', 'db_storage', 'message')
  await mkdir(messageDir, { recursive: true })
  await writeFile(join(messageDir, 'message_0.db'), '')
  const service = new LetterService({ dataDir, generate: async () => '', discover: async () => [] })

  await service.change('start')
  const first = await service.change('sources', { account: 'first', databasePath: root })
  const second = await service.change('sources', { account: 'second', databasePath: root })
  const selected = await service.change('discover', { location })
  assert.equal(selected.sources.find(source => source.id === selected.selectedId)?.account, 'wxid_selected')
  await service.change('stop')
  const restarted = await service.change('start')
  assert.deepEqual(restarted.sources.map(source => source.id), [first.selectedId, second.selectedId, selected.selectedId])
})

test('the quick workflow and the DSH conversation reuse TXT and keep separate letters', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'year-end-letter-service-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const backend = {
    verifySource: async source => ({ label: source.account }),
    rankGroups: async (_source, _bounds, { onProgress }) => {
      onProgress({ checked: 2, total: 2 })
      return [{ id: 'fixture@chatroom', name: '调试群', count: 2 }]
    },
    exportGroups: async (_source, _bounds, _groups, target) => {
      await mkdir(target)
      await writeFile(join(target, '导出索引.txt'), '调试资料\n')
    },
  }
  const calls = []
  const sessionId = 'session-fixture'
  let directory
  const conversation = {
    async create(cwd) {
      assert.equal(directory, undefined, 'a retry must not open another session')
      directory = cwd
      assert.equal(await readFile(join(cwd, '聊天记录', '导出索引.txt'), 'utf8'), '调试资料\n')
      assert.match(await readFile(join(cwd, '来信字体.css'), 'utf8'), /TsangerJinKai02/u)
      return sessionId
    },
    async send(target, requestId, text) {
      assert.equal(target, sessionId)
      assert.ok(text.startsWith((await letterOpening('2026-01-01 至 2026-12-31')) + '\n\n收信人：'))
      assert.match(text, /^2026年快要结束了，请给我写一封信吧。/u)
      assert.equal(text.match(/至于写什么、怎么写、写多长，都由你决定。/gu)?.length, 1)
      assert.match(text, /收信人："first"/u)
      assert.match(text, /2026-01-01 至 2026-12-31/u)
      assert.match(text, /来信字体\.css/u)
      assert.match(text, /来信\.html/u)
      assert.doesNotMatch(text, /调试资料/u)
      calls.push({ requestId, text })
      if (calls.length === 1) throw new Error('DSH 受理后回执丢失')
    },
  }
  let quickAttempts = 0
  const quickWriter = {
    capability: async () => ({ available: true }),
    async write({ directory: taskDirectory, recipient, dateRange, notesDirectory, onProgress }) {
      assert.equal(recipient, 'first')
      assert.equal(dateRange, '2026-01-01 至 2026-12-31')
      assert.equal(notesDirectory, join(taskDirectory, '快速版', '阅读笔记'))
      assert.equal(await readFile(join(taskDirectory, '聊天记录', '导出索引.txt'), 'utf8'), '调试资料\n')
      onProgress({ stage: 'writing', checked: 0, total: 1 })
      if (++quickAttempts === 1) throw new Error('合成模型未返回正文')
      return '## 年末\n\n愿你记住这段 **合成材料**。\n\n<script>alert("fixture")</script>'
    },
  }
  const options = { dataDir, conversation, quickWriter, backend, discover: async () => [], automaticKeys: async () => ({ state: 'none' }) }
  let service = new LetterService(options)
  async function waitFor(lookup, status) {
    for (let index = 0; index < 100; index++) {
      const result = lookup()
      if (result?.status === status) return result
      await delay(15)
    }
    assert.fail('等待状态 ' + status + ' 超时')
  }
  await service.change('start')
  const first = await service.change('sources', { account: 'first', databasePath: dataDir })
  const firstId = first.selectedId
  await service.change('prepare', { id: firstId, consent: true })
  await service.change('rank', { start: '2026-01-01', end: '2026-12-31' })
  const rank = await waitFor(() => service.state().rank, 'completed')
  await service.change('export', { rankId: rank.id, groupIds: rank.groups.map(group => group.id) })
  const task = await waitFor(() => service.state().tasks[0], 'ready')
  assert.equal(task.groupCount, 1)
  assert.equal(task.mode, undefined)
  assert.equal(quickAttempts, 0)
  const startedQuick = await service.change('quick', {}, task.id)
  assert.equal(startedQuick.tasks[0].quick.status, 'writing')
  const quickFailure = await waitFor(() => service.state().tasks[0].quick, 'failed')
  assert.equal(quickFailure.stage, 'writing')
  assert.deepEqual(quickFailure.progress, { checked: 0, total: 1 })
  assert.match(quickFailure.error, /未返回正文/u)
  assert.equal(calls.length, 0)
  await service.change('quick', {}, task.id)
  const quick = await waitFor(() => service.state().tasks[0].quick, 'completed')
  assert.equal(quick.hasLetter, true)
  const quickHtml = await readFile(await service.artifact(task.id, 'letter', 'quick'), 'utf8')
  assert.match(quickHtml, /<strong>合成材料<\/strong>/u)
  assert.doesNotMatch(quickHtml, /<script>/iu)
  await service.change('quick', {}, task.id)
  assert.equal(quickAttempts, 2)
  assert.equal(directory, undefined, 'quick mode must not create a DSH conversation')
  await assert.rejects(service.change('handoff', {}, task.id), /回执丢失/u)
  assert.ok(service.state().tasks[0].hasMaterials)
  assert.equal(service.state().tasks[0].sessionId, undefined)
  await service.change('stop')
  service = new LetterService(options)
  await service.change('start')
  await service.change('prepare', { id: firstId, consent: true })
  const submitted = await service.change('handoff', {}, task.id)
  assert.equal(submitted.tasks[0].status, 'submitted')
  assert.equal(submitted.tasks[0].sessionId, sessionId)
  assert.equal(submitted.tasks[0].hasLetter, false)
  assert.deepEqual(calls[0], calls[1])
  await service.change('handoff', {}, task.id)
  assert.equal(calls.length, 2)
  await assert.rejects(service.artifact(task.id, 'letter'), { status: 409 })
  const html = '<!doctype html><meta charset="utf-8"><h1>DSH 的合成来信</h1>'
  await writeFile(join(directory, '来信.html'), html)
  const completed = (await service.refreshState()).tasks[0]
  assert.equal(completed.status, 'completed')
  assert.equal(completed.sessionId, sessionId)
  assert.equal(await readFile(await service.artifact(task.id, 'letter'), 'utf8'), html)
  const revision = html + '<p>同一对话修改稿</p>'
  await writeFile(join(directory, '来信.html'), revision)
  await service.change('stop')
  assert.equal(service.state().savedLetters[0]?.id, task.id)
  assert.equal(await readFile(await service.artifact(task.id, 'letter'), 'utf8'), revision)
  await assert.rejects(service.artifact(task.id, 'folder'), { status: 409 })
  const cold = new LetterService(options)
  await cold.loadHistory()
  assert.equal(cold.state().savedLetters[0]?.id, task.id)
  assert.equal(cold.state().savedLetters[0]?.sessionId, sessionId)
  assert.equal(cold.downloadFilename(task.id), '2026岁末来信-first亲启.html')
  assert.equal(await readFile(await cold.artifact(task.id, 'letter'), 'utf8'), revision)
  assert.equal(cold.state().savedLetters[0]?.quick?.hasLetter, true)
  assert.equal(await readFile(await cold.artifact(task.id, 'letter', 'quick'), 'utf8'), quickHtml)
  await service.change('start')
  await assert.rejects(service.change('delete', { confirm: true }, task.id), { status: 409 })
  const other = await service.change('sources', { account: 'second', databasePath: dataDir })
  await service.change('prepare', { id: other.selectedId, consent: true })
  assert.equal(service.downloadFilename(task.id), '2026岁末来信-first亲启.html')
  assert.equal(service.state().tasks.length, 0)
  await assert.rejects(service.change('resume', { mode: 'quick' }, task.id), { status: 404 })
  await assert.rejects(service.change('delete', { confirm: true }, task.id), { status: 404 })
  await assert.rejects(service.artifact(task.id, 'folder'), { status: 404 })
  await service.change('prepare', { id: firstId, consent: true })
  assert.equal(await readFile(await service.artifact(task.id, 'letter'), 'utf8'), revision)
  await t.test('one confirmation starts writing, reuses a checked archive and preserves the original', async () => {
    let exports = 0
    let writes = 0
    let sessions = 0
    const requests = []
    const entry = '调试群.txt · 范围内本人 2 条 · 导出 3 条'
    backend.exportGroups = async (_source, _bounds, _groups, target) => {
      exports++
      await mkdir(target)
      await writeFile(join(target, '导出索引.txt'), entry)
      await writeFile(join(target, '调试群.txt'), '已选中的合成材料')
      await writeFile(join(target, '其他.txt'), '索引外的合成材料')
    }
    const gaps = { total: 8, batches: [2, 6], fragments: 3, characters: 984 }
    quickWriter.write = async ({ onProgress, signal }) => {
      if (++writes === 1) {
        onProgress({ stage: 'reading', checked: 6, total: 8, gaps })
        onProgress({ stage: 'merging', checked: 1, total: 3, round: 2, active: 2 })
        await delay(5000, undefined, { signal })
      }
      onProgress({ stage: 'reading', checked: 8, total: 8 })
      return '一封新的来信'
    }
    conversation.create = async cwd => {
      ++sessions
      assert.equal(await readFile(join(cwd, '聊天记录', '调试群.txt'), 'utf8'), '已选中的合成材料')
      if (sessions === 1) {
        await assert.rejects(readFile(join(cwd, '聊天记录', '其他.txt')), { code: 'ENOENT' })
        await assert.rejects(readFile(join(cwd, '快速版', '来信.html')), { code: 'ENOENT' })
      }
      return 'session-new-' + sessions
    }
    conversation.send = async (id, request) => {
      requests.push([id, request])
      if (requests.length === 1) throw new Error('合成对话回执丢失')
    }
    await service.change('rank', { start: '2026-01-01', end: '2026-12-31' })
    const result = await waitFor(() => service.state().rank, 'completed')
    const input = { rankId: result.id, groupIds: result.groups.map(group => group.id) }
    const get = id => service.state().tasks.find(item => item.id === id)
    await assert.rejects(service.change('export', { ...input, mode: 'unknown' }), { status: 422 })
    const queued = (await service.change('export', { ...input, mode: 'quick' })).tasks[0]
    assert.equal(queued.status, 'exporting')
    assert.equal(queued.mode, 'quick')
    await waitFor(() => ({ status: get(queued.id)?.quick?.stage }), 'merging')
    assert.deepEqual(get(queued.id).quick.progress, { checked: 1, total: 3, round: 2, active: 2 })
    assert.deepEqual(get(queued.id).quick.gaps, gaps, '阅读遗漏保留到合并阶段')
    await assert.rejects(service.change('delete', { confirm: true }, queued.id), { status: 409 })
    await service.change('cancel', {}, queued.id)
    await waitFor(() => get(queued.id).quick, 'cancelled')
    assert.deepEqual(get(queued.id).quick.progress, { checked: 1, total: 3, round: 2, active: 0 })
    const snapshot = JSON.parse(await readFile(join(dataDir, 'tasks', queued.id, 'task.json'), 'utf8'))
    assert.deepEqual(snapshot.quick.progress, get(queued.id).quick.progress)
    assert.deepEqual(snapshot.quick.gaps, gaps, '取消时保存遗漏')
    assert.ok(get(queued.id).hasMaterials)
    await service.change('quick', {}, queued.id)
    await waitFor(() => get(queued.id).quick, 'completed')
    assert.equal(get(queued.id).quick.gaps, undefined, '重新阅读时用本次的实际覆盖情况替换旧记录')
    const old = await service.artifact(queued.id, 'letter', 'quick')
    await assert.rejects(service.change('resume', {}, queued.id), { status: 422 })
    const resumed = (await service.change('resume', { mode: 'free' }, queued.id)).tasks[0]
    assert.notEqual(queued.id, resumed.id)
    assert.equal(resumed.groupCount, 1)
    assert.equal(resumed.archiveId, queued.id)
    const failed = await waitFor(() => get(resumed.id), 'failed')
    assert.ok(failed.hasMaterials)
    assert.match(failed.error, /回执丢失/u)
    await service.change('handoff', {}, resumed.id)
    assert.equal(get(resumed.id).sessionId, 'session-new-1')
    await service.refreshState()
    await service.change('handoff', {}, resumed.id)
    assert.equal(sessions, 1)
    assert.equal(requests.length, 2)
    assert.deepEqual(requests[0], requests[1])
    const copy = (await service.change('resume', { mode: 'quick' }, resumed.id)).tasks[0]
    await waitFor(() => get(copy.id).quick, 'completed')
    assert.equal(copy.archiveId, queued.id)
    assert.notEqual(await service.artifact(copy.id, 'letter', 'quick'), old)
    assert.equal(await service.artifact(queued.id, 'letter', 'quick'), old)
    assert.equal(get(resumed.id).sessionId, 'session-new-1')
    assert.equal(exports, 1)
    const source = await service.artifact(queued.id, 'folder')
    await writeFile(join(source, '聊天记录', '导出索引.txt'), '../' + entry)
    const invalid = (await service.change('resume', { mode: 'free' }, queued.id)).tasks[0]
    assert.equal((await waitFor(() => get(invalid.id), 'failed')).hasMaterials, false)
    await assert.rejects(service.change('delete', { confirm: true }, invalid.id), { status: 409 })
    assert.equal(sessions, 1)
    const free = (await service.change('export', { ...input, mode: 'free' })).tasks[0]
    assert.equal((await waitFor(() => get(free.id), 'submitted')).sessionId, 'session-new-2')
    assert.equal(exports, 2)

    await writeFile(join(source, '聊天记录', '导出索引.txt'), entry)
    const remove = (id, body = { confirm: true }) => service.change('delete', body, id)
    await assert.rejects(remove(queued.id, {}), { status: 422 })
    await assert.rejects(remove(queued.id, { confirm: true, path: dataDir }), { status: 422 })
    await assert.rejects(remove('../' + queued.id), { status: 404 })
    const marker = join(source, 'task.json')
    const original = await readFile(marker, 'utf8')
    await writeFile(marker, JSON.stringify({ ...JSON.parse(original), sourceId: other.selectedId }))
    await assert.rejects(remove(queued.id), { status: 409 })
    await writeFile(marker, original)
    const parked = join(dataDir, 'outside-tasks')
    await rename(source, parked)
    await symlink(parked, source, 'junction')
    await assert.rejects(remove(queued.id), { status: 409 })
    await unlink(source)
    await rename(parked, source)
    assert.equal(await readFile(marker, 'utf8'), original)

    const deleted = await remove(queued.id)
    assert.ok(!deleted.tasks.some(item => item.id === queued.id))
    assert.ok(!deleted.savedLetters.some(item => item.id === queued.id))
    await assert.rejects(lstat(source), { code: 'ENOENT' })
    await assert.rejects(remove(queued.id), { status: 404 })
    assert.equal(get(resumed.id).sessionId, 'session-new-1')
    assert.equal(await readFile(await service.artifact(task.id, 'letter'), 'utf8'), revision)
    const another = (await service.change('resume', { mode: 'quick' }, copy.id)).tasks[0]
    assert.equal(another.archiveId, copy.id)
    await waitFor(() => get(another.id).quick, 'completed')
    assert.equal(exports, 2)
    await remove(free.id)
    assert.ok(!get(free.id))
  })
  await service.change('stop')
})

test('the quick capability is cached per route for polling, and always rechecked on submit', async () => {
  const route = { provider: 'fixture', model: 'one' }
  let lookups = 0
  const services = {
    llm: {
      stream() { assert.fail('a capability check must not generate text') },
      async resolveModelInfo(provider, model) {
        lookups++
        return { provider, id: model, defaultMaxTokens: model === 'one' ? 256000 : undefined }
      },
    },
    agentDefaultModel: { currentSelection: () => route },
  }
  const writer = quickLetterWriter({ get: name => services[name] })
  const results = await Promise.all([writer.capability(), writer.capability()])
  assert.ok(results.every(result => result.available))
  assert.equal(lookups, 1)
  route.model = 'unknown'
  assert.equal((await writer.capability()).available, false)
  assert.equal(lookups, 2)
  await writer.capability(true)
  assert.equal(lookups, 3)
})

test('automatic writing saves private materials for retry, including legacy waiting tasks', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'year-end-review-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const review = {
    id: '00000000-0000-0000-0000-000000000003',
    notes: ['合成备忘录〔1:3〕'],
    evidence: { '1:3': '合成原话' },
  }
  let available = true, preparations = 0, sessions = 0
  const writes = []
  const gaps = { total: 3, batches: [1], fragments: 1, characters: 7, timeoutFragments: 1 }
  const options = {
    dataDir, discover: async () => [], automaticKeys: async () => ({ state: 'none' }),
    backend: {
      verifySource: async source => ({ label: source.account }),
      rankGroups: async () => [{ id: 'fixture', kind: 'private', name: '合成资料', count: 1 }],
      async exportGroups(_source, _bounds, _groups, target) {
        await mkdir(target)
        await writeFile(join(target, '导出索引.txt'), '样本.txt · 范围内本人 1 条 · 导出 1 条')
        await writeFile(join(target, '样本.txt'), '合成原话')
      },
    },
    conversation: {
      async create() { sessions++; return 'session-test' },
      async send() {},
    },
    quickWriter: {
      capability: async () => ({ available }),
      async write({ savedMaterials, onMaterials, onProgress, signal }) {
        if (!savedMaterials) {
          onProgress({ stage: 'researching', checked: 2, total: 3, gaps })
          if (++preparations === 1) await delay(5000, undefined, { signal })
          await onMaterials(review)
        }
        onProgress({ stage: 'writing', checked: 0, total: 1 })
        writes.push(savedMaterials ?? review)
        if (writes.length === 1) throw new QuickUnavailableError('模型在提交后切换')
        if (writes.length === 2) await delay(5000, undefined, { signal })
        return '用已经保存的材料写信'
      },
    },
  }
  let service = new LetterService(options)
  await service.change('start')
  const { selectedId } = await service.change('sources', { account: 'owner', databasePath: dataDir })
  const verify = (id = selectedId) => service.change('prepare', { id, consent: true })
  await verify()
  async function waitFor(check) {
    for (let i = 0; i < 200; i++) {
      if (check()) return
      await delay(15)
    }
    assert.fail('等待合成任务超时')
  }
  await service.change('rank', { start: '2026-01-01', end: '2026-12-31' })
  await waitFor(() => service.state().rank.status === 'completed')
  const { id } = (await service.change('export', {
    mode: 'quick', rankId: service.state().rank.id, groupIds: ['fixture'],
  })).tasks[0]
  const quick = () => service.state().tasks.find(item => item.id === id)?.quick
  const retry = () => service.change('quick', {}, id)
  await waitFor(() => quick()?.stage === 'researching')
  await service.change('cancel', {}, id)
  await waitFor(() => quick().status === 'cancelled')
  assert.deepEqual(writes, [])
  assert.equal(quick().reviewId, undefined)
  await retry()
  await waitFor(() => quick().status === 'failed')
  assert.equal(quick().reviewId, review.id)
  assert.deepEqual(quick().gaps, gaps)
  assert.deepEqual(writes, [review], 'the first writing attempt starts without approval')

  const root = join(dataDir, 'tasks', id)
  const folder = join(root, '快速版')
  const file = join(folder, '材料复核.json')
  const record = join(root, 'task.json')
  const saved = JSON.parse(await readFile(record, 'utf8'))
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), review)
  assert.doesNotMatch(await readFile(record, 'utf8'), /合成备忘录|合成原话/u)
  assert.doesNotMatch(JSON.stringify(await service.refreshState()), /合成备忘录|合成原话|reviewDigest/u)
  await assert.rejects(lstat(join(folder, '来信.md')), { code: 'ENOENT' })
  await service.change('stop')

  // Simulate a task that was waiting for confirmation in the previous version.
  await writeFile(record, JSON.stringify({ ...saved, quick: { status: 'review', reviewId: review.id, gaps } }))
  service = new LetterService(options)
  await service.change('start')
  await assert.rejects(retry(), { status: 409 })
  const other = await service.change('sources', { account: 'other', databasePath: dataDir })
  await verify(other.selectedId)
  await assert.rejects(retry(), { status: 404 })
  await verify()
  assert.equal(quick().status, 'failed')
  assert.equal(quick().stage, 'writing')
  assert.equal(quick().reviewId, review.id)
  assert.deepEqual(writes, [review], 'opening an old task does not launch the model')
  await assert.rejects(service.change('quick', {}, '../' + id), { status: 404 })
  const parked = join(dataDir, 'outside')
  await rename(folder, parked)
  await symlink(parked, folder, 'junction')
  await assert.rejects(retry(), { status: 409 })
  await unlink(folder)
  await rename(parked, folder)
  const original = await readFile(file, 'utf8')
  await writeFile(file, JSON.stringify({ ...review, notes: ['替换过的材料'] }))
  await assert.rejects(retry(), { status: 409 })
  await writeFile(file, original)
  available = false
  await assert.rejects(retry(), { status: 409 })
  assert.deepEqual(writes, [review])
  available = true
  await retry()
  await waitFor(() => writes.length === 2)
  await service.change('cancel', {}, id)
  await waitFor(() => quick().status === 'cancelled')
  await retry()
  await waitFor(() => quick().status === 'completed')
  assert.deepEqual(writes, [review, review, review])
  assert.deepEqual(quick().gaps, gaps)
  assert.equal(preparations, 2, 'resuming writing reuses the selected notes')
  assert.equal(sessions, 0)
  await service.change('stop')
})

test('missing caps route writing requests to a single conversation, while collection stays local', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'letter-workflow-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const counters = { writes: 0, conversations: 0, sends: 0 }
  let cap = true
  let handoff = true
  const options = {
    dataDir, discover: async () => [], automaticKeys: async () => ({ state: 'none' }),
    backend: {
      verifySource: async () => ({ label: '合成资料' }),
      rankGroups: async () => [{ id: 'example', kind: 'private', name: '合成资料', count: 1 }],
      async exportGroups(_source, _bounds, _groups, target) {
        await mkdir(target)
        await writeFile(join(target, '导出索引.txt'), '样本.txt · 范围内本人 1 条 · 导出 1 条')
        await writeFile(join(target, '样本.txt'), '今天见到一朵花。')
      },
    },
    conversation: {
      available: () => handoff,
      async create() { return 'session-test-' + (++counters.conversations) },
      async send() { counters.sends++ },
    },
    quickWriter: {
      async capability() { return { available: cap, reason: cap ? undefined : '没有模型额度' } },
      async write() { counters.writes++; throw new QuickUnavailableError('模型已切换') },
    },
  }
  const service = new LetterService(options)
  const waitFor = async (look, status) => {
    for (let i = 0; i < 200; ++i) {
      const record = look()
      if (record?.status === status) return record
      await delay(15)
    }
    assert.fail('等待 ' + status + ' 超时')
  }
  const byId = id => service.state().tasks.find(task => task.id === id)
  await service.change('start')
  const { selectedId } = await service.change('sources', { account: 'fixture', databasePath: dataDir })
  const active = await service.change('prepare', { id: selectedId, consent: true })
  assert.equal(active.quickAvailable, true)
  await service.change('rank', { start: '2026-01-01', end: '2026-01-31' })
  const rank = await waitFor(() => service.state().rank, 'completed')
  const input = { rankId: rank.id, groupIds: ['example'] }
  cap = false
  const collected = (await service.change('export', input)).tasks[0]
  await waitFor(() => byId(collected.id), 'ready')
  assert.deepEqual(counters, { writes: 0, conversations: 0, sends: 0 })
  const first = await service.change('export', { ...input, mode: 'quick' })
  assert.equal(first.quickAvailable, false)
  assert.equal(first.quickUnavailableReason, '没有模型额度')
  const id = first.tasks[0].id
  assert.equal(byId(id).mode, 'free')
  const submitted = await waitFor(() => byId(id), 'submitted')
  assert.equal(submitted.sessionId, 'session-test-1')
  assert.equal(submitted.quick, undefined)
  await service.change('quick', {}, id)
  assert.deepEqual(counters, { writes: 0, conversations: 1, sends: 1 })

  const copy = (await service.change('resume', { mode: 'quick' }, id)).tasks[0]
  assert.equal(copy.mode, 'free')
  assert.equal((await waitFor(() => byId(copy.id), 'submitted')).sessionId, 'session-test-2')
  handoff = false
  await service.change('quick', {}, collected.id)
  const saved = await waitFor(() => byId(collected.id), 'failed')
  assert.equal(saved.hasMaterials, true)
  assert.match(saved.error, /DSH/)
  assert.equal(counters.conversations, 2)
  handoff = true
  cap = true
  await service.change('quick', {}, collected.id)
  const recovered = await waitFor(() => byId(collected.id), 'submitted')
  assert.equal(recovered.mode, 'free')
  assert.equal(recovered.sessionId, 'session-test-3')
  assert.equal(recovered.quick, undefined)
  assert.deepEqual(counters, { writes: 1, conversations: 3, sends: 3 })

  // Simulate a local I/O failure after the complete Markdown was persisted.
  const gaps = { total: 141, batches: [23, 25], fragments: 2, characters: 1024 }
  options.quickWriter.write = async ({ directory, onProgress }) => {
    counters.writes++
    onProgress({ stage: 'reading', checked: 139, total: 141, gaps })
    onProgress({ stage: 'writing', checked: 1, total: 1 })
    await mkdir(join(directory, '快速版', '来信.html'))
    return '完整的 Markdown 正文'
  }
  const retry = (await service.change('resume', { mode: 'quick' }, id)).tasks[0]
  assert.equal((await waitFor(() => byId(retry.id)?.quick, 'failed')).stage, 'rendering')
  assert.deepEqual(byId(retry.id).quick.gaps, gaps, '排版失败后仍然知道哪些片段没能读到')
  const output = join(dataDir, 'tasks', retry.id, '快速版')
  assert.equal(await readFile(join(output, '来信.md'), 'utf8'), '完整的 Markdown 正文')
  await service.change('stop')
  await rm(join(output, '来信.html'), { recursive: true })
  const writtenAt = new Date('2025-12-25T18:00:00Z')
  await utimes(join(output, '来信.md'), writtenAt, writtenAt)
  cap = false
  const restarted = new LetterService(options)
  await restarted.change('start')
  await restarted.change('prepare', { id: selectedId, consent: true })
  assert.deepEqual(restarted.state().tasks.find(item => item.id === retry.id).quick.gaps, gaps)
  await restarted.change('quick', {}, retry.id)
  await waitFor(() => restarted.state().tasks.find(item => item.id === retry.id)?.quick, 'completed')
  const rerendered = await readFile(join(output, '来信.html'), 'utf8')
  assert.match(rerendered, /完整的 Markdown 正文/)
  assert.match(rerendered, /二〇二五年十二月二十六日/u)
  assert.deepEqual(counters, { writes: 2, conversations: 3, sends: 3 })
  assert.deepEqual(restarted.state().savedLetters.find(item => item.id === retry.id).quick.gaps, gaps)

  // A failed run can hand the original folder to DSH, with old and new complete
  // notes in source order. No model output or chat text goes into the prompt.
  cap = true
  const key = 'a'.repeat(64), key2 = 'b'.repeat(64)
  options.quickWriter.write = async ({ notesDirectory }) => {
    await mkdir(notesDirectory, { recursive: true })
    await writeFile(join(notesDirectory, key + '.md'), '旧版合成笔记')
    await writeFile(join(notesDirectory, key2 + '.md'), '新版合成笔记')
    const rows = [
      { stage: 'plan', batches: 141 },
      { stage: '摘记', batch: 'r25.2', action: 'skip', cause: 'refused', ranges: [
        { source: 1, firstLine: 3, lastLine: 4, byteOffset: 116, bytes: 28 },
      ] },
      { stage: '摘记', batch: 'r25.1', outcome: 'cached', key: key2 },
      { stage: '摘记', batch: 'r3', outcome: 'saved', key },
      { stage: '摘记', batch: 'r4', outcome: 'saved', key: '../private' },
      { stage: '合并', batch: 'r5', outcome: 'saved', key },
      { stage: '摘记', batch: 'r6', outcome: 'saved', key: 'c'.repeat(64) },
    ]
    await writeFile(join(notesDirectory, '运行-00000000-0000-0000-0000-000000000000.jsonl'),
      rows.map(row => JSON.stringify(row)).join('\n') + '\n{"truncated"')
    throw new Error('模拟快速模式失败')
  }
  let cwd, prompt
  options.conversation.create = async directory => { cwd = directory; return 'session-test-' + (++counters.conversations) }
  options.conversation.send = async (_session, _request, text) => { counters.sends++; prompt = text }
  const interrupted = (await restarted.change('resume', { mode: 'quick' }, id)).tasks[0]
  await waitFor(() => restarted.state().tasks.find(item => item.id === interrupted.id)?.quick, 'failed')
  assert.equal(counters.conversations, 3)
  await restarted.change('handoff', {}, interrupted.id)
  await restarted.change('handoff', {}, interrupted.id)
  assert.equal(counters.conversations, 4)
  assert.equal(counters.sends, 4)
  assert.equal(cwd, join(dataDir, 'tasks', interrupted.id))
  assert.match(prompt, /摘记索引\.txt/u)
  assert.doesNotMatch(prompt, /一朵花|合成笔记|private/u)
  const index = await readFile(join(cwd, '摘记索引.txt'), 'utf8')
  assert.ok(index.includes('快速版/阅读笔记/' + key + '.md'))
  assert.ok(index.includes('快速版/阅读笔记/' + key2 + '.md'))
  assert.ok(index.indexOf('r3 ·') < index.indexOf('r25.1 ·'))
  assert.match(index, /r25\.2 · 略过.*偏移 116/u)
  assert.doesNotMatch(index, /r[456] ·|private|一朵花|合成笔记/u)
  await restarted.change('stop')
  const history = new LetterService(options)
  await history.loadHistory()
  assert.deepEqual(history.state().savedLetters.find(item => item.id === retry.id).quick.gaps, gaps, '未登录时重读也能查看遗漏')
})
