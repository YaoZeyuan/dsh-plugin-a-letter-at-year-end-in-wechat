import { createHash, randomUUID } from 'node:crypto'
import { open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { LetterInput, LetterProgress, ReadingGaps } from './contracts.js'
import { letterOpening } from './letter-prompt.js'
import { fitReadingNotes, fittingItems, itemsCost, personalSamples, reread } from './workflow-writing.js'
import { hasLetterBody } from './letter-quotes.js'
import { type IndexedMessage, indexMessages } from './workflow-index.js'
import {
  type ChatPart, type ChatRange, conversationDetails, listedExports, loadBatch, planBatches,
  prepareNotesDirectory, readingPeriod, readNote, saveNote, splitReading,
} from './workflow-materials.js'
import {
  type DshModelContext, type Prompt, type Stage, characters, concurrency, inputSize,
  QuickUnavailableError, RequestProblem, resolveRoute, WorkflowClient,
} from './workflow-model.js'
import { type NoteSource, noteFiles, noteName } from './workflow-notes.js'
import { approvedPrompts } from './workflow-prompts.js'
import { collectTopic, decodeTopics, type Topic } from './workflow-research.js'

export { type DshModelContext, quickCapability, QuickUnavailableError } from './workflow-model.js'
export { copyArchivedMaterials } from './workflow-materials.js'

type Step = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10
type ReadingStep = 1 | 2
type Fields = Record<string, string>
type Decoder<T> = (text: string) => { valid: boolean; value: T }
interface Memo { 会话: string; 时间范围: string; 备忘录: string }
interface Candidate { candidateId: string; 笔记: string }
interface Pick { candidateIds: string[]; reason: string }

type ApprovedPrompts = typeof approvedPrompts

function asRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function decodePicks(text: string, candidates: Candidate[], maximum: number) {
  let value: unknown
  try { value = JSON.parse(text.trim().replace(/^\x60{3}(?:json)?\s*\n([\s\S]+?)\n\x60{3}$/iu, '$1')) }
  catch { return { valid: false, value: null } }
  if (!asRecord(value) || Object.keys(value).length !== 1 || !Array.isArray(value.selections)) {
    return { valid: false, value: null }
  }
  const remaining = new Set(candidates.map(item => item.candidateId))
  const picks: Pick[] = []
  let valid = true, count = 0
  for (const item of value.selections) {
    if (!asRecord(item) || Object.keys(item).length !== 2 ||
        typeof item.reason !== 'string' || !item.reason.trim() || !Array.isArray(item.candidateIds)) {
      valid = false
      continue
    }
    const ids = new Set(item.candidateIds)
    if (!ids.size || ids.size !== item.candidateIds.length || count + ids.size > maximum ||
        !item.candidateIds.every(id => typeof id === 'string' && remaining.has(id))) {
      valid = false
      continue
    }
    for (const id of item.candidateIds) remaining.delete(id)
    count += ids.size
    picks.push({ candidateIds: item.candidateIds, reason: item.reason })
  }
  return { valid, value: valid || picks.length ? picks : null }
}

function modelStage(step: Step): Stage {
  return step <= 2 ? '摘记' : step <= 6 ? '合并' : '写信'
}

function promptFor(approved: ApprovedPrompts, step: Step, fields: Fields, material: Record<string, unknown>): Prompt {
  const template = step === 6 && '分段笔记' in material ? approved.conversation : approved.steps[step - 1]
  const system = template.prompt.replace(/\{\{([^{}]+)\}\}/gu, (_, key: string) => {
    if (!Object.hasOwn(fields, key)) throw new Error('缺少写信提示词字段：' + key)
    return fields[key]
  })
  return {
    system: template.standalone ? system : system + '\n\n' + approved.common,
    messages: [{ role: 'user', content: [{ type: 'text',
      text: '阶段：' + modelStage(step) + '\n' + JSON.stringify({ 步骤: step, ...material }) }] }],
  }
}

function dateSpan(start?: string, end?: string) {
  return start && end && start !== end ? start + ' 至 ' + end : start ?? end
}

function sourceRanges(parts: ChatPart[]) {
  return parts.map(({ source, firstLine, lastLine, byteOffset, text }) =>
    ({ source, firstLine, lastLine, byteOffset, bytes: Buffer.byteLength(text) }))
}

// Keep the input order across workers and stop dispatching after a system failure.
async function ordered<T>(count: number, work: (index: number) => Promise<T>, signal: AbortSignal) {
  const results: T[] = new Array(count)
  let cursor = 0, failures = 0, halt = false
  let firstError: unknown
  async function worker() {
    while (!halt && cursor < count && !signal.aborted) {
      const index = cursor++
      try {
        results[index] = await work(index)
        failures = 0
      } catch (error) {
        firstError ??= error
        if (++failures >= 3 || !(error instanceof RequestProblem) ||
          error.kind === 'blocked' || error.kind === 'refused' || error.kind === 'throttle') halt = true
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(count, concurrency) }, worker))
  signal.throwIfAborted()
  if (firstError) throw firstError
  return results
}

function batchItems<T>(items: T[], fits: (group: T[]) => boolean) {
  const groups: T[][] = []
  let current: T[] = []
  for (const item of items) {
    if (fits([...current, item])) current.push(item)
    else {
      if (!fits([item])) throw new Error('一段完整备忘录超出当前模型的输入空间。笔记已保存，可以改用 DSH 对话。')
      if (current.length) groups.push(current)
      current = [item]
    }
  }
  if (current.length) groups.push(current)
  return groups
}

export async function generateLetter(ctx: DshModelContext, {
  directory, notesDirectory, recipient, dateRange, signal = new AbortController().signal,
  onProgress = () => {}, savedMaterials, onMaterials,
}: LetterInput): Promise<string> {
  const model = await resolveRoute(ctx, signal)
  const templates = approvedPrompts
  const { task, files } = await listedExports(directory, signal)
  const details = await Promise.all(files.map(file => conversationDetails(file, signal)))
  const owner = recipient?.trim() || details.find(file => file.ownName)?.ownName || '你'
  dateRange = dateRange?.trim() || details.find(file => file.scope)?.scope || ''
  const fromArchive = Boolean(savedMaterials)
  const limit = Math.min(model.budget, 300_000)
  const requestContext = () => ({ 对象: owner, 资料日期: dateRange })
  function readingPrompt(info: typeof details[number], range: string, parts: ChatPart[]) {
    const fields = { 本人昵称: owner, 对方昵称: info.title, 群聊名称: info.title, 时间范围: range }
    return promptFor(templates, info.step, fields, {
      ...requestContext(), 时间范围: range, 会话: info.title, 聊天材料: parts,
    })
  }

  const batches: { ranges: ChatRange[]; info: typeof details[number] }[] = []
  if (!fromArchive || !dateRange) {
    for (const [i, file] of files.entries()) {
      const info = details[i]
      const sampleSpan = '0000-00-00 至 0000-00-00'
      const frame = inputSize(readingPrompt(info, dateRange || sampleSpan, []))
      const maximum = Math.max(frame, inputSize(readingPrompt(info, sampleSpan, [])))
      // Reserve the eventual global date range when an older TXT has no header.
      const room = limit - maximum - (dateRange ? 0 : sampleSpan.length)
      if (room <= 240) throw new QuickUnavailableError('当前模型的输入空间放不下细读提示词，请使用 DSH 对话。')
      for (const group of await planBatches([file], room, signal)) {
        for (const range of group) batches.push({ ranges: [range], info })
      }
    }
    if (!dateRange) {
      let start: string | undefined, end: string | undefined
      for (const { ranges } of batches) for (const range of ranges) {
        if (range.firstDate && (!start || range.firstDate < start)) start = range.firstDate
        if (range.lastDate && (!end || range.lastDate > end)) end = range.lastDate
      }
      dateRange = dateSpan(start, end) ?? '导出材料所覆盖的日期'
    }
  }
  if (!fromArchive && !batches.length) throw new Error('本任务没有可以写信的聊天材料。')
  const invitation = await letterOpening(dateRange, signal)
  const baseFields = { 本人昵称: owner, 时间范围: dateRange, 邀请: invitation }
  function makePrompt(step: Step, material: Record<string, unknown>, fields: Fields = {}) {
    return promptFor(templates, step, { ...baseFields, ...fields }, { ...requestContext(), ...material })
  }
  const selectPrompt = (notes: string[]) => makePrompt(6, { 邀请: invitation, 时段: dateRange, 阅读备忘录: notes })
  // Calls have no shared chat history. Send the full original invitation in
  // each writing and review request, including retries from a saved checkpoint.
  const writingBase = { 邀请: invitation, 称呼: owner }
  const writingRoom = limit - inputSize(makePrompt(7, { ...writingBase, 阅读材料: [], 聊天原文: [] }))
  if (writingRoom <= 0) {
    throw new QuickUnavailableError('当前模型的输入空间放不下写信提示词，请使用 DSH 对话。')
  }

  const cache = notesDirectory ? await prepareNotesDirectory(task, directory, notesDirectory) : undefined
  const filesByKey = noteFiles(cache ? await readdir(cache) : [])
  const journal = cache ? await open(join(cache, (fromArchive ? '写信-' : '运行-') + randomUUID() + '.jsonl'), 'ax', 0o600) : undefined
  const gaps: ReadingGaps = { batches: [], fragments: 0, characters: 0, total: batches.length }
  const included: ChatRange[][] = new Array(batches.length)
  async function log(entry: object) {
    if (journal) await journal.appendFile(JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n')
  }
  const client = new WorkflowClient(ctx, model, signal, log)

  async function complete<T>(step: Step, id: string, prompt: Prompt, decode: Decoder<T>,
    ranges?: ReturnType<typeof sourceRanges>, source?: NoteSource): Promise<T> {
    signal.throwIfAborted()
    if (inputSize(prompt) > Math.min(model.budget, 300_000)) {
      throw new RequestProblem('context', '当前步骤的完整输入超出模型预算，已保存笔记。可以改用 DSH 对话。')
    }
    const stage = modelStage(step)
    const key = createHash('sha256').update(JSON.stringify([4, step, model.route, client.effort(stage), prompt])).digest('hex')
    const file = (format: 'md' | 'refused') => {
      if (!cache) return
      const name = filesByKey.get(key + '.' + format) ??
        noteName(id, key, format, false, step, source && { ...source, directory: cache })
      return join(cache, name)
    }
    const cached = file('md')
    const refused = step <= 2 ? file('refused') : undefined
    if (cached) {
      const existing = await readNote(cached, signal)
      if (existing) {
        const result = decode(existing)
        if (result.valid) {
          await log({ stage, step, batch: id, outcome: 'cached', key, ranges })
          return result.value
        }
      }
    }
    if (refused && await readNote(refused, signal) === 'CONTENT_REFUSED') {
      await log({ stage, step, batch: id, outcome: 'cached_refusal', key })
      throw new RequestProblem('refused', '此前模型明确拒绝了这段材料。')
    }

    let attempt = 0
    async function send(): Promise<string> {
      for (;;) {
        try { return await client.complete(stage, id, prompt, ++attempt) }
        catch (error) {
          signal.throwIfAborted()
          if (!(error instanceof RequestProblem)) throw error
          const { kind } = error
          const maximum = kind === 'timeout' ? 3 : kind === 'temporary' || kind === 'throttle' ? 2 : 1
          if (attempt >= maximum) throw error
          await log({ stage, step, batch: id, attempt, action: 'retry', cause: kind })
          if (kind !== 'throttle') await delay(300, undefined, { signal })
        }
      }
    }

    let text: string
    let result: ReturnType<typeof decode>
    try {
      text = await send()
      result = decode(text)
      if (!result.valid && (step === 3 || step === 5)) {
        await log({ stage, step, batch: id, action: 'retry_format' })
        text = await send()
        result = decode(text)
      }
    } catch (error) {
      if (refused && error instanceof RequestProblem && error.kind === 'refused' && !signal.aborted) {
        await saveNote(refused, 'CONTENT_REFUSED', signal)
        await log({ stage, step, batch: id, outcome: 'saved_refusal', key })
      }
      throw error
    }
    if (cached && result.valid) {
      await saveNote(cached, text, signal)
      await log({ stage, step, batch: id, outcome: 'saved', key, ranges })
    }
    if (!result.valid) await log({ stage, step, batch: id, outcome: 'invalid_format' })
    return result.value
  }
  const markdown: Decoder<string> = text => ({ valid: Boolean(text.trim()), value: text })
  const letter: Decoder<string> = text => {
    if (!hasLetterBody(text)) throw new Error('模型没有返回完整来信，笔记已保存，请继续写信。')
    return { valid: true, value: text }
  }

  async function readBatch(index: number) {
    const { ranges, info } = batches[index]
    const accepted: ChatRange[] = [], notes: Memo[] = []
    let skipped = 0, omitted = 0, timedOut = 0
    async function visit(part: ChatPart, id: string, contextRecovery = false): Promise<void> {
      signal.throwIfAborted()
      const period = readingPeriod(part)
      const range = dateSpan(period.firstDate, period.lastDate) ?? dateRange!
      try {
        const text = await complete(info.step, id, readingPrompt(info, range, [part]), markdown,
          sourceRanges([part]), { title: info.title, ...period })
        notes.push({ 会话: info.title, 时间范围: range, 备忘录: text })
        accepted.push({ file: ranges[0].file, offset: part.byteOffset, size: Buffer.byteLength(part.text),
          firstLine: part.firstLine, lastLine: part.lastLine, previousDate: part.previousDate, ...period })
      } catch (error) {
        signal.throwIfAborted()
        if (!(error instanceof RequestProblem)) throw error
        const refused = error.kind === 'refused'
        const expired = error.kind === 'timeout'
        const contextError = error.kind === 'context' || error.kind === 'limit'
        if (!refused && !expired && (!contextError || contextRecovery)) throw error
        const length = characters(part.text)
        const skip = expired || (refused && length < 1000)
        if (!skip && length < 2) throw error
        await log({ stage: '摘记', step: info.step, batch: id, action: skip ? 'skip' : 'split', cause: error.kind,
          characters: length, ranges: sourceRanges([part]) })
        if (skip) {
          skipped++
          omitted += length
          if (expired) timedOut++
          return
        }
        for (const [i, [piece]] of splitReading([part], length).entries()) {
          await visit(piece, id + '.' + (i + 1), contextRecovery || contextError)
        }
      }
    }
    const parts = await loadBatch(ranges, signal)
    // The plan keeps each range in its own request, even within a file.
    await visit(parts[0], 'r' + (index + 1))
    included[index] = accepted
    if (skipped) {
      gaps.batches.push(index + 1)
      gaps.fragments += skipped
      gaps.characters += omitted
      if (timedOut) gaps.timeoutFragments = (gaps.timeoutFragments ?? 0) + timedOut
    }
    return notes
  }

  async function pass<T>(stage: LetterProgress['stage'], count: number,
    work: (index: number) => Promise<T>, round?: number, initial = 0, total = count) {
    let checked = initial, active = 0
    const report = () => onProgress({ stage, checked, total, active, ...(round && { round }),
      ...(stage === 'reading' && gaps.fragments ? { gaps: { ...gaps, batches: gaps.batches.toSorted((a, b) => a - b) } } : {}) })
    report()
    return ordered(count, async index => {
      active++
      report()
      try {
        const result = await work(index)
        if (stage !== 'reading' || !gaps.batches.includes(index + 1)) checked++
        return result
      } finally {
        active--
        report()
      }
    }, signal)
  }

  async function discover(memos: Memo[]) {
    const prompt = (items: Memo[]) => makePrompt(3, { 阅读备忘录: items })
    // First-round notes are preserved for writing. An exceptionally long memo
    // is split on the discovery path only, to fit the model's input window.
    const groups = batchItems(memos.flatMap(memo => inputSize(prompt([memo])) <= limit ? [memo] :
      memo.备忘录.split(/\n(?:[ \t]*\n)+/u).filter(Boolean).map(备忘录 => ({ ...memo, 备忘录 }))),
    group => inputSize(prompt(group)) <= limit)
    const run = async (items: Memo[], id: string) => {
      try {
        return await complete(3, id, prompt(items), text => {
          const { topics, valid } = decodeTopics(text)
          return { value: topics, valid }
        })
      } catch (error) {
        signal.throwIfAborted()
        if (!(error instanceof RequestProblem) || !['timeout', 'refused', 'limit', 'context'].includes(error.kind)) throw error
        await log({ stage: 'researching', step: 3, batch: id, action: 'skip', cause: error.kind })
        return []
      }
    }
    const results = await pass('researching', groups.length, i => run(groups[i], 't' + (i + 1)))
    if (groups.length <= 1) return results[0] ?? []
    const suggestions: Topic[] = []
    const names = new Set<string>()
    // Take a turn from each group so the first months cannot monopolize themes.
    for (let rank = 0; rank < 10; rank++) {
      for (const group of results) {
        const topic = group[rank]
        if (!topic || names.has(topic.name)) continue
        names.add(topic.name)
        suggestions.push(topic)
      }
    }
    const proposals: Memo[] = []
    for (const topic of suggestions) {
      const memo = { 会话: topic.name, 时间范围: dateRange!, 备忘录: JSON.stringify(topic) }
      if (inputSize(prompt([...proposals, memo])) > limit) break
      proposals.push(memo)
    }
    const merged = proposals.length ? await run(proposals, 't' + (groups.length + 1)) : []
    return merged.length ? merged : suggestions.slice(0, 10)
  }

  async function readTopics(memos: Memo[]) {
    const topics = await discover(memos)
    const dates = dateRange!.match(/\b\d{4}-\d{2}-\d{2}\b/gu)
    const indexed = await indexMessages(included, owner, signal)
    const messages = dates?.length ? indexed.filter(message =>
      message.date >= dates[0] && message.date <= dates.at(-1)!) : indexed
    const reports = (await pass('researching', topics.length, async i => {
      const topic = topics[i]
      const fields = Object.fromEntries(Object.entries(templates.topicMap).map(([placeholder, key]) => {
        const value = topic[key]
        return [placeholder, Array.isArray(value) ? value.map((q, i) => (i + 1) + '. ' + q).join('\n') : value]
      }))
      const prompt = (original: string[]) => makePrompt(4, { 专题名称: topic.name, 原文: original }, fields)
      const room = Math.min(50_000, limit - inputSize(prompt([])))
      if (room <= 0) return ''
      const original = await collectTopic(messages, topic, room, task, signal, ctx.ptcRuntime)
      if (!original.length) return ''
      try {
        const text = await complete(4, 'q' + (i + 1), prompt(original), markdown)
        return '## ' + topic.name + '\n\n' + text
      } catch (error) {
        signal.throwIfAborted()
        if (!(error instanceof RequestProblem) || !['timeout', 'refused', 'limit', 'context'].includes(error.kind)) throw error
        await log({ stage: 'researching', step: 4, batch: 'q' + (i + 1), action: 'skip', cause: error.kind })
        return ''
      }
    })).filter(Boolean)
    return { reports, messages }
  }

  // Read across batches of the same conversation before comparing relationships.
  // The source number, not a possibly shared display name, identifies a file.
  async function readConversations(readings: Memo[][], messages: IndexedMessage[]) {
    const groups = new Map<number, { info: typeof details[number]; notes: string[]; own: IndexedMessage[]; period: NoteSource }>()
    for (const [i, items] of readings.entries()) {
      if (!items.length) continue
      const { ranges, info } = batches[i]
      const source = ranges[0].file.source
      let group = groups.get(source)
      if (!group) groups.set(source, group = { info, notes: [], own: [], period: { title: info.title } })
      const { period } = group
      for (const { firstDate, lastDate } of included[i]) {
        if (firstDate && (!period.firstDate || firstDate < period.firstDate)) period.firstDate = firstDate
        if (lastDate && (!period.lastDate || lastDate > period.lastDate)) period.lastDate = lastDate
      }
      for (const m of items) group.notes.push('## ' + m.会话 + ' · ' + m.时间范围 + '\n\n' + m.备忘录)
    }
    for (const m of messages) if (m.own) groups.get(m.source)?.own.push(m)
    const primary = [...groups.values()].flatMap(group => group.notes)
    const tasks = [...groups].filter(([, group]) => group.notes.length > 1 && group.own.length)
    if (!tasks.length) return { primary, reading: primary, count: 0 }
    const views = new Map<number, string>()
    await pass('merging', tasks.length, async index => {
      const [source, { info, notes, own, period }] = tasks[index]
      const batch = 'c' + source
      const build = (memo: string[], samples: string[]) => makePrompt(6, {
        会话: info.title, 类型: info.step === 2 ? '群聊' : '对话', 分段笔记: memo, 本人发言: samples,
      }, { 会话: info.title })
      const room = limit - inputSize(build([], []))
      // A small window still needs both the human reader's observations and a
      // chance to notice a voice or a moment no earlier memo happened to quote.
      const share = Math.min(18_000, Math.max(Math.floor(room / 6), room - itemsCost(notes)))
      const samples = personalSamples(own, share)
      const memos = fitReadingNotes(notes, room - itemsCost(samples), { keepScenes: info.step === 1 })
      if (!memos.length) return
      try {
        const text = await complete(6, batch, build(memos, samples), markdown, undefined, period)
        if (text.trim()) views.set(source, '## ' + info.title + ' · 会话回望\n\n' + text)
      } catch (error) {
        signal.throwIfAborted()
        if (!(error instanceof RequestProblem) || !['timeout', 'refused', 'limit', 'context'].includes(error.kind)) throw error
        // A side reader must not erase the first pass when it cannot respond.
        await log({ stage: 'merging', step: 6, batch, action: 'keep_memos', cause: error.kind })
      }
    }, undefined, 0, tasks.length + 1)
    const reading = [...groups].flatMap(([source, group]) => views.get(source) ?? group.notes)
    return { primary, reading, count: tasks.length }
  }

  let round = 0
  async function fitNotes(input: string[]) {
    const size = (notes: string[]) => inputSize(selectPrompt(notes))
    if (size(input) <= limit) return input
    let notes = input
    const prompt = (candidates: Candidate[]) => makePrompt(5, {
      候选: candidates, 分组范围: dateRange, 最多保留: Math.ceil(candidates.length / 2),
    })
    while (size(notes) > limit) {
      signal.throwIfAborted()
      const before = size(notes)
      let id = 0
      const candidate = (笔记: string) => ({ candidateId: '候选' + ++id, 笔记 })
      const candidates = notes.flatMap(note => {
        const item = candidate(note)
        // Large notes have to leave space for a second candidate. Otherwise
        // selecting one from each singleton group cannot make progress.
        const pair = [item, { candidateId: '候选000000', 笔记: note }]
        if (inputSize(prompt(pair)) <= limit && size([note]) <= limit) return [item]
        const paragraphs = note.split(/\n(?:[ \t]*\n)+/u).filter(Boolean)
        return paragraphs.length > 1 ? paragraphs.map(candidate) : [item]
      })
      const groups = batchItems(candidates, group => inputSize(prompt(group)) <= limit)
      const thisRound = ++round
      const chosen = await pass('merging', groups.length, async i => {
        const group = groups[i]
        const pick = await complete(5, 'm' + thisRound + '.' + (i + 1), prompt(group),
          text => decodePicks(text, group, Math.ceil(group.length / 2)))
        if (!pick) throw new Error('模型未返回可用的取舍结果，原始笔记已保留。可以继续，或交给 DSH 对话。')
        const lookup = new Map(group.map(item => [item.candidateId, item.笔记]))
        return pick.map(item => item.candidateIds.map(key => lookup.get(key)!).join('\n\n') +
          '\n\n入选理由　' + item.reason)
      }, thisRound)
      notes = chosen.flat()
      if (!notes.length) throw new Error('没有选出可用的材料，原始笔记已保留。可以改用 DSH 对话。')
      const after = size(notes)
      if (after > limit && (after >= before || round >= 12)) {
        throw new Error('整段取舍后仍超出模型输入预算，笔记已保存。可以改用 DSH 对话。')
      }
    }
    return notes
  }

  // Every pass is a separate API call. Keep the actual conversation available
  // to the writer all the way through revision, bounded by that call's space.
  function withReading(step: 7 | 9 | 10, fields: Record<string, string>, notes: string[], excerpts: string[]) {
    const build = (reading: string[], originals: string[]) =>
      makePrompt(step, { ...fields, 阅读材料: reading, 聊天原文: originals })
    const room = limit - inputSize(build([], []))
    const originals = fittingItems(excerpts, room)
    const remaining = room - itemsCost(originals)
    const reading = fitReadingNotes(notes, remaining)
    if (step === 7 && !originals.length && !reading.length) {
      throw new QuickUnavailableError('当前模型的输入空间放不下写信材料，请使用 DSH 对话。')
    }
    return build(reading, originals)
  }

  async function writeAndReview(notes: string[], excerpts: string[]) {
    onProgress({ stage: 'writing', checked: 0, total: 1 })
    const draft = await complete(7, 'letter', withReading(7, writingBase, notes, excerpts), letter)
    onProgress({ stage: 'writing', checked: 1, total: 1 })
    const [editor, friend] = await pass('reviewing', 2, i => i === 0
      ? complete(8, 'editor', makePrompt(8, { 邀请: invitation, 初稿: draft }), markdown)
      : complete(9, 'friend', withReading(9, { 邀请: invitation, 初稿: draft }, notes, excerpts), markdown), undefined, 0, 3)
    onProgress({ stage: 'reviewing', checked: 2, total: 3, active: 1 })
    const final = await complete(10, 'final', withReading(10, {
      ...writingBase, 初稿: draft, 编辑意见: editor, 读者提醒: friend,
    }, notes, excerpts), letter)
    onProgress({ stage: 'reviewing', checked: 3, total: 3, active: 0 })
    return final
  }

  try {
    if (savedMaterials) {
      const { notes, evidence } = savedMaterials
      const excerpts = Object.values(evidence)
      await log({ stage: 'materials', action: 'resumed', count: notes.length, passages: excerpts.length })
      return await writeAndReview(notes, excerpts)
    }
    await log({ stage: 'plan', batches: batches.length, maxTokens: model.maxTokens, budget: model.budget })
    const readings = await pass('reading', batches.length, readBatch)
    const memos = readings.flat()
    if (gaps.fragments) await log({ stage: 'reading', outcome: 'incomplete', ...gaps })
    if (!memos.length) throw new Error(gaps.timeoutFragments
      ? '没有可用的摘记，阅读请求多次超时。可以继续写信，或交给 DSH 对话。'
      : '没有可用的摘记。请检查材料范围或更换模型后继续。')

    const { reports, messages } = await readTopics(memos)
    const { primary, reading, count } = await readConversations(readings, messages)
    const all = [...reading, ...reports]
    const shortlist = await fitNotes(all)
    const [selection] = await pass('merging', 1, () =>
      complete(6, 'select', selectPrompt(shortlist), markdown), undefined, count, count + 1)

    // With a wide archive, prefer a few complete letters from the readers to
    // dozens of clipped summaries. Keep the author's thought through revision.
    const folded = reading.length < primary.length
    const views = folded ? ['## 提笔前的便条\n\n' + selection, ...reading] : primary
    const excerptRoom = Math.min(Math.floor(writingRoom / 2), folded ? 24_000 : Infinity)
    let excerpts = await reread(messages, reading, reports, selection, excerptRoom, signal)
    const room = writingRoom - itemsCost(excerpts)
    let notes = !folded && itemsCost(all) <= room ? all : []
    if (!notes.length && (folded || views.length * 320 <= room)) notes = fitReadingNotes(views, room)
    if (!notes.length) notes = fittingItems(shortlist, room)
    if (!notes.length) {
      notes = fittingItems(shortlist, writingRoom)
      if (!notes.length) notes = fitReadingNotes(views, writingRoom)
      if (!notes.length) throw new QuickUnavailableError('当前模型的输入空间放不下写信材料，请使用 DSH 对话。')
      excerpts = fittingItems(excerpts, writingRoom - itemsCost(notes))
    }
    const evidence = Object.fromEntries(excerpts.map((text, i) => ['excerpt-' + (i + 1), text]))
    if (onMaterials) await onMaterials({ id: randomUUID(), notes, selection, evidence })
    await log({ stage: 'materials', outcome: onMaterials ? 'saved' : 'prepared', notes: notes.length,
      primary: primary.length, passages: excerpts.length, passageSize: itemsCost(excerpts) })
    signal.throwIfAborted()
    return await writeAndReview(notes, excerpts)
  } finally {
    await journal?.close()
  }
}
