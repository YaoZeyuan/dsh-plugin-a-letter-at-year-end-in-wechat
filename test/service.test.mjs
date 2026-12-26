import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { dateBounds, LetterService } from '../dist/service.js'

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

test('the task keeps its TXT on retry and stays scoped to the verified account after restarting', async t => {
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
  let attempted = 0
  const generate = async ({ directory }) => {
    assert.equal(await readFile(join(directory, '聊天记录', '导出索引.txt'), 'utf8'), '调试资料\n')
    if (++attempted === 1) throw new Error('合成模型暂不可用')
    return '愿你记住这段对话。\n\n<script>window.test = true</script>'
  }
  const service = new LetterService({ dataDir, generate, backend, discover: async () => [] })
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
  await service.change('write', {}, task.id)
  await waitFor(() => service.state().tasks[0], 'failed')
  assert.ok(service.state().tasks[0].hasMaterials)
  await service.change('write', {}, task.id)
  await waitFor(() => service.state().tasks[0], 'completed')
  const html = await readFile(await service.artifact(task.id, 'letter'), 'utf8')
  assert.match(html, /愿你记住这段对话/u)
  assert.doesNotMatch(html, /<script>/u)
  await service.change('stop')
  assert.equal(service.state().savedLetters[0]?.id, task.id)
  assert.equal(await readFile(await service.artifact(task.id, 'letter'), 'utf8'), html)
  await assert.rejects(service.artifact(task.id, 'folder'), { status: 409 })
  const cold = new LetterService({ dataDir, generate, backend, discover: async () => [] })
  await cold.loadHistory()
  assert.equal(cold.state().savedLetters[0]?.id, task.id)
  assert.equal(await readFile(await cold.artifact(task.id, 'letter'), 'utf8'), html)
  await service.change('start')
  const other = await service.change('sources', { account: 'second', databasePath: dataDir })
  await service.change('prepare', { id: other.selectedId, consent: true })
  assert.equal(service.state().tasks.length, 0)
  await assert.rejects(service.artifact(task.id, 'folder'), { status: 404 })
  await service.change('prepare', { id: firstId, consent: true })
  assert.equal(await readFile(await service.artifact(task.id, 'letter'), 'utf8'), html)
  await service.change('stop')
})
