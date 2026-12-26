import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHmac, pbkdf2Sync } from 'node:crypto'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import Database from 'better-sqlite3-multiple-ciphers'
import { createFixture } from './data-fixture.mjs'
import { scanWechatProcesses, blobCandidates, matchCandidates } from '../reader/dist/accounts/wechat-key-scan.js'
import { windowsWechatMemory } from '../reader/dist/accounts/windows-wechat-memory.js'
import { recoverLocalKeys } from '../reader/dist/accounts/local-key-recovery.js'
import { collectDatabasePages, requiredDatabasePages, verifiedManifest } from '../reader/dist/accounts/local-key-files.js'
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

test('recovered keys stay in the returned memory manifest and never touch a cache or data directory', async t => {
  const root = await mkdtemp(join(tmpdir(), 'letter-key-memory-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const storage = join(root, 'wxid_fixture_1234', 'db_storage')
  await encryptedFile(join(storage, 'contact', 'contact.db'), key)
  const account = { account: 'wxid_fixture_1234', database_path: storage }
  const before = (await readdir(root, { recursive: true })).sort()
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
  const first = recoverLocalKeys({ account }, { deadlineMs: 3000, memory })
  assert.equal(first.summary.state, 'ready')
  assert.equal(first.summary.checked_databases, 1)
  assert.equal(first.summary.verified_databases, 1)
  assert.equal(first.summary.recovered_databases, 1)
  assert.equal(first.summary.scanned, true)
  assert.match(first.summary.note, /已取得并验证 1 个数据库的密钥/u)
  assert.ok(!JSON.stringify(first.summary).includes(key.toString('hex')))
  assert.ok(first.manifest instanceof Buffer)
  const manifest = JSON.parse(first.manifest.toString('utf8'))
  assert.equal(manifest['contact/contact.db'].enc_key, key.toString('hex'))
  assert.equal(manifest['contact/contact.db'].salt, pages[0].page.subarray(0, 16).toString('hex'))
  first.manifest.fill(0)
  assert.deepEqual((await readdir(root, { recursive: true })).sort(), before, 'recovery must not create or change any file')
  await assert.rejects(readFile(join(root, 'plugin-data', 'keys')), { code: 'ENOENT' })

  // Without a persisted cache, the next service session must recover again from the running WeChat.
  const second = recoverLocalKeys({ account }, { deadlineMs: 3000, memory })
  assert.equal(scans, 2)
  assert.equal(second.summary.scanned, true)
  assert.equal(second.summary.recovered_databases, 1)
  assert.equal(second.summary.state, 'ready')
  assert.ok(second.manifest instanceof Buffer)
  second.manifest.fill(0)
  assert.deepEqual((await readdir(root, { recursive: true })).sort(), before)
  assert.throws(() => verifiedManifest(pages, new Map([[0, Buffer.alloc(32)]])), /未经数据库页校验/u)
})

test('each service session recovers in-memory keys, clears them on stop and never writes a key cache', { timeout: 60_000 }, async t => {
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
  let scans = 0
  const issued = []
  const automaticKeys = async source => {
    const recovered = recoverLocalKeys({ account: { account: source.account, database_path: source.databasePath } }, {
      deadlineMs: 3000,
      memory: {
        processes: () => { scans++; return [17] },
        open: () => ({
          read: (at, size) => blob.subarray(Number(at - address), Number(at - address) + size),
          regions: () => [{ address, size: BigInt(blob.length) }],
          close: () => {},
        }),
      },
    })
    assert.equal(recovered.summary.state, 'ready')
    assert.ok(recovered.manifest instanceof Buffer)
    issued.push(recovered.manifest)
    return { state: 'ready', manifestBytes: recovered.manifest, note: recovered.summary.note }
  }
  const id = '20000000-0000-0000-0000-000000000001'
  const options = {
    dataDir, generate: async () => '',
    discover: async () => [{ id, account, databasePath, label: account }],
    automaticKeys,
  }
  const service = new LetterService(options)
  await service.change('start')
  const prepared = await service.change('prepare', { id, consent: true })
  assert.equal(prepared.verified?.id, id)
  assert.equal(prepared.verified?.label, '合成账号')
  assert.equal(prepared.prepareFileRequired, undefined)
  assert.equal(prepared.prepareNotice, undefined)
  assert.equal(JSON.stringify(prepared).includes(secret.toString('hex')), false)
  assert.equal(scans, 1)
  assert.equal(issued[0].every(byte => byte === 0), false)
  await service.change('stop')
  assert.equal(issued[0].every(byte => byte === 0), true, 'the service-owned manifest buffer was cleared on stop')
  const entries = await readdir(dataDir, { recursive: true, withFileTypes: true })
  assert.equal(entries.some(entry => entry.name === 'keys'), false, 'no key cache directory may be created')
  for (const entry of entries.filter(entry => entry.isFile())) {
    const bytes = await readFile(join(entry.parentPath, entry.name))
    try {
      assert.equal(bytes.includes(Buffer.from(secret.toString('hex'))), false, entry.name + ' must not contain key material')
    } finally { bytes.fill(0) }
  }

  const restarted = new LetterService(options)
  await restarted.change('start')
  const again = await restarted.change('prepare', { id, consent: true })
  assert.equal(again.verified?.id, id)
  assert.equal(again.verified?.label, '合成账号')
  assert.equal(again.prepareFileRequired, undefined)
  assert.equal(again.prepareNotice, undefined)
  assert.equal(scans, 2, 'a new service session must recover keys from memory again')
  assert.equal(issued.length, 2)
  assert.equal(issued[1].every(byte => byte === 0), false)
  await restarted.change('stop')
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
