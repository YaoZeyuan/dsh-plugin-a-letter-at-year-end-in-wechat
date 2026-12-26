import { lstat, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { noteFiles } from './workflow-notes.js'
import { readNote } from './workflow-materials.js'

// Only reconstruct source coordinates. Never copy arbitrary text from the
// journal or put the contents of a note in a conversation's initial message.
function locations(ranges: unknown) {
  if (!Array.isArray(ranges)) return ''
  const labels: string[] = []
  for (const range of ranges) {
    if (!range || typeof range !== 'object') continue
    const { source, firstLine, lastLine, byteOffset, bytes } = range
    if (![source, firstLine, lastLine, byteOffset, bytes].every(Number.isSafeInteger) ||
        source < 1 || firstLine < 1 || lastLine < firstLine || byteOffset < 0 || bytes < 1) continue
    labels.push('文件 ' + source + ' 第 ' + firstLine + '–' + lastLine + ' 行，字节偏移 ' + byteOffset + '，长 ' + bytes)
  }
  return labels.length ? ' · ' + labels.join(' / ') : ''
}

// The cache can contain several models and different batch plans. Use only
// the latest run's confirmed reads, including cache hits and pre-split logs.
export async function readingIndex(quick: string, signal = new AbortController().signal) {
  const notes = join(quick, '阅读笔记')
  for (const path of [quick, notes]) {
    if (!(await lstat(path)).isDirectory() || await realpath(path) !== path) return
  }
  let latest = '', changed = -Infinity
  const names = await readdir(notes)
  const files = noteFiles(names)
  for (const name of names) {
    if (!/^运行-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.jsonl$/u.test(name)) continue
    const path = join(notes, name)
    const stat = await lstat(path)
    if (stat.isFile() && stat.nlink === 1 && stat.mtimeMs > changed) {
      latest = path
      changed = stat.mtimeMs
    }
  }
  if (!latest || (await lstat(latest)).size > 16 * 1024 * 1024) return
  const journal = await readNote(latest, signal)
  if (!journal) return
  const entries = new Map<string, string>()
  let total = 0
  for (const line of journal.split('\n')) {
    signal.throwIfAborted()
    let row
    try { row = JSON.parse(line) } catch { continue } // A crash may truncate the last event.
    if (row?.stage === 'plan' && Number.isSafeInteger(row.batches) && row.batches > 0) total = row.batches
    if (row?.stage !== '摘记' || typeof row.batch !== 'string' || !/^r[1-9]\d*(?:\.[12])*$/u.test(row.batch)) continue
    if (row.action === 'skip' && row.cause === 'refused') {
      entries.set(row.batch, '略过，不补读' + locations(row.ranges))
      continue
    }
    if (row.action === 'skip' && row.cause === 'timeout') {
      entries.set(row.batch, '请求超时，可按需补读' + locations(row.ranges))
      continue
    }
    if (!['saved', 'cached'].includes(row.outcome) || typeof row.key !== 'string' || !/^[a-f0-9]{64}$/u.test(row.key)) continue
    const file = files.get(row.key + '.md')
    if (!file) continue
    const info = await lstat(join(notes, file)).catch(() => undefined)
    if (info?.isFile() && info.nlink === 1 && info.size > 0) {
      entries.set(row.batch, '快速版/阅读笔记/' + file + locations(row.ranges))
    }
  }
  if (!entries.size) return
  return [
    '本次快速阅读的摘记' + (total ? ' · 原计划 ' + total + ' 批' : ''),
    'r1 表示第 1 批，r1.1 和 r1.2 是它的两部分。未列出的批次或片段没有可确认的摘记。',
    '文件编号按聊天记录/导出索引.txt 中实际导出且非空的 TXT 顺序从 1 开始。旧摘记可能没有位置标注。',
    ...[...entries.keys()].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).map(id => id + ' · ' + entries.get(id)),
    '',
  ].join('\n')
}
