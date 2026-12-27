import { loadExistingPageKeys, readCachedEntries, requiredDatabasePages, saveCachedPageKeys,
  collectDatabasePages, type DatabasePage, type LocalAccount } from './local-key-files.js'
import { scanWechatProcesses } from './wechat-key-scan.js'
import { activeWechatAccounts } from './windows-wechat-activity.js'
import type { WechatMemory } from './windows-wechat-memory.js'
import { ReaderError } from '../shared/input.js'

export type LocalKeyRefreshInput = { account: LocalAccount; dataDir: string }
export type LocalKeyState = 'ready' | 'none' | 'incomplete'
export type LocalKeyRefreshResult = {
  state: LocalKeyState
  checked_databases: number
  verified_databases: number
  recovered_databases: number
  scanned: boolean
  note: string
  processes?: number
  readable_processes?: number
  cipher_objects?: number
}

export type LocalKeyRefreshOptions = {
  deadlineMs?: number
  memory?: WechatMemory
  activeAccounts?: (pages: DatabasePage[]) => Set<string>
}

/**
 * Validate cached keys against each encrypted database page, recover missing ones from Weixin.exe
 * read-only memory, and persist only candidates that passed that page verification.
 */
export function refreshLocalKeys(input: LocalKeyRefreshInput, options: LocalKeyRefreshOptions = {}): LocalKeyRefreshResult {
  const account = input.account
  const pages = requiredDatabasePages(collectDatabasePages([account]))
  if (!pages.length) {
    return {
      state: 'none', checked_databases: 0, verified_databases: 0, recovered_databases: 0,
      scanned: false, note: '未找到需要密钥的加密数据库。',
    }
  }
  const found = loadExistingPageKeys(pages, readCachedEntries(input.dataDir, account.account, account.database_path))
  const previous = found.size
  const missing = found.size < pages.length
  let active = new Set<string>()
  let note = ''
  if (missing) {
    try {
      active = options.activeAccounts ? options.activeAccounts(pages) : activeWechatAccounts(pages)
    } catch (error) {
      if (!(error instanceof ReaderError)) throw error
      note = error.message
    }
  }
  const scanned = missing && (active.size > 0 || found.size === 0)
  let stats: Pick<LocalKeyRefreshResult, 'processes' | 'readable_processes' | 'cipher_objects'> = {}
  if (scanned) {
    try {
      const deadline = performance.now() + (options.deadlineMs ?? 90_000)
      const result = options.memory
        ? scanWechatProcesses(pages, found, deadline, options.memory)
        : scanWechatProcesses(pages, found, deadline)
      note = result.note
      stats = { processes: result.processes, readable_processes: result.readable_processes, cipher_objects: result.cipher_objects }
      if (found.size === previous && !note) {
        note = '未取得可用密钥，请确认目标账号已登录；也可能是当前微信版本超出支持范围(4.0.0~4.2.1.11)'
      }
    } catch (error) {
      if (!(error instanceof ReaderError)) throw error
      note = error.message
    }
  }
  if (found.size > previous) saveCachedPageKeys(pages, found, input.dataDir, account.account, account.database_path)
  const incomplete = pages.flatMap((page, index) => !found.has(index) ? [page.relative] : [])
  if (incomplete.length) {
    const names = [...new Set(incomplete)].slice(0, 5).join('、')
    note = [`已验证 ${found.size}/${pages.length} 个数据库，${names}${incomplete.length > 5 ? '等数据库' : ''}尚无可用密钥。`, note].filter(Boolean).join(' ')
  } else if (!note) {
    note = scanned ? `已取得并验证 ${found.size} 个数据库的密钥。` : `已验证 ${found.size} 个数据库，复用本地密钥缓存。`
  }
  return {
    state: incomplete.length ? 'incomplete' : 'ready',
    checked_databases: pages.length,
    verified_databases: found.size,
    recovered_databases: found.size - previous,
    scanned,
    note,
    ...stats,
  }
}
