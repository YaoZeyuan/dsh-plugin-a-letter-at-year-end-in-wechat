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
  await service.change('verify', { id: firstId })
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
  await service.change('start')
  const other = await service.change('sources', { account: 'second', databasePath: dataDir })
  await service.change('verify', { id: other.selectedId })
  assert.equal(service.state().tasks.length, 0)
  await assert.rejects(service.artifact(task.id, 'letter'), { status: 404 })
  await service.change('verify', { id: firstId })
  assert.equal(await readFile(await service.artifact(task.id, 'letter'), 'utf8'), html)
  await service.change('stop')
})
