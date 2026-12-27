import { setImmediate as yieldToHost } from 'node:timers/promises'
import { type IndexedMessage, messageWindow } from './workflow-index.js'
import { escapedLength } from './workflow-materials.js'

export interface Topic {
  name: string
  observation: string
  reason: string
  questions: string[]
  originalKeywords: string[]
  extendedKeywords: string[]
}

function isObjectWithKeys(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isText)
}

function normalizeKeyword(text: string) {
  return text.trim().normalize('NFKC').toLowerCase()
}

const topicFields = ['name', 'observation', 'reason', 'questions', 'originalKeywords', 'extendedKeywords']

export function decodeTopics(text: string): { topics: Topic[]; valid: boolean } {
  const topics: Topic[] = []
  const names = new Set<string>()
  const fenced = /^\x60\x60\x60(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n\x60\x60\x60$/iu.exec(text.trim())
  let parsed: unknown
  try {
    parsed = JSON.parse(fenced?.[1] ?? text)
  } catch {
    return { topics, valid: false }
  }
  if (!parsed || typeof parsed !== 'object' || !('topics' in parsed) ||
    !Array.isArray(parsed.topics)) return { topics, valid: false }

  let valid = isObjectWithKeys(parsed, ['topics']) && parsed.topics.length <= 10
  for (const item of parsed.topics as unknown[]) {
    if (!isObjectWithKeys(item, topicFields)) {
      valid = false
      continue
    }
    const { name, observation, reason, questions, originalKeywords, extendedKeywords } = item
    if (!isText(name) || !isText(observation) || !isText(reason) ||
      !isTextList(questions) || !questions.length ||
      !isTextList(originalKeywords) || !originalKeywords.length || !isTextList(extendedKeywords)) {
      valid = false
      continue
    }
    const keywords = [...originalKeywords, ...extendedKeywords].map(normalizeKeyword)
    const normalizedName = normalizeKeyword(name)
    if (keywords.length < 5 || keywords.length > 15 || new Set(keywords).size !== keywords.length ||
      keywords.some(word => /[\r\n]/u.test(word)) || names.has(normalizedName) || topics.length === 10) {
      valid = false
      continue
    }
    names.add(normalizedName)
    topics.push({ name: name.trim(), observation: observation.trim(), reason: reason.trim(),
      questions: questions.map(question => question.trim()), originalKeywords: originalKeywords.map(word => word.trim()),
      extendedKeywords: extendedKeywords.map(word => word.trim()) })
  }
  return { topics, valid }
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
interface SearchRequest {
  program: string
  bindings: {
    global: string
    functions: Record<string, (args: unknown, signal?: AbortSignal) => Promise<Json>>
  }[]
  cwd: string
  timeoutMs: number
  signal: AbortSignal
}

export interface PtcRuntime {
  readonly programFormat?: 'function-body' | 'repl' | 'script' | 'scoped-repl'
  resolve(request: SearchRequest): Omit<SearchRequest, 'timeoutMs'> & { timeoutMs: number | null }
  run(spec: ReturnType<PtcRuntime['resolve']>): Promise<{ value?: unknown; error?: unknown }>
}

type SearchMessage = [text: string, quote: string, month: string, source: number, own: boolean]
type Criteria = { keywords: string[]; originals: number; limit: number }
type Match = { index: number; score: number }
const chunkSize = 2048

// This function is also executed inside the optional PTC runtime. Keep all
// dependencies in the parameters and the body so the same search works locally.
async function selectAnchors(load: (start: number) => Promise<SearchMessage[]>, criteria: Criteria) {
  const months = new Map<string, Map<number, Match[]>>()
  const rare = criteria.keywords.map(() => ({ count: 0, best: undefined as Match | undefined }))
  const compare = (left: Match, right: Match) => right.score - left.score || left.index - right.index
  let start = 0
  while (true) {
    const chunk = await load(start)
    if (!chunk.length) break
    for (const [offset, [body, quoted, month, source, own]] of chunk.entries()) {
      const text = body.normalize('NFKC').toLowerCase()
      const quote = quoted.normalize('NFKC').toLowerCase()
      const matched = []
      let score = own ? 1 : 0
      for (const [index, keyword] of criteria.keywords.entries()) {
        const inBody = text.includes(keyword)
        if (!inBody && !quote.includes(keyword)) continue
        score += index < criteria.originals ? (inBody ? 4 : 2) : (inBody ? 2 : 1)
        matched.push(index)
      }
      if (!matched.length) continue
      const match = { index: start + offset, score }
      for (const index of matched) {
        const term = rare[index]
        term.count++
        if (!term.best || compare(match, term.best) < 0) term.best = match
      }
      let sources = months.get(month)
      if (!sources) months.set(month, sources = new Map())
      let matches = sources.get(source)
      if (!matches) sources.set(source, matches = [])
      matches.push(match)
    }
    start += chunk.length
  }

  // Each month contributes one result per pass, rotating its sessions. The
  // strongest hit decides the starting point within each month.
  const queues = [...months.values()].map(month => {
    const sources = [...month.values()].map(matches => matches.sort(compare))
    sources.sort((left, right) => compare(left[0], right[0]))
    return { sources, depth: 0, source: 0 }
  }).sort((left, right) => compare(left.sources[0][0], right.sources[0][0]))

  const anchors = new Set<number>()
  while (queues.length && anchors.size < criteria.limit) {
    const done = []
    for (const [index, queue] of queues.entries()) {
      const matches = queue.sources[queue.source]
      const entry = matches[queue.depth]
      anchors.add(entry.index)
      if (queue.depth + 1 === matches.length) queue.sources.splice(queue.source, 1)
      else queue.source++
      if (!queue.sources.length) done.push(index)
      else if (queue.source >= queue.sources.length) {
        queue.source = 0
        queue.depth++
      }
      if (anchors.size === criteria.limit) break
    }
    if (done.length === queues.length) break
    for (const index of done.reverse()) queues.splice(index, 1)
    for (const term of rare.sort((left, right) => left.count - right.count)) {
      if (anchors.size === criteria.limit) break
      if (term.best) anchors.add(term.best.index)
    }
    rare.length = 0
  }
  return [...anchors]
}

export function messageCost(text: string) {
  // Each string in the JSON array uses four escaped quote characters and up to
  // one comma in the outer request. The caller reserves the field's other cost.
  return escapedLength(text) + 5
}

function formatMessage(message: IndexedMessage) {
  return [message.date + ' ' + message.time + ' ' + message.sender + (message.own ? '（本人）' : ''),
    message.text, message.quote ? '> ' + message.quote.replace(/\n/gu, '\n> ') : ''].filter(Boolean).join('\n')
}

export function passagesFor(messages: IndexedMessage[], anchors: number[], characterBudget: number,
  signal: AbortSignal, maxBody = Infinity) {
  const seen = new Set<IndexedMessage>()
  const passages: { index: number; text: string }[] = []
  const windowBudget = Math.max(1200, Math.floor(characterBudget / 8))
  let room = characterBudget - 2 // brackets
  for (const index of anchors) {
    signal.throwIfAborted()
    const anchor = messages[index]
    if (!anchor || seen.has(anchor)) continue
    const header = anchor.file + '\n'
    const anchorText = formatMessage(anchor)
    let cost = messageCost(header + anchorText)
    if (cost > room) continue
    const window = messageWindow(messages, index, 3)
    const anchorPosition = window.indexOf(anchor)
    const selected = new Map([[anchorPosition, anchorText]])
    // Prefer the nearest replies, but do not bridge night or transcript gaps.
    for (const offset of [-1, 1, -2, 2, -3, 3]) {
      const position = anchorPosition + offset
      const next = window[position]
      if (!next || next.date !== anchor.date || seen.has(next) ||
        !selected.has(position - Math.sign(offset))) continue
      if (next.text.length + next.quote.length > maxBody) continue
      const formatted = formatMessage(next)
      const nextCost = escapedLength('\n\n' + formatted)
      if (cost + nextCost > Math.min(room, windowBudget)) continue
      selected.set(position, formatted)
      cost += nextCost
    }
    const selectedMessages = [...selected].sort(([left], [right]) => left - right)
    for (const [position] of selectedMessages) seen.add(window[position])
    passages.push({ index: index - anchorPosition + selectedMessages[0][0],
      text: header + selectedMessages.map(([, value]) => value).join('\n\n') })
    room -= cost
    if (room <= 0) break
  }
  return passages.sort((left, right) => left.index - right.index).map(passage => passage.text)
}

async function tryPtc(runtime: PtcRuntime, criteria: Criteria, load: (start: number) => Promise<SearchMessage[]>,
  directory: string, signal: AbortSignal, messageCount: number): Promise<number[] | undefined> {
  const timeoutMs = 15_000
  const scope = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
  const inlineSearch = '(' + selectAnchors.toString() + ')'
  const result = 'await ' + inlineSearch + '(archive.load, await archive.criteria(null))'
  const program = runtime.programFormat && runtime.programFormat !== 'function-body' ? result : 'return ' + result
  let stop: (() => void) | undefined
  try {
    scope.throwIfAborted()
    const spec = runtime.resolve({ program, cwd: directory, timeoutMs, signal: scope,
      bindings: [{ global: 'archive', functions: {
        criteria: async () => criteria,
        load: async (start, bindingSignal) => {
          bindingSignal?.throwIfAborted()
          if (typeof start !== 'number' || !Number.isSafeInteger(start) || start < 0 || start > messageCount) {
            throw new Error('无效的专题检索偏移量')
          }
          const chunk = await load(start)
          bindingSignal?.throwIfAborted()
          scope.throwIfAborted()
          return chunk
        },
      } }] })
    const interrupted = new Promise<undefined>(resolve => {
      stop = () => resolve(undefined)
      scope.addEventListener('abort', stop, { once: true })
    })
    scope.throwIfAborted()
    const output = await Promise.race([runtime.run(spec), interrupted])
    signal.throwIfAborted()
    if (output?.error || !Array.isArray(output?.value) || output.value.length > criteria.limit) return undefined
    return output.value.every(index => Number.isSafeInteger(index) && index >= 0 && index < messageCount)
      ? output.value as number[] : undefined
  } catch {
    signal.throwIfAborted()
    return undefined
  } finally {
    if (stop) scope.removeEventListener('abort', stop)
  }
}

export async function collectTopic(messages: IndexedMessage[], topic: Topic, characterBudget: number,
  directory: string, signal: AbortSignal, ptcRuntime?: PtcRuntime): Promise<string[]> {
  signal.throwIfAborted()
  if (!messages.length || !Number.isFinite(characterBudget) || characterBudget <= 2) return []
  const criteria = { keywords: [...topic.originalKeywords, ...topic.extendedKeywords].map(normalizeKeyword),
    originals: topic.originalKeywords.length, limit: Math.min(2500, Math.max(64, Math.floor(characterBudget / 10))) }
  async function load(start: number): Promise<SearchMessage[]> {
    // Yield between chunks so a large archive does not block progress or cancellation.
    await yieldToHost()
    signal.throwIfAborted()
    return messages.slice(start, start + chunkSize).map(message =>
      [message.text, message.quote, message.date.slice(0, 7), message.source, message.own])
  }
  const anchors = ptcRuntime ? await tryPtc(ptcRuntime, criteria, load, directory, signal, messages.length) : undefined
  return passagesFor(messages, anchors ?? await selectAnchors(load, criteria), characterBudget, signal)
}
