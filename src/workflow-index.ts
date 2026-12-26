import { type ChatRange, loadBatch } from './workflow-materials.js'

export interface IndexedMessage {
  source: number
  line: number
  endLine: number
  date: string
  time: string
  sender: string
  text: string
  quote: string
  file: string
  own: boolean
  segment: number
}

function paragraphs(lines: string[]) {
  while (lines.length && !lines.at(-1)?.trim()) lines.pop()
  return lines.join('\n')
}

// Only consume the ranges accepted by the reading pass. Never reopen a whole
// transcript to complete a partial message or to fetch context across a gap.
export async function indexMessages(included: ChatRange[][], recipient: string | undefined,
  signal: AbortSignal): Promise<IndexedMessage[]> {
  signal.throwIfAborted()
  const messages: IndexedMessage[] = []
  let current: IndexedMessage | undefined
  let source = 0, file = '', nextByte = 0, segment = 0
  let date = '', owner = '', header = false, appendix = false
  const body: string[] = [], quotes: string[] = [], tail: string[] = []

  function finish() {
    if (!current) return
    current.text = paragraphs(body)
    current.quote = paragraphs(quotes)
    if (current.text || current.quote) messages.push(current)
    current = undefined
    body.length = quotes.length = 0
  }

  function consume(raw: string, line: number) {
    if (appendix) return
    const value = raw.replace(/\r$/u, '')
    const day = /^--- (\d{4}-\d{2}-\d{2}) ---$/u.exec(value)
    if (day) {
      finish()
      header = false
      date = day[1]
      return
    }
    if (/^--- (?:中间有未导出的消息.*|以下为引用回查|附录) ---$/u.test(value)) {
      finish()
      header = false
      appendix = value === '--- 附录 ---'
      segment++
      return
    }
    if (header) {
      const name = /^\uFEFF?本人[：:](.+)$/u.exec(value)?.[1].trim()
      if (name) { owner = name; header = false }
      return
    }
    if (!date) return
    // A quoted line can itself contain a sender and timestamp.
    const quoted = value.startsWith('>')
    const speaker = !quoted && /^(.+) ((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d):$/u.exec(value)
    if (speaker) {
      finish()
      const sender = speaker[1]
      current = { source, file, segment, line, endLine: line, date, time: speaker[2],
        sender, own: sender === owner, text: '', quote: '' }
      return
    }
    if (!current) return
    const lines = quoted ? quotes : body
    const text = quoted ? value.replace(/^> ?/u, '') : value
    if (text.trim()) current.endLine = line
    else if (!lines.length) return
    lines.push(text)
  }

  for (const batch of included) {
    const parts = await loadBatch(batch, signal)
    for (const [i, part] of parts.entries()) {
      signal.throwIfAborted()
      const range = batch[i]
      const changed = source !== part.source || file !== part.file
      if (changed || part.byteOffset !== nextByte) {
        finish()
        tail.length = 0
        segment++
        if (changed) {
          source = part.source
          file = part.file
          owner = recipient?.trim() || '本人'
          appendix = false
        }
        header = part.byteOffset === 0
        date = part.previousDate ?? ''
      }
      nextByte = part.byteOffset + range.size

      // Splits can occur inside a UTF-8 line (even between CR and LF).
      // Join fragments once, only when the entire line is available.
      let start = 0, line = part.firstLine
      while (start < part.text.length) {
        const end = part.text.indexOf('\n', start)
        if (end < 0 && nextByte < range.file.size) {
          tail.push(part.text.slice(start))
          break
        }
        let value = part.text.slice(start, end < 0 ? undefined : end)
        if (tail.length) {
          tail.push(value)
          value = tail.join('')
          tail.length = 0
        }
        consume(value, line++)
        if (end < 0) break
        start = end + 1
      }
    }
  }
  finish()
  return messages
}

export function messageWindow(messages: IndexedMessage[], index: number, radius = 9): IndexedMessage[] {
  const anchor = messages[index]
  if (!anchor) return []
  const within = (m: IndexedMessage) => m.source === anchor.source && m.segment === anchor.segment
  let start = index, end = index
  while (start > 0 && index - start < radius && within(messages[start - 1])) start--
  while (end + 1 < messages.length && end - index < radius && within(messages[end + 1])) end++
  return messages.slice(start, end + 1)
}
