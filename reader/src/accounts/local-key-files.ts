import { createHmac, pbkdf2Sync, timingSafeEqual } from 'node:crypto'
import { closeSync, openSync, readdirSync, readSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative as relativePath, sep, win32 } from 'node:path'
import { ReaderError } from '../shared/input.js'

export type LocalAccount = { account: string; database_path: string }
export type DatabasePage = { account: LocalAccount; relative: string; page: Buffer }
export type ManifestKey = { enc_key: string; salt?: string }

const PAGE_SIZE = 4096
const SQLITE_HEADER = Buffer.from('SQLite format 3\0')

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
        } catch { /* Locked and truncated files are skipped until the next preparation. */ }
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

/** Build the manifest for one service session after rechecking every key against its database page. */
export function verifiedManifest(pages: DatabasePage[], found: Map<number, Buffer>) {
  if (!pages.length || found.size !== pages.length) throw new ReaderError(422, '部分数据库尚无可用密钥')
  const entries: Record<string, ManifestKey> = Object.create(null)
  for (const [index, key] of found) {
    const database = pages[index]
    if (!database || !verifyKey(key, database.page)) throw new ReaderError(422, '拒绝使用未经数据库页校验的密钥')
    const name = relativeDatabaseName(database.relative)
    const entry = { enc_key: key.toString('hex'), salt: database.page.subarray(0, 16).toString('hex') }
    const previous = entries[name]
    if (previous && (previous.enc_key !== entry.enc_key || previous.salt !== entry.salt)) {
      throw new ReaderError(422, '同一账号的多份数据库使用了不同密钥，请检查所选微信资料目录')
    }
    entries[name] = entry
  }
  return Buffer.from(JSON.stringify(entries), 'utf8')
}
