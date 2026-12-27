import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { LetterService } from '../dist/service.js'

const first = '40000000-0000-0000-0000-000000000001'
const second = '40000000-0000-0000-0000-000000000002'
const history = '40000000-0000-0000-0000-000000000003'
const dates = { start: '2025-01-01', end: '2025-12-31' }
const cachedText = '{"fixture":"authorized-cached-material"}'

async function settled(read, expected) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const value = read()
    if (value?.status === expected) return value
    if (value?.status === 'failed') assert.fail(value.error || 'synthetic task failed')
    await delay(10)
  }
  assert.fail('synthetic task did not settle as ' + expected)
}

async function desktop(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'letter-desktop-'))
  const sources = [history, first, second].map((id, index) => ({
    id, account: 'fixture-' + index, label: '合成昵称' + index, databasePath: join(dataDir, 'fixture-' + index),
  }))
  const catalog = { sources }
  const discover = t.mock.fn(async () => [...catalog.sources])
  const detectAccounts = t.mock.fn(async () => { throw new Error('WeChat is not running in this synthetic test') })
  const cachedManifest = t.mock.fn(() => Buffer.from(cachedText))
  const automaticKeys = t.mock.fn(async () => ({ state: 'none' }))
  const verifySource = t.mock.fn(async source => ({ label: source.account }))
  const rankGroups = t.mock.fn(async () => [{ id: 'group-a', name: '合成群', kind: 'group', count: 3 }])
  const exportGroups = t.mock.fn(async (_source, _bounds, _groups, target) => {
    await mkdir(target, { recursive: true })
    await writeFile(join(target, '导出索引.txt'), '仅用于账号选择回归测试的合成材料')
    await writeFile(join(target, '合成群.txt'), '2025-01-01 合成昵称：合成消息')
  })
  const service = new LetterService({
    dataDir, detectAccounts, discover, cachedManifest, automaticKeys,
    backend: { verifySource, rankGroups, exportGroups },
  })
  t.after(async () => {
    await service.change('stop')
    await rm(dataDir, { recursive: true, force: true })
  })
  return { service, catalog, sources, discover, detectAccounts, cachedManifest, automaticKeys, verifySource, rankGroups, exportGroups }
}

test('startup lists every local account without querying WeChat or reading cached credentials', async t => {
  const { service, sources, detectAccounts, cachedManifest, automaticKeys, verifySource } = await desktop(t)
  const started = await service.change('start')
  assert.deepEqual(started.sources.map(source => source.id), sources.map(source => source.id))
  assert.equal(started.selectedId, undefined)
  assert.equal(started.verified, undefined)
  assert.equal(detectAccounts.mock.callCount(), 0)
  assert.equal(cachedManifest.mock.callCount(), 0)
  assert.equal(automaticKeys.mock.callCount(), 0)

  await assert.rejects(service.change('prepare', { id: history }), { status: 403 })
  await assert.rejects(service.change('prepare', { id: '40000000-0000-0000-0000-000000000099', consent: true }), { status: 404 })
  assert.equal(cachedManifest.mock.callCount(), 0)
  assert.equal(verifySource.mock.callCount(), 0)

  const chosen = await service.change('prepare', { id: history, consent: true })
  assert.equal(chosen.verified?.id, history)
  assert.equal(chosen.selectedId, history)
  assert.equal(detectAccounts.mock.callCount(), 0)
  assert.equal(automaticKeys.mock.callCount(), 0)
})

test('a valid cached account can be ranked and collected with WeChat unavailable', async t => {
  const { service, sources, detectAccounts, cachedManifest, automaticKeys, verifySource, rankGroups, exportGroups } = await desktop(t)
  await service.change('start')
  await service.change('prepare', { id: first, consent: true })
  const chosen = sources.find(source => source.id === first)
  assert.equal(cachedManifest.mock.calls[0].arguments[0].account, chosen.account)
  assert.equal(cachedManifest.mock.calls[0].arguments[0].databasePath, chosen.databasePath)
  assert.equal(verifySource.mock.calls[0].arguments[0].manifestBytes.toString('utf8'), cachedText)

  await service.change('rank', dates)
  const rank = await settled(() => service.state().rank, 'completed')
  const collecting = await service.change('export', { rankId: rank.id, groupIds: ['group-a'] })
  const taskId = collecting.tasks[0].id
  await settled(() => service.state().tasks.find(task => task.id === taskId), 'ready')
  assert.equal(rankGroups.mock.calls[0].arguments[0].account, chosen.account)
  assert.equal(exportGroups.mock.calls[0].arguments[0].account, chosen.account)
  assert.equal(service.state().verified?.id, first)
  assert.equal(detectAccounts.mock.callCount(), 0)
  assert.equal(automaticKeys.mock.callCount(), 0)
  assert.doesNotMatch(JSON.stringify(service.state()), /authorized-cached-material/)
})

test('refreshing the local account list preserves the chosen account and its completed ranking', async t => {
  const { service, catalog, sources, discover, detectAccounts, automaticKeys } = await desktop(t)
  await service.change('start')
  await service.change('prepare', { id: second, consent: true })
  await service.change('rank', dates)
  const rank = await settled(() => service.state().rank, 'completed')
  catalog.sources = sources.filter(source => source.id !== history)
  const refreshed = await service.change('detect')
  assert.deepEqual(refreshed.sources.map(source => source.id), [first, second])
  assert.equal(refreshed.verified?.id, second)
  assert.equal(refreshed.selectedId, second)
  assert.equal(refreshed.rank?.id, rank.id)
  assert.ok(discover.mock.callCount() >= 2)
  assert.equal(detectAccounts.mock.callCount(), 0)
  assert.equal(automaticKeys.mock.callCount(), 0)
})

test('choosing another account clears its predecessor ranking and isolates saved materials', async t => {
  const { service, detectAccounts, automaticKeys, exportGroups } = await desktop(t)
  await service.change('start')
  await service.change('prepare', { id: first, consent: true })
  await service.change('rank', dates)
  const rank = await settled(() => service.state().rank, 'completed')
  const selection = { rankId: rank.id, groupIds: ['group-a'] }
  const collecting = await service.change('export', selection)
  const firstTaskId = collecting.tasks[0].id
  await settled(() => service.state().tasks.find(task => task.id === firstTaskId), 'ready')

  const next = await service.change('prepare', { id: second, consent: true })
  assert.equal(next.selectedId, second)
  assert.equal(next.verified?.id, second)
  assert.equal(next.rank, undefined)
  assert.deepEqual(next.tasks, [])
  await assert.rejects(service.change('export', selection), { status: 409 })
  await assert.rejects(service.artifact(firstTaskId, 'folder'), { status: 404 })
  assert.equal(exportGroups.mock.callCount(), 1)

  const original = await service.change('prepare', { id: first, consent: true })
  assert.equal(original.tasks[0]?.id, firstTaskId)
  assert.equal(original.rank, undefined)
  assert.equal(detectAccounts.mock.callCount(), 0)
  assert.equal(automaticKeys.mock.callCount(), 0)
})

test('manual authorized material is checked without consulting automatic preparation or the cache', async t => {
  const { service, detectAccounts, cachedManifest, automaticKeys, verifySource } = await desktop(t)
  await service.change('start')
  const manifestText = '{"fixture":"explicit-owner-supplied-material"}'
  const prepared = await service.change('prepare', { id: history, consent: true, manifestText })
  assert.equal(prepared.verified?.id, history)
  assert.equal(verifySource.mock.calls[0].arguments[0].manifestBytes.toString('utf8'), manifestText)
  assert.equal(cachedManifest.mock.callCount(), 0)
  assert.equal(automaticKeys.mock.callCount(), 0)
  assert.equal(detectAccounts.mock.callCount(), 0)
})

test('an absent cache delegates to the existing preparation flow only after the account is chosen', async t => {
  const { service, cachedManifest, automaticKeys, verifySource, detectAccounts } = await desktop(t)
  cachedManifest.mock.mockImplementation(() => undefined)
  const suppliedText = '{"fixture":"prepared-locally"}'
  automaticKeys.mock.mockImplementation(async () => ({ state: 'ready', manifestBytes: Buffer.from(suppliedText) }))
  await service.change('start')
  assert.equal(automaticKeys.mock.callCount(), 0)
  const prepared = await service.change('prepare', { id: first, consent: true })
  assert.equal(prepared.verified?.id, first)
  assert.equal(automaticKeys.mock.callCount(), 1)
  assert.equal(verifySource.mock.calls[0].arguments[0].manifestBytes.toString('utf8'), suppliedText)
  assert.equal(detectAccounts.mock.callCount(), 0)
})

test('an unusable cached configuration can request owner-supplied material without keeping stale authorization', async t => {
  const { service, cachedManifest, automaticKeys, verifySource, detectAccounts } = await desktop(t)
  await service.change('start')
  await service.change('prepare', { id: first, consent: true })
  await service.change('rank', dates)
  await settled(() => service.state().rank, 'completed')

  cachedManifest.mock.mockImplementation(() => Buffer.from('{"fixture":"unusable"}'))
  verifySource.mock.mockImplementation(async () => { throw new Error('合成读取配置不可用') })
  automaticKeys.mock.mockImplementation(async () => ({ state: 'incomplete', note: '请提供已有的授权读取资料' }))
  const fallback = await service.change('prepare', { id: second, consent: true })
  assert.equal(fallback.prepareFileRequired, true)
  assert.equal(fallback.selectedId, second)
  assert.equal(fallback.verified, undefined)
  assert.equal(fallback.rank, undefined)
  assert.equal(automaticKeys.mock.callCount(), 1)
  assert.equal(detectAccounts.mock.callCount(), 0)
  assert.doesNotMatch(JSON.stringify(fallback), /fixture.*unusable/)
})

test('refreshing after the selected source disappears clears its authorization and ranking', async t => {
  const { service, catalog, detectAccounts } = await desktop(t)
  await service.change('start')
  await service.change('prepare', { id: first, consent: true })
  await service.change('rank', dates)
  await settled(() => service.state().rank, 'completed')

  catalog.sources = []
  const missing = await service.change('detect')
  assert.deepEqual(missing.sources, [])
  assert.equal(missing.selectedId, undefined)
  assert.equal(missing.verified, undefined)
  assert.equal(missing.rank, undefined)
  await assert.rejects(service.change('rank', dates), { status: 409 })
  assert.equal(detectAccounts.mock.callCount(), 0)
})
