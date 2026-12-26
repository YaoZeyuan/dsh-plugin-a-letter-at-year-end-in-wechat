import { createHash } from 'node:crypto'
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { StoredSource } from './contracts.js'

function sourceId(account: string, path: string) {
  const hex = createHash('sha256').update(account + '\0' + path.toLowerCase()).digest('hex')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-')
}

export async function discoverSources({ home = homedir() } = {}): Promise<StoredSource[]> {
  const roots = ['xwechat_files', 'WeChat Files'].map(name => join(home, 'Documents', name))
  const sources = await Promise.all(roots.map(async root => {
    const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
    const candidates = entries.filter(entry => entry.isDirectory() && /^[\w.-]{1,128}$/.test(entry.name))
    const items = await Promise.all(candidates.map(async entry => {
      const account = entry.name
      const databasePath = join(root, account, 'db_storage')
      const messages = await stat(join(databasePath, 'message')).catch(() => undefined)
      if (messages?.isDirectory()) return { id: sourceId(account, databasePath), account, databasePath, label: account }
    }))
    return items.filter(item => item !== undefined)
  }))
  return sources.flat()
}
