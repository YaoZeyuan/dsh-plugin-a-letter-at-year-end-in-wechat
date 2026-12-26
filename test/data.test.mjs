import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { exportGroups, rankGroups, verifySource } from '../dist/data.js'
import { createFixture } from './data-fixture.mjs'

test('exports only selected groups from validated databases across two message shards', { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'letter-data-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { source, bounds, expected } = await createFixture(root)
  assert.deepEqual(await verifySource(source), { label: '合成账号', account: 'fixture-owner', shards: 2 })
  await assert.rejects(verifySource({ ...source, account: 'missing-owner' }), /找不到所填微信账号/)
  const moves = []
  const groups = await rankGroups(source, bounds, { onProgress: progress => moves.push(progress) })
  assert.deepEqual(groups, expected)
  assert.deepEqual(moves.map(({ checked, total }) => [checked, total]), [[0, 2], [1, 2], [2, 2]])

  const folder = join(root, '聊天记录')
  const progress = []
  const result = await exportGroups(source, bounds, groups.slice(0, 2), folder, { onProgress: entry => progress.push(entry) })
  assert.equal(result.count, 82)
  assert.equal(result.count, result.total_count)
  assert.equal(result.total_sessions, 2)
  assert.ok(progress.some(({ stage, total }) => stage === 'planning' && total === 2))
  assert.ok(progress.some(({ stage, checked, total }) => stage === 'writing' && checked === total && total === 82))
  const files = await readdir(folder)
  assert.equal(files.length, 3)
  assert.match(await readFile(join(folder, '导出索引.txt'), 'utf8'), /测试群 1\.txt · 范围内本人 40 条 · 导出 41 条/)
  const text = await readFile(join(folder, files.find(file => file.endsWith('测试群 1.txt'))), 'utf8')
  assert.match(text, /同行者的一条上下文/)
  assert.match(text, /回看那个春天/)
  assert.match(text, /合成发言 40/)
  assert.doesNotMatch(text, /上一年的发言|最后锚点之后的他人消息/)
  await assert.rejects(exportGroups(source, bounds, groups, folder), /聊天记录文件夹已存在/)
})

test('reads encrypted fixtures only with their explicitly supplied local manifest', { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'letter-data-manifest-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { source, bounds, expected } = await createFixture(root, { encrypted: true })
  assert.equal((await verifySource(source)).label, '合成账号')
  assert.deepEqual(await rankGroups(source, bounds), expected)
  await assert.rejects(verifySource({ ...source, manifestPath: undefined }), /无法只读查询 contact\/contact.db/)
})
