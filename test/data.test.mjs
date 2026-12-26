import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import Database from 'better-sqlite3-multiple-ciphers'
import { exportGroups, rankGroups, readProfile, verifySource } from '../dist/data.js'
import { createFixture } from './data-fixture.mjs'

test('reads only the owner profile from a contact-only source with an account folder suffix', async t => {
  const root = await mkdtemp(join(tmpdir(), 'letter-contact-only-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const account = 'wxid_fixture_abcd'
  const databasePath = join(root, account, 'db_storage')
  const contactDir = join(databasePath, 'contact')
  await mkdir(contactDir, { recursive: true })
  const avatarUrl = 'https://wx.qlogo.cn/owner-profile'
  const contacts = new Database(join(contactDir, 'contact.db'))
  try {
    contacts.exec('CREATE TABLE contact (username TEXT, nick_name TEXT, remark TEXT, small_head_url TEXT)')
    const add = contacts.prepare('INSERT INTO contact VALUES (?, ?, ?, ?)')
    add.run('wxid_other', '其他联系人', '', '')
    add.run('wxid_fixture', '本人昵称', '联系人备注', avatarUrl)
  } finally {
    contacts.close()
  }
  const source = { account, databasePath }
  assert.deepEqual(await readProfile(source), { account: 'wxid_fixture', label: '本人昵称', avatarUrl })
  await assert.rejects(verifySource(source))
})

test('ranks private and group chats together and exports selected conversations across two shards', { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'letter-data-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { source, bounds, expected } = await createFixture(root)
  assert.deepEqual(await verifySource(source), { label: '合成账号', account: 'fixture-owner', shards: 2 })
  await assert.rejects(verifySource({ ...source, account: 'missing-owner' }), /找不到所填微信账号/)
  const moves = []
  const groups = await rankGroups(source, bounds, { onProgress: progress => moves.push(progress) })
  assert.deepEqual(groups, expected)
  assert.equal(groups.reduce((sum, item) => sum + item.count, 0), 175)
  assert.deepEqual(groups.map(item => item.kind), ['private', 'group', 'group', 'group', 'group'])
  assert.ok(!groups.some(item => item.id === 'fixture-no-reply' || item.id === 'fixture-no-owner@chatroom'))
  assert.deepEqual(moves.map(({ checked, total }) => [checked, total]), [[0, 2], [1, 2], [2, 2]])

  const folder = join(root, '聊天记录')
  const progress = []
  const result = await exportGroups(source, bounds, groups.slice(0, 2), folder, { onProgress: entry => progress.push(entry) })
  assert.equal(result.count, 117)
  assert.equal(result.count, result.total_count)
  assert.equal(result.total_sessions, 2)
  assert.ok(progress.some(({ stage, total }) => stage === 'planning' && total === 2))
  assert.ok(progress.some(({ stage, checked, total }) => stage === 'writing' && checked === total && total === 117))
  const files = await readdir(folder)
  assert.equal(files.length, 3)
  const index = await readFile(join(folder, '导出索引.txt'), 'utf8')
  assert.match(index, /测试群 1\.txt · 范围内本人 40 条 · 导出 41 条/)
  assert.match(index, /同行者\.txt · 范围内本人 75 条 · 导出 76 条/)
  assert.doesNotMatch(index, /测试群 [234]|旁听群|未回复的朋友/)
  const personal = await readFile(join(folder, files.find(file => file.endsWith('同行者.txt'))), 'utf8')
  assert.ok(files.some(file => file.endsWith('-对话-同行者.txt')))
  assert.match(personal, /会话 · 对话 · 同行者/u)
  assert.match(personal, /对话里的问候/)
  assert.match(personal, /合成发言 75/)
  assert.doesNotMatch(personal, /上一年的发言|最后锚点之后的他人消息|回看那个春天/)
  const text = await readFile(join(folder, files.find(file => file.endsWith('测试群 1.txt'))), 'utf8')
  assert.match(text, /同行者的一条上下文/)
  assert.match(text, /回看那个春天/)
  assert.match(text, /合成发言 40/)
  assert.doesNotMatch(text, /上一年的发言|最后锚点之后的他人消息|对话里的问候/)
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

test('verifies, ranks and exports with in-memory authorized material after the fixture manifest is removed', { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'letter-data-memory-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { source: fixture, bounds, expected } = await createFixture(root, { encrypted: true })
  const manifestBytes = await readFile(fixture.manifestPath)
  t.after(() => { manifestBytes.fill(0) })
  await rm(fixture.manifestPath)

  const source = { account: fixture.account, databasePath: fixture.databasePath, manifestBytes }
  assert.equal((await verifySource(source)).label, '合成账号')
  const groups = await rankGroups(source, bounds)
  assert.deepEqual(groups, expected)
  const result = await exportGroups(source, bounds, groups.slice(0, 2), join(root, '聊天记录'))
  assert.equal(result.count, 117)
})
