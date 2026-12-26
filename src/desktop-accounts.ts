import { execFile } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { activeWechatAccounts } from '../reader/dist/accounts/windows-wechat-activity.js'
import type { LetterState, StoredSource } from './contracts.js'

export interface DesktopAccounts {
  status: NonNullable<LetterState['accountStatus']>
  ids: string[]
}

const run = promisify(execFile)
async function desktopRunning() {
  const root = process.env.SystemRoot
  if (!root || !isAbsolute(root)) return undefined
  try {
    const { stdout } = await run(join(root, 'System32', 'tasklist.exe'),
      ['/FI', 'IMAGENAME eq Weixin.exe', '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 3500 })
    return /"Weixin\.exe"/iu.test(stdout)
  } catch { return undefined }
}

// Windows Restart Manager needs file names only. Do not load database contents on the welcome page.
async function resources(source: StoredSource) {
  const account = { account: source.account, database_path: source.databasePath }
  const groups = await Promise.all(['session', 'contact', 'message'].map(async folder => {
    const files = await readdir(join(source.databasePath, folder), { withFileTypes: true }).catch(() => [])
    return files.filter(item => item.isFile() && /^[\w-]+\.db$/iu.test(item.name))
      .map(item => ({ account, relative: join(folder, item.name), page: Buffer.alloc(0) }))
  }))
  return groups.flat()
}

export async function detectDesktopAccounts(sources: StoredSource[]): Promise<DesktopAccounts> {
  const running = await desktopRunning()
  if (running === false) return { status: 'inactive', ids: [] }
  const files = (await Promise.all(sources.map(resources))).flat()
  if (!files.length) return { status: 'missing', ids: [] }
  const paths = activeWechatAccounts(files)
  const ids = sources.filter(item => paths.has(item.databasePath)).map(item => item.id)
  return { status: ids.length ? 'active' : 'unknown', ids }
}
