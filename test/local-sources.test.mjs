import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { discoverSources, discoverSourcesAt } from '../dist/local-sources.js'

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'year-end-source-test-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  return home
}

async function account(parent, name, filename = 'message_0.db') {
  const storage = join(parent, name, 'db_storage')
  const message = join(storage, 'message')
  await mkdir(message, { recursive: true })
  await writeFile(join(message, filename), 'synthetic fixture')
  return storage
}

test('discovers Windows defaults before configuration and keeps source IDs stable', async t => {
  const home = await fixture(t)
  const defaultRoot = join(home, 'Documents', 'xwechat_files')
  const expected = await account(defaultRoot, 'wxid_default')
  const numeric = await account(defaultRoot, '1234567')
  await account(defaultRoot, 'wxid_unsupported', 'unrelated.db')
  const relocated = join(home, 'Moved documents')
  const moved = await account(join(relocated, 'xwechat_files'), 'custom-wechat.id', 'biz_message_0.db')
  const appData = join(home, 'AppData', 'Roaming')
  const config = join(appData, 'Tencent', 'xwechat', 'config')
  await mkdir(config, { recursive: true })
  await writeFile(join(config, 'moved.ini'), '\uFEFF"' + relocated + '"\n')
  await writeFile(join(config, 'duplicate.ini'), join(relocated, 'xwechat_files') + '\n')
  await writeFile(join(config, 'ignored.ini'), 'relative-directory\n')

  const found = await discoverSources({ home, platform: 'win32', appData })
  assert.deepEqual(new Set(found.map(source => source.databasePath)), new Set([numeric, expected]))
  const hex = createHash('sha256').update('wxid_default\0' + expected.toLowerCase()).digest('hex')
  assert.equal(found.find(source => source.account === 'wxid_default').id.replaceAll('-', ''), hex.slice(0, 32))
  const withoutDefaults = { home: join(home, 'Another profile'), platform: 'win32', appData }
  assert.deepEqual((await discoverSources(withoutDefaults)).map(source => source.databasePath), [moved])
})

test('accepts selected data, account, storage and message directories', async t => {
  const home = await fixture(t)
  const root = join(home, 'Custom 微信', 'WeChat Files')
  const expected = await account(root, 'wxid_selected')
  const options = { home, platform: 'win32' }
  for (const location of [join(home, 'Custom 微信'), root, join(root, 'wxid_selected'), expected, join(expected, 'message')]) {
    assert.deepEqual((await discoverSourcesAt(location, options)).map(source => source.databasePath), [expected])
  }
  assert.deepEqual(await discoverSourcesAt('relative', options), [])
  assert.deepEqual(await discoverSourcesAt(join(home, 'missing'), options), [])
})

test('falls back to recognized Windows installations and checks nearby data independently', async t => {
  const home = await fixture(t)
  const runtime = join(home, 'Program Files')
  const installation = join(runtime, 'Tencent', 'Weixin')
  await mkdir(installation, { recursive: true })
  await writeFile(join(installation, 'Weixin.exe'), '')
  const expected = await account(join(runtime, 'Tencent', 'xwechat_files'), 'wxid_portable')
  const options = { home, platform: 'win32' }

  assert.deepEqual((await discoverSourcesAt(installation, options)).map(source => source.databasePath), [expected])
  assert.deepEqual((await discoverSources({ ...options, installationRoots: [runtime] })).map(source => source.databasePath), [expected])
  const standard = await account(join(home, 'Documents', 'xwechat_files'), 'wxid_standard')
  assert.deepEqual((await discoverSources({ ...options, installationRoots: [runtime] })).map(source => source.databasePath), [standard])
  assert.deepEqual((await discoverSourcesAt(installation, options)).map(source => source.databasePath), [expected])

  const secondInstallation = join(home, 'Another disk', 'Weixin')
  await mkdir(secondInstallation, { recursive: true })
  assert.deepEqual(await discoverSourcesAt(secondInstallation, options), [])
  await writeFile(join(secondInstallation, 'Weixin.exe'), '')
  assert.deepEqual((await discoverSourcesAt(secondInstallation, options)).map(source => source.databasePath), [standard])
})

test('finds macOS container data and recognizes an application bundle as a fallback hint', async t => {
  const home = await fixture(t)
  const applications = join(home, 'Applications')
  const application = join(applications, 'WeChat.app')
  await mkdir(join(application, 'Contents'), { recursive: true })
  await writeFile(join(application, 'Contents', 'Info.plist'), '')
  await account(application, 'wxid_ignore_bundle')
  const portable = await account(join(applications, 'xwechat_files'), 'wxid_portable')
  const options = { home, platform: 'darwin' }
  assert.deepEqual((await discoverSourcesAt(application, options)).map(source => source.databasePath), [portable])

  const container = join(home, 'Library', 'Containers', 'com.tencent.xinWeChat', 'Data', 'Documents', 'xwechat_files')
  const standard = await account(container, 'wxid_container')
  assert.deepEqual((await discoverSources(options)).map(source => source.databasePath), [standard])
  assert.deepEqual((await discoverSourcesAt(application, options)).map(source => source.databasePath), [portable])
})
