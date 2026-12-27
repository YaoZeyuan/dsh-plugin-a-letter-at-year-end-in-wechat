import { setImmediate as yieldToHost } from 'node:timers/promises'
import type { IndexedMessage } from './workflow-index.js'
import { escapedLength } from './workflow-materials.js'
import { messageCost as cost, passagesFor } from './workflow-research.js'

// Keep the ordinary remarks too. Sampling a month never depends on how many
// messages the author sent in another month, or on a predefined subject list.
function spread<T>(items: T[], cap: number) {
  const count = Math.min(items.length, cap)
  return Array.from({ length: count }, (_, i) => items[Math.floor((2 * i + 1) * items.length / (2 * count))])
}

export function personalSamples(messages: IndexedMessage[], budget: number) {
  const months = new Map<string, { brief: IndexedMessage[]; longer: IndexedMessage[] }>()
  const seen = new Set<string>()
  for (const m of messages) {
    if (!m.own) continue
    const text = m.text.trim()
    if (text.length < 5 || text.length >= 460 || /^(?:\[|https?:|www\.)/iu.test(text) ||
      text.split('\n').length > 8 || seen.has(text)) continue
    seen.add(text)
    const key = m.date.slice(0, 7)
    let bucket = months.get(key)
    if (!bucket) months.set(key, bucket = { brief: [], longer: [] })
    const band = text.length <= 22 ? bucket.brief : bucket.longer
    band.push(m)
  }
  const queues = [...months.values()].map(({ brief, longer }) => {
    const a = spread(brief, 10), b = spread(longer, 10)
    return Array.from({ length: Math.max(a.length, b.length) }, (_, i) => [b[i], a[i]]).flat().filter(Boolean)
  })
  const picked: string[] = []
  for (let rank = 0; rank < 20 && budget > 0; rank++) {
    for (const queue of queues) {
      const message = queue[rank]
      if (!message) continue
      // A preceding quote belongs to its original speaker, never to the sampler.
      const line = message.date + ' ' + message.time + ' ' + message.text
      const size = cost(line)
      if (size > budget) continue
      picked.push(line)
      budget -= size
    }
  }
  return picked.sort()
}

function normalized(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')
}

// Use literal words as search leads only. A note, an editor's interpretation,
// or a forwarded quote never supplies the speaker or text of a found message.
// The bits record which kinds of notes independently retained the phrase.
// Repeating the same phrase in a single source never increases its weight.
function searchTerms(primary: string[], topics: string[], selection: string) {
  const prefixes = new Map<string, Map<string, number>>()
  function add(text: string, weight: number) {
    for (const match of text.matchAll(/“([^”\n]{4,160})”|「([^」\n]{4,160})」|"([^"\n]{4,160})"/gu)) {
      const term = normalized(match[1] ?? match[2] ?? match[3])
      if (term.length < 4) continue
      const prefix = term.slice(0, 4)
      let group = prefixes.get(prefix)
      if (!group) prefixes.set(prefix, group = new Map())
      group.set(term, (group.get(term) ?? 0) | weight)
    }
  }
  for (const item of primary) add(item, 2)
  for (const item of topics) add(item, 1)
  add(selection, 4)
  return prefixes
}

// Search only the message index already authorised and accepted by the first
// pass. A personal conversation and a quiet month get their own turns even
// when the annual selection mostly discussed a single busy group.
export async function reread(messages: IndexedMessage[], primary: string[], topics: string[],
  selection: string, budget: number, signal: AbortSignal) {
  if (!messages.length || budget < 80) return []
  const terms = searchTerms(primary, topics, selection)
  if (!terms.size) return []
  const days = new Map<string, { index: number; score: number }>()
  // Keep whole messages. Do not fill a reply window with one long pasted document.
  const maxBody = 2200
  for (const [index, message] of messages.entries()) {
    if (index % 2048 === 0) {
      signal.throwIfAborted()
      await yieldToHost()
    }
    if (message.text.length + message.quote.length > maxBody) continue
    const body = normalized(message.text)
    let best = 0
    for (let i = 0; i <= body.length - 4; i++) {
      const candidates = terms.get(body.slice(i, i + 4))
      if (!candidates) continue
      for (const [term, weight] of candidates) {
        if (body.startsWith(term, i)) best = Math.max(best, weight * 32 + Math.min(24, term.length))
      }
    }
    if (!best) continue
    const score = best + (message.own ? 6 : 0)
    const key = message.source + '/' + message.date
    if (score > (days.get(key)?.score ?? 0)) days.set(key, { index, score })
  }

  const queues = new Map<string, number[]>()
  for (const { index } of [...days.values()].sort((a, b) => b.score - a.score || a.index - b.index)) {
    const message = messages[index]
    const key = message.source + '/' + message.date.slice(0, 7)
    const queue = queues.get(key)
    if (queue) queue.push(index)
    else queues.set(key, [index])
  }
  const anchors: number[] = []
  for (let i = 0; queues.size; i++) {
    for (const [key, queue] of queues) {
      anchors.push(queue[i])
      if (i + 1 === queue.length) queues.delete(key)
    }
  }
  return passagesFor(messages, anchors, budget, signal, maxBody)
}

// When full memos do not fit, keep the title and complete lines together
// with their source. Mark omissions so non-adjacent remarks stay separate.
function shorterNote(note: string, room: number, keepScenes: boolean): string {
  if (cost(note) <= room) return note
  const [heading, ...body] = note.split(/\r?\n/u)
  if (!heading.startsWith('## ') || !body.length) return ''
  // A private scene can span two paragraphs. Keep its setup and reply
  // together when several months of memos share one conversation review.
  const lines = keepScenes ? body.join('\n').split(/(?=^#{1,3} )/mu).flatMap(block =>
    block.startsWith('### ') ? [block.trimEnd()] : block.split('\n')) : body
  let left = room - cost(heading)
  const gap = escapedLength('\n…\n')
  const candidates = lines.map((text, i) => {
    const dated = /\d{1,2}(?:月|[./-]\d{1,2})/u.test(text)
    const quoted = /[“「"]/u.test(text)
    const scene = keepScenes && text.startsWith('### ') && text.includes('\n')
    return { text, i, priority: scene ? 4 : Number(dated) * 2 + Number(quoted) }
  }).filter(line => line.text.trim() && (line.priority === 4 || !/^#{1,6} /u.test(line.text)))
  const keep = new Set<number>()
  // A memo often ends with the reader's most personal observations. Within
  // each priority band, alternate ends rather than retaining just its prefix.
  const ranked = [4, 3, 2, 1, 0].flatMap(priority => {
    const band = candidates.filter(entry => entry.priority === priority)
    return band.map((_, i) => band[i % 2 ? band.length - 1 - Math.floor(i / 2) : i / 2])
  })
  for (const { text, i } of ranked) {
    const size = escapedLength(text) + gap
    if (size > left) continue
    left -= size
    keep.add(i)
  }
  if (!keep.size) return keepScenes ? shorterNote(note, room, false) : ''
  let last = -1, result = heading
  for (const [i, text] of lines.entries()) {
    if (!keep.has(i)) continue
    result += (i === last + 1 ? '\n' : '\n…\n') + text
    last = i
  }
  return result
}

export function fitReadingNotes(notes: string[], room: number, { keepScenes = false } = {}) {
  if (itemsCost(notes) <= room) return notes
  const result: string[] = []
  for (const [index, note] of notes.entries()) {
    const share = Math.floor(room / (notes.length - index))
    const item = shorterNote(note, share, keepScenes)
    if (!item) continue
    result.push(item)
    room -= cost(item)
  }
  return result
}

export function fittingItems(items: string[], room: number) {
  const kept: string[] = []
  for (const text of items) {
    const size = cost(text)
    if (size > room) continue
    kept.push(text)
    room -= size
  }
  return kept
}

export function itemsCost(items: string[]) {
  return items.reduce((sum, item) => sum + cost(item), 0)
}
