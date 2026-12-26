import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, createHmac, pbkdf2Sync } from 'node:crypto'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import Database from 'better-sqlite3-multiple-ciphers'
import { createFixture } from './data-fixture.mjs'
import { scanWechatProcesses, blobCandidates, matchCandidates } from '../reader/dist/accounts/wechat-key-scan.js'
import { windowsWechatMemory } from '../reader/dist/accounts/windows-wechat-memory.js'
import { refreshLocalKeys } from '../reader/dist/accounts/local-key-recovery.js'
import {
  collectDatabasePages, deleteCachedKeys, keyCacheFile, readCachedManifest, requiredDatabasePages, saveCachedPageKeys,
} from '../reader/dist/accounts/local-key-files.js'
import { LetterService } from '../dist/service.js'

const key = Buffer.alloc(32, 13)
const mask = Buffer.from('d2c7442458020000004889442450488b450048844c2448488944254048584c24', 'hex')
const literal = (candidate, salt) => Buffer.from(`x'${candidate.toString('hex')}${salt.toString('hex')}'`)
const masked = blob => Buffer.from(blob.map((byte, index) => byte ^ mask[index % mask.length]))

async function fixture(t, actualKey = key) {
  const directory = await mkdtemp(join(tmpdir(), 'letter-key-scanner-'))
  t.after(async () => { await rm(directory, { recursive: true, force: true }) })
  const filename = join(directory, 'test.db')
  const db = new Database(filename)
  try {
    db.pragma("cipher='sqlcipher'")
    db.pragma('legacy=4')
    db.pragma(`key="x'${actualKey.toString('hex')}'"`)
    db.exec('CREATE TABLE fixture(value); INSERT INTO fixture VALUES (1)')
  } finally { db.close() }
  return { directory, page: (await readFile(filename)).subarray(0, 4096),
    account: { account: 'fixture', database_path: directory }, relative: 'test.db' }
}

async function encryptedFile(filename, actualKey) {
  await mkdir(dirname(filename), { recursive: true })
  const db = new Database(filename)
  try {
    db.pragma("cipher='sqlcipher'")
    db.pragma('legacy=4')
    db.pragma(`key="x'${actualKey.toString('hex')}'"`)
    db.exec('CREATE TABLE fixture(value); INSERT INTO fixture VALUES (1)')
  } finally { db.close() }
}

test('masked WCDB config candidates must pass the matching encrypted database page', async t => {
  const database = await fixture(t)
  const salt = database.page.subarray(0, 16)
  for (const blob of [literal(key, salt), masked(literal(key, salt))]) {
    const found = new Map()
    matchCandidates(blobCandidates(blob), [database], found, performance.now() + 1000)
    assert.deepEqual(found.get(0), key)
    const corrupted = { ...database, page: Buffer.from(database.page) }
    corrupted.page[100] ^= 1
    const rejected = new Map()
    matchCandidates(blobCandidates(blob), [corrupted], rejected, performance.now() + 1000)
    assert.equal(rejected.size, 0)
  }
})

test('salt-bounded passphrases reproduce the legacy SQLCipher derivation', async t => {
  const database = await fixture(t)
  const salt = database.page.subarray(0, 16)
  const passphrase = Buffer.alloc(32, 29)
  const derived = pbkdf2Sync(passphrase, salt, 256000, 32, 'sha512')
  // A keyed fixture has a random salt. Recompute only the stored HMAC to model the derived raw key.
  const page = Buffer.from(database.page)
  const macKey = pbkdf2Sync(derived, Buffer.from(salt.map(byte => byte ^ 0x3a)), 2, 32, 'sha512')
  const signature = createHmac('sha512', macKey).update(page.subarray(16, 4096 - 64)).update(Buffer.from([1, 0, 0, 0])).digest()
  signature.copy(page, 4096 - 64)
  const found = new Map()
  matchCandidates(blobCandidates(masked(literal(passphrase, salt))), [{ ...database, page }], found, performance.now() + 3000)
  assert.deepEqual(found.get(0), derived)
})

test('the config object scan closes its read-only handle and returns only counts', async t => {
  const database = await fixture(t)
  const data = Buffer.alloc(2 * 1024 * 1024 + 256)
  const base = 0x10000n
  const marker = 0x200000 - 10
  Buffer.from('com.Tencent.WCDB.Config.Cipher').copy(data, marker)
  data.writeBigUInt64LE(base + BigInt(marker), 64)
  data.writeBigUInt64LE(BigInt(Buffer.byteLength('com.Tencent.WCDB.Config.Cipher')), 72)
  data.writeBigUInt64LE(base + 512n, 48 + 0x28)
  const blob = masked(literal(key, database.page.subarray(0, 16)))
  data.writeBigUInt64LE(base + 768n, 512 + 0x88 + 8)
  data.writeBigUInt64LE(BigInt(blob.length), 512 + 0x88 + 16)
  blob.copy(data, 768)
  let closed = false
  const found = new Map()
  const stats = scanWechatProcesses([database], found, performance.now() + 3000, {
    processes: () => [1],
    open: () => ({
      read: (address, length) => data.subarray(Number(address - base), Number(address - base) + length),
      regions: () => [{ address: base, size: BigInt(data.length) }],
      close: () => { closed = true },
    }),
  })
  assert.deepEqual(found.get(0), key)
  assert.equal(stats.cipher_objects, 1)
  assert.equal(closed, true)
  assert.ok(!JSON.stringify(stats).includes(key.toString('hex')))
})

test('official Windows APIs read a synthetic key held by a test child', { skip: process.platform !== 'win32' }, async t => {
  const database = await fixture(t)
  const executable = join(database.directory, 'Weixin.exe')
  await cp(process.execPath, executable)
  const require = createRequire(import.meta.url)
  const script = `const koffi=require(${JSON.stringify(require.resolve('koffi'))});
    const data=Buffer.from(${JSON.stringify(literal(key, database.page.subarray(0, 16)).toString())});
    process.stdout.write(JSON.stringify({address:String(koffi.address(data)),length:data.length})+'\\n');
    setInterval(()=>{data[0]=120},1000);`
  const child = spawn(executable, ['-e', script], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill(); await once(child, 'exit') } })
  const payload = await new Promise((resolve, reject) => {
    let text = ''
    child.once('error', reject)
    child.once('exit', () => reject(new Error('Test child exited before producing its fixture address')))
    child.stdout.on('data', chunk => { text += chunk; if (text.includes('\n')) resolve(JSON.parse(text.split('\n')[0])) })
  })
  const deadline = performance.now() + 5000
  const memory = windowsWechatMemory(deadline)
  assert.ok(memory.processes().includes(child.pid))
  const found = new Map()
  const stats = scanWechatProcesses([database], found, deadline, {
    processes: () => [child.pid],
    open: id => {
      const instance = memory.open(id)
      return { ...instance, regions: () => [{ address: BigInt(payload.address), size: BigInt(payload.length) }] }
    },
  })
  assert.deepEqual(found.get(0), key)
  assert.equal(stats.readable_processes, 1)
  child.kill()
  await once(child, 'exit')
})

test('verified keys are cached per account directory and reused without scanning memory again', async t => {
  const root = await mkdtemp(join(tmpdir(), 'letter-key-cache-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const storage = join(root, 'wxid_fixture_1234', 'db_storage')
  await encryptedFile(join(storage, 'contact', 'contact.db'), key)
  const account = { account: 'wxid_fixture_1234', database_path: storage }
  const dataDir = join(root, 'plugin-data')
  const pages = collectDatabasePages([account])
  assert.equal(pages.length, 1)
  assert.equal(pages[0].relative, 'contact/contact.db')
  const blob = literal(key, pages[0].page.subarray(0, 16))
  const address = 0x10000n
  let scans = 0
  const memory = {
    processes: () => { scans++; return [7] },
    open: () => ({
      read: (at, size) => blob.subarray(Number(at - address), Number(at - address) + size),
      regions: () => [{ address, size: BigInt(blob.length) }],
      close: () => {},
    }),
  }
  const input = { account, dataDir }
  const first = refreshLocalKeys(input, {
    deadlineMs: 3000, memory, activeAccounts: () => new Set([storage]),
  })
  assert.equal(first.state, 'ready')
  assert.equal(first.checked_databases, 1)
  assert.equal(first.verified_databases, 1)
  assert.equal(first.recovered_databases, 1)
  assert.equal(first.scanned, true)
  assert.match(first.note, /已取得并验证 1 个数据库的密钥/u)
  assert.ok(!JSON.stringify(first).includes(key.toString('hex')))
  const cache = keyCacheFile(dataDir, account.account, storage)
  const identity = createHash('sha256').update(account.account + '\0' + storage.toLowerCase()).digest('hex')
  assert.equal(cache, join(dataDir, 'keys', identity + '.json'))
  const stored = JSON.parse(await readFile(cache, 'utf8'))
  assert.equal(stored['contact/contact.db'].enc_key, key.toString('hex'))
  assert.equal(stored['contact/contact.db'].salt, pages[0].page.subarray(0, 16).toString('hex'))

  // A stale cached key is ignored and replaced only after a fresh candidate passes the page HMAC.
  await writeFile(cache, JSON.stringify({ 'contact/contact.db': '00'.repeat(32) }))
  const refreshed = refreshLocalKeys(input, {
    deadlineMs: 3000, memory, activeAccounts: () => new Set([storage]),
  })
  assert.equal(scans, 2)
  assert.equal(refreshed.recovered_databases, 1)
  assert.equal(refreshed.state, 'ready')

  const reused = refreshLocalKeys(input, {
    memory: { processes: () => { throw new Error('a complete cache must not scan memory') }, open: () => { throw new Error('unexpected open') } },
    activeAccounts: () => { throw new Error('a complete cache must not query active files') },
  })
  assert.equal(reused.state, 'ready')
  assert.equal(reused.scanned, false)
  assert.equal(reused.recovered_databases, 0)
  assert.equal(scans, 2)
  assert.match(reused.note, /复用本地密钥缓存/u)
  const cached = readCachedManifest(dataDir, account.account, storage)
  try {
    assert.ok(cached?.toString('utf8').includes(key.toString('hex')))
  } finally { cached?.fill(0) }
  assert.throws(() => saveCachedPageKeys(pages, new Map([[0, Buffer.alloc(32)]]), dataDir, account.account, storage),
    /未经数据库页校验/u)
  assert.equal(deleteCachedKeys(dataDir, account.account, storage), true)
  assert.equal(readCachedManifest(dataDir, account.account, storage), undefined)
  assert.equal(deleteCachedKeys(dataDir, account.account, storage), false)
})

test('the default prepare path recovers keys once and verifies the account again after restart without a manifest', { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'letter-auto-service-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const fixtureData = await createFixture(root, { encrypted: true })
  const dataDir = join(root, 'plugin-data')
  const account = fixtureData.source.account
  const databasePath = fixtureData.source.databasePath
  await rm(fixtureData.source.manifestPath)
  const owner = { account, database_path: databasePath }
  const pages = requiredDatabasePages(collectDatabasePages([owner]))
  assert.equal(pages.length, 4)
  const secret = Buffer.from('21'.repeat(32), 'hex')
  const blob = literal(secret, pages.find(page => page.relative === 'contact/contact.db').page.subarray(0, 16))
  const address = 0x10000n
  const recovered = refreshLocalKeys({ account: owner, dataDir }, {
    deadlineMs: 3000,
    activeAccounts: () => new Set([databasePath]),
    memory: {
      processes: () => [17],
      open: () => ({
        read: (at, size) => blob.subarray(Number(at - address), Number(at - address) + size),
        regions: () => [{ address, size: BigInt(blob.length) }],
        close: () => {},
      }),
    },
  })
  assert.equal(recovered.state, 'ready')
  assert.equal(recovered.checked_databases, 4)
  assert.equal(recovered.recovered_databases, 4)

  const id = '20000000-0000-0000-0000-000000000001'
  const options = {
    dataDir, generate: async () => '',
    discover: async () => [{ id, account, databasePath, label: account }],
  }
  const service = new LetterService(options)
  await service.change('start')
  const prepared = await service.change('prepare', { id, consent: true })
  assert.equal(prepared.verified?.id, id)
  assert.equal(prepared.verified?.label, '合成账号')
  assert.equal(prepared.prepareFileRequired, undefined)
  assert.equal(prepared.prepareNotice, undefined)
  assert.equal(JSON.stringify(prepared).includes(secret.toString('hex')), false)
  await service.change('stop')
  assert.ok((await readFile(keyCacheFile(dataDir, account, databasePath), 'utf8')).includes(secret.toString('hex')))

  const restarted = new LetterService(options)
  await restarted.change('start')
  const again = await restarted.change('prepare', { id, consent: true })
  assert.equal(again.verified?.id, id)
  assert.equal(again.verified?.label, '合成账号')
  assert.equal(again.prepareFileRequired, undefined)
  assert.equal(again.prepareNotice, undefined)
  await restarted.change('stop')
})

test('logout removes only the current account key cache and clears in-memory credentials', async t => {
  const root = await mkdtemp(join(tmpdir(), 'letter-logout-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dataDir = join(root, 'plugin-data')
  const firstId = '20000000-0000-0000-0000-000000000003'
  const secondId = '20000000-0000-0000-0000-000000000004'
  const firstAccount = 'wxid_logout_a'
  const secondAccount = 'wxid_logout_b'
  const firstStorage = join(root, firstAccount, 'db_storage')
  const secondStorage = join(root, secondAccount, 'db_storage')
  const firstKey = Buffer.alloc(32, 0x31)
  const secondKey = Buffer.alloc(32, 0x32)
  for (const [storage, account, secret] of [[firstStorage, firstAccount, firstKey], [secondStorage, secondAccount, secondKey]]) {
    await encryptedFile(join(storage, 'contact', 'contact.db'), secret)
    const pages = collectDatabasePages([{ account, database_path: storage }])
    assert.equal(pages.length, 1)
    saveCachedPageKeys(pages, new Map([[0, secret]]), dataDir, account, storage)
  }
  const sources = [
    { id: firstId, account: firstAccount, databasePath: firstStorage, label: '账号甲' },
    { id: secondId, account: secondAccount, databasePath: secondStorage, label: '账号乙' },
  ]
  const issued = []
  let automaticCalls = 0
  const service = new LetterService({
    dataDir, discover: async () => sources,
    backend: { async verifySource(source) { return { label: source.account === firstAccount ? '合成甲' : '合成乙' } } },
    automaticKeys: async source => {
      automaticCalls++
      const cached = readCachedManifest(dataDir, source.account, source.databasePath)
      if (!cached) return { state: 'incomplete', note: '本机没有可用的密钥缓存' }
      issued.push(cached)
      return { state: 'ready', manifestBytes: cached, note: '复用本地密钥缓存。' }
    },
  })
  await service.change('start')
  const first = await service.change('prepare', { id: firstId, consent: true })
  assert.equal(first.verified?.id, firstId)
  assert.equal(first.verified?.label, '合成甲')
  assert.equal(issued.length, 1)
  assert.equal(issued[0].every(byte => byte === 0), false)
  const cachedFirst = await readFile(keyCacheFile(dataDir, firstAccount, firstStorage), 'utf8')
  assert.ok(cachedFirst.includes(firstKey.toString('hex')))
  const cachedSecond = readCachedManifest(dataDir, secondAccount, secondStorage)
  assert.ok(cachedSecond?.toString('utf8').includes(secondKey.toString('hex')))
  cachedSecond?.fill(0)

  const loggedOut = await service.change('logout', { id: firstId })
  assert.equal(loggedOut.verified, undefined)
  assert.equal(loggedOut.prepareNotice, undefined)
  assert.equal(loggedOut.rank, undefined)
  assert.equal(issued[0].every(byte => byte === 0), true, 'logout clears the service-owned manifest buffer')
  assert.equal(readCachedManifest(dataDir, firstAccount, firstStorage), undefined)
  await assert.rejects(readFile(keyCacheFile(dataDir, firstAccount, firstStorage)), { code: 'ENOENT' })
  const stillCached = readCachedManifest(dataDir, secondAccount, secondStorage)
  try {
    assert.ok(stillCached?.toString('utf8').includes(secondKey.toString('hex')), 'another account cache must survive')
  } finally { stillCached?.fill(0) }
  await assert.rejects(service.change('rank', { start: '2026-01-01', end: '2026-12-31' }), { status: 409 })
  await assert.rejects(service.change('logout', { id: 'not-an-account' }), { status: 422 })
  await assert.rejects(service.change('logout', { id: '20000000-0000-0000-0000-000000000099' }), { status: 404 })

  const retry = await service.change('prepare', { id: firstId, consent: true })
  assert.equal(automaticCalls, 2)
  assert.equal(retry.verified, undefined)
  assert.equal(retry.prepareFileRequired, true)
  assert.match(retry.prepareNotice, /本机没有可用的密钥缓存/u)
  const second = await service.change('prepare', { id: secondId, consent: true })
  assert.equal(automaticCalls, 3)
  assert.equal(second.verified?.id, secondId)
  assert.equal(second.verified?.label, '合成乙')
  assert.equal(issued.length, 2)
  await service.change('stop')
  assert.equal(issued[1].every(byte => byte === 0), true)
})

test('automatic key failure reports a safe notice and keeps the explicit manifest fallback', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'letter-auto-fallback-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const id = '20000000-0000-0000-0000-000000000002'
  const source = { id, account: 'fixture', databasePath: dataDir, label: 'fixture' }
  let automaticCalls = 0
  let backendCalls = 0
  const backend = {
    async verifySource(prepared) {
      backendCalls++
      assert.equal(prepared.manifestBytes?.toString('utf8'), '{"fixture":"synthetic-only"}')
      return { label: '合成账号' }
    },
  }
  const service = new LetterService({
    dataDir, generate: async () => '', backend, discover: async () => [source],
    automaticKeys: async () => {
      automaticCalls++
      return { state: 'incomplete', note: '已验证 0/2 个数据库，contact/contact.db尚无可用密钥。未发现正在运行的 Windows 微信，请先登录微信后重新读取' }
    },
  })
  await service.change('start')
  const fallback = await service.change('prepare', { id, consent: true })
  assert.equal(automaticCalls, 1)
  assert.equal(backendCalls, 0)
  assert.equal(fallback.verified, undefined)
  assert.equal(fallback.validating, false)
  assert.equal(fallback.prepareFileRequired, true)
  assert.match(fallback.prepareNotice, /未发现正在运行的 Windows 微信/u)
  assert.ok(!/[a-f0-9]{64}/i.test(JSON.stringify(fallback)))

  const manual = await service.change('prepare', { id, consent: true, manifestText: '{"fixture":"synthetic-only"}' })
  assert.equal(automaticCalls, 1)
  assert.equal(backendCalls, 1)
  assert.equal(manual.verified?.label, '合成账号')
  assert.equal(manual.prepareNotice, undefined)
  await service.change('stop')
})
