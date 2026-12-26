import { collectDatabasePages, requiredDatabasePages, verifiedManifest, type LocalAccount } from './local-key-files.js'
import { scanWechatProcesses } from './wechat-key-scan.js'
import type { WechatMemory } from './windows-wechat-memory.js'
import { ReaderError } from '../shared/input.js'

/** No data directory is accepted here: recovered keys only exist in process memory. */
export type LocalKeyRecoveryInput = { account: LocalAccount }
export type LocalKeyRecoveryState = 'ready' | 'none' | 'incomplete'
export type LocalKeyRecoverySummary = {
  state: LocalKeyRecoveryState
  checked_databases: number
  verified_databases: number
  recovered_databases: number
  scanned: boolean
  note: string
  processes?: number
  readable_processes?: number
  cipher_objects?: number
}

export type LocalKeyRecoveryResult = { summary: LocalKeyRecoverySummary; manifest?: Buffer }
export type LocalKeyRecoveryOptions = {
  deadlineMs?: number
  memory?: WechatMemory
}

/**
 * Recover database keys from Weixin.exe read-only memory. A candidate is usable only after its
 * encrypted database page passes the HMAC check. Nothing is read from or written to a key cache.
 */
export function recoverLocalKeys(input: LocalKeyRecoveryInput, options: LocalKeyRecoveryOptions = {}): LocalKeyRecoveryResult {
  const account = input.account
  const pages = requiredDatabasePages(collectDatabasePages([account]))
  if (!pages.length) {
    return { summary: {
      state: 'none', checked_databases: 0, verified_databases: 0, recovered_databases: 0,
      scanned: false, note: '未找到需要密钥的加密数据库。',
    } }
  }
  const found = new Map<number, Buffer>()
  let note = ''
  let stats: Pick<LocalKeyRecoverySummary, 'processes' | 'readable_processes' | 'cipher_objects'> = {}
  try {
    const deadline = performance.now() + (options.deadlineMs ?? 90_000)
    const result = options.memory
      ? scanWechatProcesses(pages, found, deadline, options.memory)
      : scanWechatProcesses(pages, found, deadline)
    note = result.note
    stats = { processes: result.processes, readable_processes: result.readable_processes, cipher_objects: result.cipher_objects }
    if (!found.size && !note) {
      note = '未取得可用的密钥，请确认目标账号已登录；当前微信版本也可能超出扫描器支持范围'
    }
  } catch (error) {
    if (!(error instanceof ReaderError)) throw error
    note = error.message
  }
  const incomplete = pages.flatMap((page, index) => !found.has(index) ? [page.relative] : [])
  const complete = !incomplete.length
  let manifest: Buffer | undefined
  if (complete) {
    manifest = verifiedManifest(pages, found)
    if (!note) note = `已取得并验证 ${found.size} 个数据库的密钥。`
  } else {
    const names = [...new Set(incomplete)].slice(0, 5).join('、')
    note = [`已验证 ${found.size}/${pages.length} 个数据库，${names}${incomplete.length > 5 ? '等数据库' : ''}尚无可用密钥。`, note].filter(Boolean).join(' ')
  }
  return {
    summary: {
      state: complete ? 'ready' : 'incomplete',
      checked_databases: pages.length,
      verified_databases: found.size,
      recovered_databases: found.size,
      scanned: true,
      note,
      ...stats,
    },
    ...(manifest ? { manifest } : {}),
  }
}
