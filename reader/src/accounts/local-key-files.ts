import { createHash, createHmac, pbkdf2Sync, randomUUID, timingSafeEqual } from 'node:crypto'
import {
  closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync,
  readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { basename, isAbsolute, join, relative as relativePath, resolve, sep, win32 } from 'node:path'
import { ReaderError, record } from '../shared/input.js'

export type LocalAccount = { account: string; database_path: string }
export type DatabasePage = { account: LocalAccount; relative: string; page: Buffer }
export type ManifestKey = { enc_key: string; salt?: string }

const PAGE_SIZE = 4096
const MANIFEST_LIMIT = 4 * 1024 * 1024
const SQLITE_HEADER = Buffer.from('SQLite format 3\0')
const KEY_CACHE_DIRECTORY = 'keys'

function within(root: string, filename: string) {
  const child = relativePath(root, filename)
  return !isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep)
}

function directory(filename: string) {
  try { return statSync(filename).isDirectory() } catch { return false }
}

export function storagePath(filename: string) {
  const root = realpathSync(filename)
  const nested = join(root, 'db_storage')
  return directory(nested) ? realpathSync(nested) : root
}

export function relativeDatabaseName(value: string) {
  if (win32.isAbsolute(value) || value.includes(':') || value.includes('\0') || value.split(/[\\/]/).includes('..')) {
    throw new ReaderError(422, '清单中的数据库名称必须是相对路径')
  }
  const normalized = win32.normalize(value).replaceAll('\\', '/').toLowerCase().replace(/^db_storage\//, '')
  if (!normalized.endsWith('.db')) throw new ReaderError(422, '清单中的数据库名称必须是相对路径')
  return normalized
}

function manifestEntries(input: Buffer) {
  let payload: unknown
  try {
    if (!input.length || input.length > MANIFEST_LIMIT) throw new Error()
    payload = JSON.parse(input.toString('utf8').replace(/^\uFEFF/, ''))
  } catch {
    throw new ReaderError(422, '无法读取逐库密钥 JSON，请检查文件与格式')
  }
  if (!record(payload)) throw new ReaderError(422, '逐库密钥 JSON 顶层应为数据库相对路径到密钥的映射')
  const entries = new Map<string, ManifestKey>()
  for (const [filename, entry] of Object.entries(payload)) {
    if (filename.startsWith('_') || filename === 'db_dir' || filename === 'version') continue
    const name = relativeDatabaseName(filename)
    const key = typeof entry === 'string' ? entry : record(entry) ? entry.enc_key : undefined
    const salt = record(entry) ? entry.salt : undefined
    if (typeof key !== 'string' || !/^[a-f0-9]{64}$/i.test(key)) throw new ReaderError(422, '逐库密钥必须是 64 个十六进制字符')
    if (salt != null && (typeof salt !== 'string' || !/^[a-f0-9]{32}$/i.test(salt))) {
      throw new ReaderError(422, '逐库密钥清单中的 salt 必须是 32 个十六进制字符')
    }
    const value = { enc_key: key.toLowerCase(), ...(salt ? { salt: salt.toLowerCase() } : {}) }
    const previous = entries.get(name)
    if (previous && (previous.enc_key !== value.enc_key || previous.salt !== value.salt)) {
      throw new ReaderError(422, '逐库密钥清单包含同一数据库的冲突条目')
    }
    entries.set(name, value)
  }
  if (!entries.size) throw new ReaderError(422, '逐库密钥清单中没有数据库条目')
  return entries
}

function cachePaths(dataDir: string, account: string, databasePath: string) {
  if (typeof dataDir !== 'string' || !isAbsolute(dataDir) || dataDir.includes('\0')) {
    throw new ReaderError(422, '密钥缓存目录无效')
  }
  if (typeof account !== 'string' || !/^[\w.-]{1,128}$/.test(account)) throw new ReaderError(422, '账号 ID 无效')
  let normalized: string
  try { normalized = storagePath(databasePath) } catch { normalized = resolve(databasePath) }
  if (process.platform === 'win32') normalized = normalized.toLowerCase()
  const identity = createHash('sha256').update(account + '\0' + normalized).digest('hex')
  let root = resolve(dataDir)
  try { root = realpathSync(root) } catch { /* The data directory is created when keys are saved. */ }
  const keysRoot = join(root, KEY_CACHE_DIRECTORY)
  return { root, keysRoot, filename: join(keysRoot, identity + '.json') }
}

export function keyCacheFile(dataDir: string, account: string, databasePath: string) {
  return cachePaths(dataDir, account, databasePath).filename
}

function cacheDirectory(root: string) {
  const keysRoot = join(root, KEY_CACHE_DIRECTORY)
  if (existsSync(keysRoot)) {
    const info = lstatSync(keysRoot)
    if (info.isSymbolicLink() || !info.isDirectory() || realpathSync(keysRoot) !== keysRoot) {
      throw new ReaderError(422, '密钥缓存路径必须位于本机插件数据目录内')
    }
  } else {
    mkdirSync(keysRoot, { mode: 0o700 })
  }
  if (!within(root, keysRoot) || realpathSync(keysRoot) !== keysRoot) {
    throw new ReaderError(422, '密钥缓存路径必须位于本机插件数据目录内')
  }
  return keysRoot
}

/** Read the raw, validated-key manifest associated with one account directory. */
export function readCachedManifest(dataDir: string, account: string, databasePath: string): Buffer | undefined {
  const paths = cachePaths(dataDir, account, databasePath)
  let root: string
  try { root = realpathSync(paths.root) } catch { return undefined }
  let filename: string
  try { filename = join(cacheDirectory(root), basename(paths.filename)) } catch { return undefined }
  let info
  try { info = lstatSync(filename) } catch { return undefined }
  try {
    if (!info.isFile() || info.isSymbolicLink() || realpathSync(filename) !== filename || info.size < 1 || info.size > MANIFEST_LIMIT) {
      return undefined
    }
    const bytes = readFileSync(filename)
    manifestEntries(bytes)
    return bytes
  } catch {
    return undefined
  }
}

export function readCachedEntries(dataDir: string, account: string, databasePath: string): Map<string, ManifestKey> | undefined {
  const bytes = readCachedManifest(dataDir, account, databasePath)
  if (!bytes) return undefined
  try { return manifestEntries(bytes) } finally { bytes.fill(0) }
}

export function collectDatabasePages(accounts: LocalAccount[]) {
  const pages: DatabasePage[] = []
  for (const account of accounts) {
    let root: string
    try { root = storagePath(account.database_path) } catch { continue }
    const pending = [root]
    while (pending.length) {
      const folder = pending.pop()!
      let entries
      try { entries = readdirSync(folder, { withFileTypes: true }) } catch { continue }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue
        const filename = join(folder, entry.name)
        if (entry.isDirectory()) { pending.push(filename); continue }
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.db')) continue
        let descriptor: number | undefined
        try {
          if (!within(root, realpathSync(filename))) continue
          descriptor = openSync(filename, 'r')
          const page = Buffer.alloc(PAGE_SIZE)
          if (readSync(descriptor, page, 0, PAGE_SIZE, 0) !== PAGE_SIZE || page.subarray(0, 16).equals(SQLITE_HEADER)) continue
          pages.push({ account, relative: relativeDatabaseName(relativePath(root, filename)), page })
        } catch { /* Locked and truncated files are skipped until the next refresh. */ }
        finally { if (descriptor !== undefined) closeSync(descriptor) }
      }
    }
  }
  return pages.sort((left, right) => left.account.database_path.localeCompare(right.account.database_path) || left.relative.localeCompare(right.relative))
}

/** The annual letter reads these encrypted databases; unrelated WeChat stores do not gate preparation. */
export function requiredDatabasePages(pages: DatabasePage[]) {
  const accountsWithOrdinaryShards = new Set(pages
    .filter(page => /^message\/message_\d+\.db$/i.test(page.relative))
    .map(page => page.account.database_path))
  return pages.filter(page => {
    const name = page.relative.toLowerCase()
    if (name === 'contact/contact.db' || name === 'session/session.db') return true
    if (/^message\/message_\d+\.db$/.test(name)) return true
    return /^message\/biz_message_\d+\.db$/.test(name) && !accountsWithOrdinaryShards.has(page.account.database_path)
  })
}

export function verifyKey(key: Buffer, page: Buffer) {
  if (key.length !== 32 || page.length !== PAGE_SIZE) return false
  const macSalt = page.subarray(0, 16).map(byte => byte ^ 0x3a)
  const macKey = pbkdf2Sync(key, macSalt, 2, 32, 'sha512')
  const pageNumber = Buffer.alloc(4)
  pageNumber.writeUInt32LE(1)
  const signature = createHmac('sha512', macKey).update(page.subarray(16, PAGE_SIZE - 64)).update(pageNumber).digest()
  return timingSafeEqual(signature, page.subarray(PAGE_SIZE - 64))
}

export function loadExistingPageKeys(pages: DatabasePage[], entries: Map<string, ManifestKey> | undefined) {
  const found = new Map<number, Buffer>()
  if (!entries) return found
  for (const [index, database] of pages.entries()) {
    const entry = entries.get(database.relative)
    if (!entry || entry.salt && entry.salt !== database.page.subarray(0, 16).toString('hex')) continue
    const key = Buffer.from(entry.enc_key, 'hex')
    if (verifyKey(key, database.page)) found.set(index, key)
  }
  return found
}

export function saveCachedPageKeys(pages: DatabasePage[], found: Map<number, Buffer>, dataDir: string,
                                    account: string, databasePath: string) {
  const updates = new Map<string, ManifestKey>()
  for (const [index, key] of found) {
    const database = pages[index]
    if (!database || !verifyKey(key, database.page)) throw new ReaderError(422, '拒绝保存未经数据库页校验的密钥')
    const name = relativeDatabaseName(database.relative)
    const entry = { enc_key: key.toString('hex'), salt: database.page.subarray(0, 16).toString('hex') }
    const previous = updates.get(name)
    if (previous && (previous.enc_key !== entry.enc_key || previous.salt !== entry.salt)) {
      throw new ReaderError(422, '同一账号的多份数据库使用了不同密钥，请检查所选微信资料目录')
    }
    updates.set(name, entry)
  }
  if (!updates.size) return
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const paths = cachePaths(dataDir, account, databasePath)
  const root = realpathSync(paths.root)
  const keysRoot = cacheDirectory(root)
  const filename = join(keysRoot, basename(paths.filename))
  const entries = new Map(readCachedEntries(root, account, databasePath))
  for (const [name, entry] of updates) entries.set(name, entry)
  if (existsSync(filename)) {
    const existing = lstatSync(filename)
    if (existing.isSymbolicLink() || !existing.isFile() || realpathSync(filename) !== filename) {
      throw new ReaderError(422, '密钥缓存路径必须位于本机插件数据目录内')
    }
  }
  const temporary = join(keysRoot, `.${randomUUID()}.tmp`)
  let descriptor: number | undefined
  try {
    descriptor = openSync(temporary, 'wx', 0o600)
    writeFileSync(descriptor, JSON.stringify(Object.fromEntries(entries), null, 2), 'utf8')
    fsyncSync(descriptor)
    closeSync(descriptor)
    descriptor = undefined
    renameSync(temporary, filename)
  } finally {
    if (descriptor !== undefined) closeSync(descriptor)
    rmSync(temporary, { force: true })
  }
}

/** Remove only this account directory's verified key cache. Returns whether a file was deleted. */
export function deleteCachedKeys(dataDir: string, account: string, databasePath: string) {
  const paths = cachePaths(dataDir, account, databasePath)
  let root: string
  try { root = realpathSync(paths.root) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
  const keysRoot = join(root, KEY_CACHE_DIRECTORY)
  let folder
  try { folder = lstatSync(keysRoot) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
  if (folder.isSymbolicLink() || !folder.isDirectory() || realpathSync(keysRoot) !== keysRoot || !within(root, keysRoot)) {
    throw new ReaderError(422, '密钥缓存路径必须位于本机插件数据目录内')
  }
  const filename = join(keysRoot, basename(paths.filename))
  let info
  try { info = lstatSync(filename) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
  if (info.isSymbolicLink() || !info.isFile() || realpathSync(filename) !== filename || !within(keysRoot, filename)) {
    throw new ReaderError(422, '密钥缓存路径必须位于本机插件数据目录内')
  }
  rmSync(filename)
  return true
}
