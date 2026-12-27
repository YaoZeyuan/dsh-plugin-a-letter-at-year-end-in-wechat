import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path'
import { characters } from './workflow-model.js'

export interface ChatPart {
  source: number
  file: string
  byteOffset: number
  firstLine: number
  lastLine: number
  previousDate?: string
  text: string
}

export interface ChatFile {
  source: number
  path: string
  name: string
  size: number
  mtimeMs: number
  ino: number
}

export interface ChatRange {
  file: ChatFile
  offset: number
  size: number
  firstLine: number
  lastLine: number
  previousDate?: string
  firstDate?: string
  lastDate?: string
}

const indexName = '导出索引.txt'

function errorCode(error: unknown) {
  return error instanceof Error && 'code' in error ? error.code : undefined
}

async function regularFile(directory: string, name: string, source = 0): Promise<ChatFile> {
  if (name === '' || win32.basename(name) !== name || /[<>:"/\\|?*\u0000-\u001F]/u.test(name)) {
    throw new Error('导出索引包含无效的文件名，请重新导出')
  }
  const path = join(directory, name)
  const info = await lstat(path).catch(error => {
    if (errorCode(error) !== 'ENOENT') throw error
    throw new Error('聊天记录缺少导出文件，请重新导出')
  })
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || await realpath(path) !== path) {
    throw new Error('只读取本任务聊天记录目录内的普通 TXT 文件')
  }
  return { path, name, source, size: info.size, mtimeMs: info.mtimeMs, ino: info.ino }
}

async function openTranscript(file: ChatFile) {
  const handle = await open(file.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== file.size ||
        stat.mtimeMs !== file.mtimeMs || stat.ino !== file.ino || await realpath(file.path) !== file.path) {
      throw new Error('聊天 TXT 在读取中发生变化，请重试')
    }
    return handle
  } catch (error) {
    await handle.close()
    throw error
  }
}

export async function listedExports(taskDirectory: string, signal: AbortSignal) {
  if (!(await lstat(taskDirectory)).isDirectory()) throw new Error('聊天记录目录无效，请重新导出')
  const task = await realpath(taskDirectory)
  const directory = join(task, '聊天记录')
  const info = await lstat(directory)
  if (!info.isDirectory() || info.isSymbolicLink() || await realpath(directory) !== directory) {
    throw new Error('聊天记录目录无效，请重新导出')
  }
  const index = await regularFile(directory, indexName)
  if (index.size > 2_000_000) throw new Error('材料清单过大，请减少会话数量后重新收集。')
  const handle = await openTranscript(index)
  const content = await handle.readFile({ encoding: 'utf8', signal }).finally(() => handle.close())
  const names = new Set<string>()
  for (const line of content.split(/\r?\n/u)) {
    const item = /^(.+\.txt) · (?:统计)?范围内本人 \d+ 条 · 导出 [1-9]\d* 条$/u.exec(line)
    if (item && item[1] !== indexName) names.add(item[1])
  }
  const files: ChatFile[] = []
  for (const name of names) {
    signal.throwIfAborted()
    const file = await regularFile(directory, name, files.length + 1)
    if (file.size) files.push(file)
  }
  if (!files.length) throw new Error('本任务的导出索引中没有可读的聊天记录')
  return { task, files, content }
}

// Only copy the checked index and its listed transcripts, never a conversation
// workspace, notes, model prompts or a previous letter.
export async function copyArchivedMaterials(source: string, destination: string, signal: AbortSignal,
  onProgress: (checked: number, total: number) => void) {
  const { files, content } = await listedExports(source, signal)
  signal.throwIfAborted()
  if (!(await lstat(destination)).isDirectory()) throw new Error('写信任务目录无效')
  const directory = join(await realpath(destination), '聊天记录')
  await mkdir(directory, { mode: 0o700 })
  onProgress(0, files.length)
  for (const [index, file] of files.entries()) {
    signal.throwIfAborted()
    const handle = await openTranscript(file)
    try {
      await writeFile(join(directory, file.name), handle.createReadStream({ autoClose: false, signal }),
        { signal, mode: 0o600, flag: 'wx' })
    } finally {
      await handle.close()
    }
    onProgress(index + 1, files.length)
  }
  // The index marks a complete, reusable copy even after an interruption.
  await saveNote(join(directory, indexName), content, signal)
}

// A prompt contains a JSON payload inside a user message. The empty string costs
// six code points after both escapes. Costs for adjacent pieces are additive.
export const escapedLength = (value: string) => characters(JSON.stringify(JSON.stringify(value))) - 6
const entrySize = (value: unknown) => characters(JSON.stringify(JSON.stringify(value))) - 2

export function splitToFit(text: string, room: number) {
  if (room < 1) throw new Error('当前模型的输入空间放不下材料说明，请选择 DSH 对话。')
  const chunks: string[] = []
  let start = 0, offset = 0, used = 0
  for (const char of text) {
    const cost = char === '"' || char === '\\' || char < ' ' ? escapedLength(char) : 1
    if (cost > room) throw new Error('当前模型的输入空间过小，请选择 DSH 对话。')
    if (used + cost > room) {
      chunks.push(text.slice(start, offset))
      start = offset
      used = 0
    }
    used += cost
    offset += char.length
  }
  if (offset > start) chunks.push(text.slice(start))
  return chunks
}

async function* lines(file: ChatFile, signal: AbortSignal) {
  const handle = await openTranscript(file)
  try {
    const stream = handle.createReadStream({ signal, encoding: 'utf8', autoClose: false })
    let tail = ''
    for await (const chunk of stream) {
      const data = tail + chunk
      let offset = 0, end: number
      while ((end = data.indexOf('\n', offset)) >= 0) {
        yield { text: data.slice(offset, end + 1), ends: true }
        offset = end + 1
      }
      tail = data.slice(offset)
      // Bound even a transcript consisting of one very long message.
      if (tail.length >= 65536) {
        yield { text: tail, ends: false }
        tail = ''
      }
    }
    if (tail) yield { text: tail, ends: true }
  } finally {
    await handle.close()
  }
}

function describe({ file, offset, firstLine, lastLine, previousDate }: ChatRange, text: string): ChatPart {
  return { source: file.source, file: file.name, byteOffset: offset, firstLine, lastLine, previousDate, text }
}

// Keep offsets, not transcript bodies, in the plan. Date headings stay in the
// text so a range can span months. A split in a very long message retains the
// original line number and a distinct UTF-8 byte offset.
export function lineTag(text: string, source: number, line: number) {
  return /^[^>\r\n]+ \d\d:\d\d:\d\d:\r?(?:\n)?$/u.test(text) ? '〔' + source + ':' + line + '〕' : ''
}

export function markSpeakers(part: ChatPart) {
  const text = part.text.split('\n').map((value, i) => lineTag(value, part.source, part.firstLine + i) + value).join('\n')
  return { ...part, text }
}

export async function planBatches(files: ChatFile[], room: number, signal: AbortSignal, withLabels = false) {
  const batches: ChatRange[][] = []
  let ranges: ChatRange[] = []
  let used = 0
  let nonempty = false
  for (const file of files) {
    let offset = 0, line = 1, atStart = true
    let date: string | undefined
    let range: ChatRange | undefined
    let bodySize = 0, headerSize = 0
    function flush() {
      if (!range) return
      const size = headerSize + bodySize
      if (ranges.length && used + 1 + size > room) {
        batches.push(ranges)
        ranges = []
        used = 0
      }
      used += (ranges.length ? 1 : 0) + size
      ranges.push(range)
      range = undefined
      bodySize = 0
    }
    function beginRange(): ChatRange {
      const item = { file, offset, firstLine: line, lastLine: line, previousDate: date, firstDate: date, lastDate: date, size: 0 }
      headerSize = entrySize(describe(item, ''))
      if (headerSize >= room) throw new Error('当前模型的输入空间放不下会话信息，请选择 DSH 对话。')
      return item
    }
    for await (const { text, ends } of lines(file, signal)) {
      signal.throwIfAborted()
      const heading = atStart && ends && text.length <= 20
        ? /^--- (\d{4}-\d{2}-\d{2}) ---\r?\n?$/u.exec(text)?.[1] : undefined
      if (heading) date = heading
      else nonempty ||= text.trim().length > 0
      const label = withLabels && atStart && ends ? lineTag(text, file.source, line) : ''
      const cost = escapedLength(text) + label.length
      if (range) {
        const extra = String(line).length - String(range.lastLine).length
        if (headerSize + extra + bodySize + cost > room) flush()
        else headerSize += extra
      }
      range ??= beginRange()
      if (headerSize + cost > room) {
        // Reserve enough digits for the largest offset in this file.
        const space = room - headerSize - String(file.size).length + String(offset).length
        for (const piece of splitToFit(text, space)) {
          range ??= beginRange()
          range.size = Buffer.byteLength(piece)
          offset += range.size
          bodySize = escapedLength(piece)
          flush()
        }
      } else {
        const size = Buffer.byteLength(text)
        range.size += size
        range.lastLine = line
        range.firstDate ??= date
        range.lastDate = date
        bodySize += cost
        offset += size
      }
      if (ends) line++
      atStart = ends
    }
    flush()
    if (offset !== file.size) throw new Error('聊天 TXT 在读取中发生变化，请重试')
  }
  if (ranges.length) batches.push(ranges)
  return nonempty ? batches : []
}

export async function loadBatch(ranges: readonly ChatRange[], signal: AbortSignal): Promise<ChatPart[]> {
  const parts: ChatPart[] = []
  for (const { file, offset, size, firstLine, lastLine, previousDate } of ranges) {
    signal.throwIfAborted()
    const handle = await openTranscript(file)
    try {
      const bytes = Buffer.alloc(size)
      let read = 0
      while (read < size) {
        signal.throwIfAborted()
        const result = await handle.read(bytes, read, size - read, offset + read)
        if (!result.bytesRead) throw new Error('聊天 TXT 在读取中发生变化，请重试')
        read += result.bytesRead
      }
      parts.push({ source: file.source, file: file.name, byteOffset: offset, firstLine, lastLine, previousDate, text: bytes.toString('utf8') })
    } finally {
      await handle.close()
    }
  }
  return parts
}

// Divide by Unicode code points across all sources, not by the number of files.
// Prefer a nearby line break, but keep shrinking even for a single very long line.
export function splitReading(parts: readonly ChatPart[], length: number): [ChatPart[], ChatPart[]] {
  if (length < 2) throw new Error('这段材料已经无法拆分。')
  let remaining = Math.floor(length / 2)
  for (const [index, part] of parts.entries()) {
    const count = characters(part.text)
    if (remaining === count) return [parts.slice(0, index + 1), parts.slice(index + 1)]
    if (remaining > count) {
      remaining -= count
      continue
    }
    const chars = Array.from(part.text)
    const radius = Math.min(120, Math.floor(length / 10))
    let cut = remaining
    for (let d = 0; d <= radius; d++) {
      if (chars[remaining - d - 1] === '\n') { cut = remaining - d; break }
      if (chars[remaining + d - 1] === '\n') { cut = remaining + d; break }
    }
    if (cut === count) return [parts.slice(0, index + 1), parts.slice(index + 1)]
    const left = chars.slice(0, cut).join('')
    const firstLine = part.firstLine + left.split('\n').length - 1
    const before = { ...part, text: left, lastLine: firstLine - Number(left.endsWith('\n')) }
    const after = { ...part, text: part.text.slice(left.length), firstLine,
      byteOffset: part.byteOffset + Buffer.byteLength(left) }
    for (const match of left.matchAll(/^--- (\d{4}-\d{2}-\d{2}) ---\r?$/gmu)) after.previousDate = match[1]
    return [[...parts.slice(0, index), before], [after, ...parts.slice(index + 1)]]
  }
  throw new Error('材料长度与拆分范围不一致。')
}

export async function prepareNotesDirectory(task: string, directory: string, notesDirectory: string) {
  const subpath = relative(resolve(directory), resolve(notesDirectory))
  if (!subpath || subpath === '..' || subpath.startsWith('..' + sep) || isAbsolute(subpath)) {
    throw new Error('快速模式笔记目录无效')
  }
  let path = task
  for (const part of subpath.split(sep)) {
    path = join(path, part)
    await mkdir(path, { mode: 0o700 }).catch(error => { if (errorCode(error) !== 'EEXIST') throw error })
    const stat = await lstat(path)
    if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(path) !== path) {
      throw new Error('快速模式笔记目录无效')
    }
  }
  return path
}

export async function readNote(file: string, signal: AbortSignal) {
  try {
    const stat = await lstat(file)
    if (!stat.isFile() || stat.nlink !== 1 || await realpath(file) !== file) return undefined
    return (await readFile(file, { encoding: 'utf8', signal })).trim() || undefined
  } catch (error) {
    signal.throwIfAborted()
    if (errorCode(error) !== 'ENOENT') throw error
    return undefined
  }
}

export async function saveNote(file: string, text: string, signal: AbortSignal) {
  const temporary = join(dirname(file), '.' + randomUUID() + '.tmp')
  try {
    await writeFile(temporary, text, { encoding: 'utf8', flag: 'wx', mode: 0o600, signal })
    signal.throwIfAborted()
    await rename(temporary, file)
  } finally {
    await unlink(temporary).catch(() => {})
  }
}

// A split can start in the middle of a day or end just after the next
// heading. Count only days with content in this particular piece.
export function readingPeriod(part: Pick<ChatPart, 'text' | 'previousDate'>) {
  let firstDate: string | undefined, lastDate: string | undefined
  let current = part.previousDate, offset = 0
  function includeUntil(end: number) {
    if (!current || !part.text.slice(offset, end).trim()) return
    if (!firstDate || current < firstDate) firstDate = current
    if (!lastDate || current > lastDate) lastDate = current
  }
  for (const match of part.text.matchAll(/^--- (\d{4}-\d{2}-\d{2}) ---\r?$/gmu)) {
    includeUntil(match.index)
    current = match[1]
    offset = match.index + match[0].length
  }
  includeUntil(part.text.length)
  return { firstDate, lastDate }
}

export async function conversationDetails(file: ChatFile, signal: AbortSignal) {
  const filename = file.name.replace(/\.txt$/iu, '')
  const labeled = /^(?:(?:\d+|C[a-f0-9]+)-)?(对话|单聊|群聊)-(.+)$/u.exec(filename)
  let title = labeled?.[2] ?? filename
  let group = labeled ? labeled[1] === '群聊' : title.endsWith('群')
  let ownName = ''
  let scope = ''
  let line = 0
  for await (const { text, ends } of lines(file, signal)) {
    signal.throwIfAborted()
    if (!ends || ++line > 3) break
    const content = text.trim()
    if (line === 1) {
      const header = /^会话 · (群聊|对话|单聊) · (.+)$/u.exec(content)
      if (!header) break
      group = header[1] === '群聊'
      title = header[2]
    } else if (line === 2) {
      ownName = /^本人[：:](.+)$/u.exec(content)?.[1].trim() ?? ''
    } else {
      scope = /^筛选范围（北京时间）[：:](.+)$/u.exec(content)?.[1].trim() ?? ''
    }
  }
  return { title, step: group ? 2 as const : 1 as const, ownName, scope }
}
