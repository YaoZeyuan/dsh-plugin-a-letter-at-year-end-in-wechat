import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { LetterService } from '../dist/service.js'

const first = '40000000-0000-0000-0000-000000000001'
const second = '40000000-0000-0000-0000-000000000002'
const history = '40000000-0000-0000-0000-000000000003'
const dates = { start: '2025-01-01', end: '2025-12-31' }

async function desktop(t, ...ids) {
  const dataDir = await mkdtemp(join(tmpdir(), 'letter-desktop-'))
  const sources = [history, first, second].map((id, index) => ({
    id, account: 'fixture-' + index, label: '合成昵称' + index, databasePath: join(dataDir, 'fixture-' + index),
  }))
  const activity = { status: 'active', ids }
  const detectAccounts = t.mock.fn(async () => ({ ...activity, ids: [...activity.ids] }))
  const verifySource = t.mock.fn(async source => ({ label: source.account }))
  const rankGroups = t.mock.fn(async () => [{ id: 'group-a', name: '合成群', count: 3 }])
  const exportGroups = t.mock.fn(async () => assert.fail('a stale selection cannot start material collection'))
  const service = new LetterService({
    dataDir, detectAccounts, discover: async () => sources,
    backend: { verifySource, rankGroups, exportGroups },
    automaticKeys: async () => ({ state: 'none' }),
  })
  t.after(async () => {
    await service.change('stop')
    await rm(dataDir, { recursive: true, force: true })
  })
  return { service, activity, detectAccounts, verifySource, rankGroups, exportGroups }
}

test('only active accounts are shown and only a unique match is preselected', async t => {
  const { service, activity, verifySource } = await desktop(t, second)
  const single = await service.change('start')
  assert.deepEqual(single.sources.map(source => source.id), [second])
  assert.equal(single.selectedId, second)
  assert.equal(single.verified, undefined)
  activity.ids = [first, second]
  const multiple = await service.change('detect')
  assert.deepEqual(multiple.sources.map(source => source.id), [first, second])
  assert.equal(multiple.selectedId, undefined)
  await assert.rejects(service.change('prepare', { id: history, consent: true }), { status: 409 })
  await assert.rejects(service.change('prepare', { id: second }), { status: 403 })
  assert.equal(verifySource.mock.callCount(), 0)
  const chosen = await service.change('prepare', { id: second, consent: true })
  assert.equal(chosen.verified?.id, second)
  assert.equal(chosen.selectedId, second)
  activity.ids = [second]
  assert.equal((await service.change('detect')).verified?.id, second)
  activity.ids = [first, second]
  assert.equal((await service.change('detect')).verified, undefined)
})

test('missing or uncertain login never falls back to a historical account', async t => {
  const { service, activity, detectAccounts, verifySource } = await desktop(t)
  activity.status = 'inactive'
  await service.change('start')
  for (const status of ['inactive', 'missing', 'unknown']) {
    activity.status = status
    const snapshot = await service.change('detect')
    assert.equal(snapshot.accountStatus, status)
    assert.deepEqual(snapshot.sources, [])
    assert.equal(snapshot.selectedId, undefined)
    await assert.rejects(service.change('prepare', { id: first, consent: true }), { status: 409 })
  }
  detectAccounts.mock.mockImplementation(async () => { throw new Error('synthetic detection failure') })
  const unavailable = await service.change('detect')
  assert.equal(unavailable.accountStatus, 'unknown')
  assert.deepEqual(unavailable.sources, [])
  assert.equal(verifySource.mock.callCount(), 0)
})

test('a switch while the consent dialog is open invalidates the original choice', async t => {
  const { service, activity, verifySource } = await desktop(t, first)
  const { selectedId } = await service.change('start')
  activity.ids = [second]
  await assert.rejects(service.change('prepare', { id: selectedId, consent: true }), { status: 409 })
  assert.equal(verifySource.mock.callCount(), 0)
  assert.equal(service.state().verified, undefined)
  assert.equal(service.state().selectedId, second)
})

test('switching before collection clears consent and the previous account’s ranking', async t => {
  const { service, activity, rankGroups, exportGroups } = await desktop(t, first)
  await service.change('start')
  await service.change('prepare', { id: first, consent: true })
  await service.change('rank', dates)
  await setImmediate()
  const rank = service.state().rank
  assert.equal(rank.status, 'completed')
  const selection = { rankId: rank.id, groupIds: ['group-a'] }
  activity.ids = [second]
  await assert.rejects(service.change('export', selection), { status: 409 })
  const next = service.state()
  assert.equal(next.selectedId, second)
  assert.equal(next.verified, undefined)
  assert.equal(next.rank, undefined)
  assert.deepEqual(next.tasks, [])
  await assert.rejects(service.change('rank', dates), { status: 409 })
  assert.equal(rankGroups.mock.callCount(), 1)
  await service.change('prepare', { id: second, consent: true })
  await assert.rejects(service.change('export', selection), { status: 409 })
  assert.equal(exportGroups.mock.callCount(), 0)
})
