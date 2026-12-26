import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { inputSize, inputBudget } from '../dist/workflow-model.js'
import { generateLetter, quickCapability, QuickUnavailableError } from '../dist/model.js'

function fakeDsh(calls, { failWriting = false, maxTokens = 256000 } = {}) {
  return {
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'fixture', model: 'scripted' }),
    },
    llm: {
      async resolveModelInfo() { return { defaultMaxTokens: maxTokens } },
      async *stream(options) {
        assert.equal(options.provider, 'fixture')
        assert.equal(options.model, 'scripted')
        assert.equal(options.tools, undefined)
        const [header, body] = options.messages[0].content[0].text.split('\n')
        calls.push({ header, body: JSON.parse(body) })
        if (failWriting && header === '阶段：写信') {
          yield { type: 'finish', reason: { kind: 'max-tokens' } }
          return
        }
        const text = header === '阶段：写信' ? '# 我的来信\n\n从这一幕想起你。' : '一条带日期和出处的摘记。'
        yield { type: 'block-start', blockType: 'text', index: 0 }
        yield { type: 'text-delta', text, index: 0 }
        yield { type: 'block-end', block: { type: 'text', text }, index: 0 }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }
}

async function makeExport(t, content) {
  const directory = await mkdtemp(join(tmpdir(), 'letter-model-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const chats = join(directory, '聊天记录')
  await mkdir(chats)
  await writeFile(join(chats, '读书群.txt'), content)
  await writeFile(join(chats, '未选中的聊天.txt'), '不可以读本文件')
  await writeFile(join(directory, '另一个任务.txt'), '不可以读取外部文件')
  await writeFile(join(chats, '导出索引.txt'), [
    '岁末来信 · 聊天文本导出',
    '读书群.txt · 范围内本人 20 条 · 导出 30 条',
    '略过群.txt · 范围内本人 4 条 · 略过：所选时段没有可确认的本人发言',
  ].join('\n'))
  return { directory, chats }
}

test('small exports use the DSH default model only with indexed TXT from this task', async t => {
  const { directory } = await makeExport(t, '--- 2026-12-07 ---\n本人说看完了一本书。')
  const calls = []
  const progress = []
  const text = await generateLetter(fakeDsh(calls), { directory, onProgress: x => progress.push(x) })
  assert.match(text, /^# 我的来信/)
  assert.deepEqual(calls.map(call => call.header), ['阶段：摘记', '阶段：写信'])
  assert.equal(calls[0].body.聊天材料[0].file, '读书群.txt')
  assert.equal(calls[0].body.聊天材料[0].lastLine, 2)
  assert.match(calls[0].body.聊天材料[0].text, /看完了/)
  assert.deepEqual(calls[1].body.摘记, ['一条带日期和出处的摘记。'])
  assert.doesNotMatch(JSON.stringify(calls), /不可以读|另一个任务/u)
  assert.deepEqual(progress.at(-1), { stage: 'writing', checked: 1, total: 1 })
})

test('large exports read all batches and consolidate notes before writing', async t => {
  const { directory } = await makeExport(t, '--- 2026-12-07 ---\n' + '今天又读了一本书。\n'.repeat(8500) + '最后一条消息。')
  const calls = []
  const progress = []
  await generateLetter(fakeDsh(calls, { maxTokens: 4096 }), { directory, onProgress: x => progress.push(x) })
  assert.ok(calls.filter(call => call.header === '阶段：摘记').length > 6)
  assert.ok(calls.some(call => call.header === '阶段：合并'))
  assert.match(JSON.stringify(calls), /最后一条消息/)
  assert.ok(calls.at(-1).body.摘记.length <= 6)
  const reading = progress.filter(item => item.stage === 'reading')
  assert.equal(reading.at(-1).checked, reading[0].total)
  assert.equal(reading.at(-1).total, calls.filter(call => call.header === '阶段：摘记').length)
})

test('retrying the final Markdown keeps cached notes until the indexed material changes', async t => {
  const { directory, chats } = await makeExport(t, '--- 2026-12-07 ---\n第一句。')
  const notesDirectory = join(directory, '快速版', '笔记')
  const input = { directory, notesDirectory, recipient: '测试收信人', dateRange: '2026-12-07 至 2026-12-08' }
  const failed = []
  await assert.rejects(generateLetter(fakeDsh(failed, { failWriting: true }), input), /未完成写信/u)
  assert.deepEqual(failed.map(call => call.header), ['阶段：摘记', '阶段：写信', '阶段：写信'])

  const retried = []
  await generateLetter(fakeDsh(retried), input)
  assert.deepEqual(retried.map(call => call.header), ['阶段：写信'])
  assert.equal(retried[0].body.对象, input.recipient)
  assert.equal(retried[0].body.资料日期, input.dateRange)

  await writeFile(join(chats, '读书群.txt'), '--- 2026-12-07 ---\n另一句。')
  const changed = []
  await generateLetter(fakeDsh(changed), input)
  assert.deepEqual(changed.map(call => call.header), ['阶段：摘记', '阶段：写信'])
})

test('planned ranges preserve UTF-8, month headings and line provenance', async t => {
  const longLine = '晚风🌙'.repeat(6000)
  const content = '--- 2026-01-31 ---\r\n' + longLine + '\r\n--- 2026-02-01 ---\r\n隔月消息。'
  const { directory } = await makeExport(t, content)
  const calls = []
  await generateLetter(fakeDsh(calls, { maxTokens: 8192 }), { directory })
  const parts = calls.filter(call => call.header === '阶段：摘记').flatMap(call => call.body.聊天材料)
    .sort((a, b) => a.byteOffset - b.byteOffset)
  assert.ok(parts.map(part => part.text).join('') === content, 'all source text and date headings are preserved')
  assert.equal(parts.at(-1).firstLine, 3)
  assert.equal(parts.at(-1).lastLine, 4)
  assert.equal(parts.at(-1).previousDate, '2026-02-01')
})

test('rejects index paths outside this task before requesting a model', async t => {
  const { directory, chats } = await makeExport(t, '聊天内容。')
  await writeFile(join(chats, '导出索引.txt'), '../另一个任务.txt · 范围内本人 1 条 · 导出 1 条')
  const calls = []
  await assert.rejects(generateLetter(fakeDsh(calls), { directory }), /无效的文件名/)
  assert.equal(calls.length, 0)
})

function scripted(max, script) {
  const calls = []
  const ctx = fakeDsh(calls)
  ctx.agentDefaultModel.currentSelection = () => ({ provider: 'fixture', model: 'test', reasoningEffort: 'high' })
  ctx.llm.resolveModelInfo = async () => ({
    defaultMaxTokens: max, context: { contextWindow: 1048576 }, reasoning: { efforts: [{ id: 'off' }, { id: 'high' }] },
  })
  ctx.llm.stream = async function* (options) {
    const [label, raw] = options.messages[0].content[0].text.split('\n')
    const event = { label: label.slice(3), input: JSON.parse(raw), opts: options,
      size: inputSize({ system: options.system, messages: options.messages }) }
    calls.push(event)
    const result = await script(event, calls)
    const text = result?.text ?? '正文'
    if (text) yield { type: 'text-delta', index: 1, text }
    yield { type: 'usage', usage: { inputTokens: 50, outputTokens: 12 } }
    yield { type: 'finish', reason: result?.reason ?? { kind: 'stop' } }
  }
  return { ctx, calls }
}

test('a model without a usable output maximum is never called, even with a large context', async () => {
  for (const limit of [undefined, 0, -1, 0.2, NaN, Infinity, '256000']) {
    const { ctx, calls } = scripted(limit, () => ({}))
    assert.equal((await quickCapability(ctx)).available, false)
    await assert.rejects(generateLetter(ctx, { directory: 'unread' }), QuickUnavailableError)
    assert.equal(calls.length, 0)
  }
  const { ctx } = scripted(undefined, () => ({}))
  delete ctx.llm.resolveModelInfo
  assert.equal((await quickCapability(ctx)).available, false)
  ctx.llm.prepareCall = async route => ({ config: { ...route, maxTokens: 256000 } })
  assert.equal((await quickCapability(ctx)).available, true)
})

test('the full serialized input including escaping and instructions fits 30%, with no plugin output cap', async t => {
  assert.equal(inputBudget(256000, 1048576), 76800)
  assert.equal(inputBudget(8192), 2457)
  assert.equal(inputBudget(256000, 8192), 2457)
  const text = '--- 2026-02-10 ---\n' + '晚安🌙"\\\t\u0001'.repeat(9800)
  const { directory } = await makeExport(t, text)
  const { calls, ctx } = scripted(256000, () => ({}))
  await generateLetter(ctx, { directory, recipient: '合成样本' })
  assert.ok(calls.length >= 4)
  assert.ok(calls.every(c => c.size <= 76800 && c.opts.maxTokens === undefined))
  assert.ok(calls.some(c => c.size > 76740))
  assert.ok(calls.every(c => c.opts.reasoningEffort === 'high'))
  const parts = calls.flatMap(x => x.input.聊天材料 || []).sort((a,b) => a.byteOffset - b.byteOffset)
  assert.equal(parts.map(x => x.text).join(''), text)
})

test('32 workers refill free slots immediately, retaining source order', { timeout: 12000 }, async t => {
  const { directory } = await makeExport(t, '正文'.repeat(46000))
  let unblock, active = 0, peak = 0, firstFinished = false, reached33 = false
  const waitFor33 = new Promise(resolve => { unblock = resolve })
  const { calls, ctx } = scripted(8192, async ({ label, input }, list) => {
    if (label !== '摘记') return { text: '已读' }
    active++
    peak = Math.max(peak, active)
    // Keep the first 31 requests busy until the 32nd frees a slot. This
    // checks the limit and refill without depending on disk speed or timers.
    const request = list.length
    if (request === 33) { reached33 = !firstFinished; unblock() }
    if (request < 32) await waitFor33
    if (request === 1) firstFinished = true
    active--
    return { text: String(input.聊天材料[0].byteOffset) }
  })
  await generateLetter(ctx, { directory })
  assert.equal(peak, 32)
  assert.ok(reached33)
  const offsets = calls.at(-1).input.摘记.map(Number)
  assert.ok(offsets.length >= 33)
  assert.deepEqual(offsets, [...offsets].sort((a,b) => a-b))
})

test('complete long notes survive and are reused; no transcript or reasoning in diagnostics', async t => {
  const { directory } = await makeExport(t, '隐私样本甲乙丙')
  const notesDirectory = join(directory, '快速版', '阅读笔记')
  const { ctx, calls } = scripted(256000, ({ label }) => label === '摘记'
    ? { text: '好'.repeat(5000) } : { text: '信' })
  await generateLetter(ctx, { directory, notesDirectory })
  await generateLetter(ctx, { directory, notesDirectory })
  assert.equal(calls.filter(c => c.label === '摘记').length, 1)
  assert.equal(calls.at(-1).input.摘记[0].length, 5000)
  const entries = await readdir(notesDirectory)
  const logs = await Promise.all(entries.filter(x => x.endsWith('.jsonl')).map(x => readFile(join(notesDirectory,x),'utf8')))
  assert.equal(logs.length, 2)
  assert.doesNotMatch(logs.join(''), /隐私样本|好好|读书群/u)
  assert.match(logs.join(''), /"outputTokens":12/u)
  assert.match(logs.join(''), /"outcome":"cached"/u)
})

test('a reduced context splits that batch once, partial output is discarded', async t => {
  const { directory } = await makeExport(t, '春天🌷\n秋天🍂\n')
  const { ctx, calls } = scripted(256000, ({ label }, list) => {
    if (list.length === 1) return { reason: { kind: 'max-tokens', maxTokens: 150 }, text: '半截' }
    return { text: label === '摘记' ? '笔记' : '全文' }
  })
  assert.equal(await generateLetter(ctx, { directory }), '全文')
  assert.equal(calls.length, 4)
  assert.equal(calls.slice(1,3).flatMap(c=>c.input.聊天材料.map(p=>p.text)).join(''), '春天🌷\n秋天🍂\n')
  assert.deepEqual(calls.at(-1).input.摘记, ['笔记\n笔记'])
})

test('persistent truncation and cancellation cannot loop or cache a partial response', async t => {
  const { directory } = await makeExport(t, '春天一棵树')
  const notesDirectory = join(directory, '笔记')
  const { ctx, calls } = scripted(8192, () => ({ reason: { kind: 'max-tokens' }, text:'半截' }))
  await assert.rejects(generateLetter(ctx, { directory, notesDirectory }), /未完成摘记/u)
  assert.equal(calls.length, 2)
  assert.notEqual(calls[0].opts.system, calls[1].opts.system)
  assert.ok(!(await readdir(notesDirectory)).some(n => n.endsWith('.md')))
  const controller = new AbortController()
  const cancel = scripted(8192, () => { controller.abort(); return {} })
  await assert.rejects(generateLetter(cancel.ctx,{ directory, signal: controller.signal }), { name: 'AbortError' })
  assert.equal(cancel.calls.length, 1)
})

test('long notes are merged within budget and a stagnant reduction terminates', async t => {
  const { directory } = await makeExport(t, 'x'.repeat(6600))
  const { ctx,calls } = scripted(8192, ({ label }) => ({ text: label === '摘记' ? '一'.repeat(5000) : '小结' }))
  await generateLetter(ctx, { directory })
  assert.ok(calls.some(x=>x.label === '合并'))
  assert.ok(calls.every(x=>x.size<=2457))
  const stagnant = scripted(8192, () => ({ text:'一'.repeat(2100) }))
  await assert.rejects(generateLetter(stagnant.ctx, { directory }), /过长/u)
  assert.ok(stagnant.calls.length<30)
})

test('citation identifiers retrieve a source excerpt and are removed before rendering', async t => {
  const { directory } = await makeExport(t, '--- 2026-12-07 ---\n本人 12:00:00\n春天有一朵花。\n')
  const { ctx, calls } = scripted(256000, ({ label }) => ({ text: label === '摘记'
    ? '本人说“春天有一朵花。”〔1:3〕' : '你说“春天有一朵花。”〔1:3〕' }))
  assert.equal(await generateLetter(ctx,{ directory }), '你说“春天有一朵花。”')
  assert.match(calls.at(-1).input.核对原文['1:3'], /本人 12:00:00/u)
})

test('quota blocks immediately, a single rate limit backs off before retry', async t => {
  const { directory } = await makeExport(t, '片段')
  const rate = scripted(8192, (_,calls) => calls.length===1
    ? { reason:{kind:'error',failure:{code:'RATE_LIMIT',providerRetryAfterMs:15}} } : {})
  await generateLetter(rate.ctx, { directory })
  assert.equal(rate.calls.length, 3)
  const quota = scripted(8192, () => ({reason:{kind:'error',failure:{code:'QUOTA'}}}))
  await assert.rejects(generateLetter(quota.ctx,{directory}), /额度不足/u)
  assert.equal(quota.calls.length, 1)
})

test('a merge that alternates between two sizes stops after one unsuccessful selection', async t => {
  const { directory } = await makeExport(t, '短句')
  const { ctx, calls } = scripted(8192, ({ label, opts }) => ({
    text: label === '摘记' || opts.system.includes('只选最值得写的一件事') ? '甲'.repeat(2000) : '乙'.repeat(2100),
  }))
  const signal = AbortSignal.timeout(5000)
  await assert.rejects(generateLetter(ctx, { directory, signal }), /过长/u)
  assert.equal(calls.length, 3)
})

test('only a quote-only draft gets a single bounded paraphrase pass', async t => {
  const { directory } = await makeExport(t, '第一行')
  const { ctx, calls } = scripted(8192, ({ label, opts }) => {
    if (label === '摘记') return { text: '已阅读〔1:1〕' }
    if (opts.system.includes('全篇用自己的话转述')) return { text: '你说起了写这段话的日子。' }
    return { text: '你说“没有出现的原文。”〔1:1〕' }
  })
  assert.equal(await generateLetter(ctx, { directory }), '你说起了写这段话的日子。')
  assert.equal(calls.length, 3)
  assert.ok(calls.every(c => c.size <= 2457))
})

test('a provider that ignores cancellation cannot block a cancelled capability lookup', async () => {
  const { ctx } = scripted(8192, () => ({}))
  ctx.llm.resolveModelInfo = () => new Promise(() => {})
  const cancel = new AbortController()
  const pending = quickCapability(ctx, cancel.signal)
  cancel.abort()
  await assert.rejects(pending, { name: 'AbortError' })
})

test('prepared routes detect a lower limit before dispatch and retry only smaller inputs', async t => {
  const { directory } = await makeExport(t, '片'.repeat(2800))
  const { ctx, calls } = scripted(256000, () => ({}))
  ctx.llm.prepareCall = async route => ({ config: { ...route, maxTokens: 8192 }, stream: ctx.llm.stream })
  await generateLetter(ctx, { directory })
  assert.equal(calls.filter(x => x.label === '摘记').length, 2)
  assert.ok(calls.every(c => c.size <= 2457 && c.opts.maxTokens === 8192))
})

test('a failed reading preserves all successful batches and resumes only missing material', async t => {
  const { directory } = await makeExport(t, '春天\n'.repeat(900))
  const notesDirectory = join(directory, '笔记')
  const first = scripted(8192, ({label, input}) => label === '摘记' && input.聊天材料[0].byteOffset === 0
    ? { reason: { kind: 'max-tokens' }, text:'不完整' } : { text: '已读' })
  await assert.rejects(generateLetter(first.ctx, { directory, notesDirectory }), /未完成摘记/u)
  assert.ok(first.calls.length >= 3)
  const second = scripted(8192, () => ({ text: '已读' }))
  await generateLetter(second.ctx, { directory, notesDirectory })
  assert.equal(second.calls.filter(x => x.label === '摘记').length, 1)
  assert.equal(second.calls[0].input.聊天材料[0].byteOffset, 0)
})

const streamTimeout = {
  reason: { kind: 'error', failure: { code: 'TIMEOUT' } },
  text: '到超时时还没写完的回复',
}

test('three stream timeouts omit one reading range, keep other notes and retry the missing range on a new run', async t => {
  const { directory } = await makeExport(t, '超时范围\n' + '春天\n'.repeat(900))
  const notesDirectory = join(directory, '快速版', '阅读笔记')
  const progress = []
  const input = { directory, notesDirectory, onProgress: item => progress.push(item) }
  const first = scripted(8192, ({ label, input }) => {
    if (label === '摘记' && input.聊天材料[0].byteOffset === 0) return streamTimeout
    return { text: label === '写信' ? '用成功阅读的部分写完。' : '已读完这一段' }
  })
  assert.equal(await generateLetter(first.ctx, input), '用成功阅读的部分写完。')
  const stalled = first.calls.filter(c => c.input.聊天材料?.[0].byteOffset === 0)
  assert.equal(stalled.length, 3)
  assert.ok(stalled.every(c => JSON.stringify(c.input) === JSON.stringify(stalled[0].input)))
  const reading = progress.filter(item => item.stage === 'reading').at(-1)
  assert.deepEqual(reading.gaps.batches, [1])
  assert.equal(reading.gaps.timeoutFragments, 1)
  assert.equal(reading.gaps.characters, [...stalled[0].input.聊天材料[0].text].length)
  const draft = first.calls.at(-1).input
  assert.equal(draft.未能读取的片段数, 1)
  assert.doesNotMatch(JSON.stringify(draft), /还没写完的回复|超时范围/u)
  const logs = (await readdir(notesDirectory)).filter(name => name.endsWith('.jsonl'))
  const rows = (await readFile(join(notesDirectory, logs[0]), 'utf8')).trim().split('\n').map(JSON.parse)
  assert.deepEqual(rows.filter(row => row.batch === 'r1' && row.outcome === 'timeout').map(row => row.attempt), [1, 2, 3])
  assert.equal(rows.find(row => row.batch === 'r1' && row.action === 'skip')?.cause, 'timeout')
  const { readingIndex } = await import('../dist/reading-index.js')
  const index = await readingIndex(join(directory, '快速版'))
  assert.match(index, /r1 · .*超时.*补读/u)
  assert.doesNotMatch(index, /r1 · 略过，不补读/u)

  const resumed = scripted(8192, () => ({ text: '完成' }))
  await generateLetter(resumed.ctx, input)
  const reruns = resumed.calls.filter(c => c.label === '摘记')
  assert.equal(reruns.length, 1)
  assert.equal(reruns[0].input.聊天材料[0].byteOffset, 0)
})

test('optional selection timeouts fall back to existing notes and final writing timeouts preserve the saved materials', async t => {
  const { directory } = await makeExport(t, [
    '本人：本人', '--- 2026-01-02 ---', '本人 11:22:01:', '我想把旧书修好。',
    '--- 2026-08-02 ---', '本人 11:22:02:', '这本旧书终于修好了。',
  ].join('\n'))
  const { ctx, calls } = scripted(256000, ({ label, input }) => {
    if (label === '写信' || input.取材任务 === '确定写信材料' || input.取材任务?.startsWith('跨月')) return streamTimeout
    return { text: '本人一直在修书〔1:3〕\n回查词：旧书' }
  })
  let checkpoint
  await assert.rejects(generateLetter(ctx, { directory, onMaterials: async materials => { checkpoint = materials } }),
    /写信.*模型响应超时/u)
  assert.ok(checkpoint.notes.some(note => note.includes('一直在修书')))
  assert.equal(calls.filter(c => c.input.取材任务 === '确定写信材料').length, 3)
  assert.equal(calls.filter(c => c.label === '写信').length, 3)
  assert.ok(calls.filter(c => c.label === '写信').every(c => c.input.摘记.join() === checkpoint.notes.join()))
  const resumed = scripted(256000, () => ({ text: '继续写完的信。' }))
  assert.equal(await generateLetter(resumed.ctx, { directory, savedMaterials: checkpoint }), '继续写完的信。')
  assert.deepEqual(resumed.calls.map(c => c.label), ['写信'])
})

const refusal = {
  reason: { kind: 'error', failure: { code: 'CONTENT_REFUSED', message: '不要记录敏感详情' } },
  text: '拒绝前的残缺回复',
}

test('refused readings bisect by Unicode character, preserve good halves and exclude skipped bytes from evidence', async t => {
  const { directory } = await makeExport(t, '🌟'.repeat(1000) + '拒' + '甲'.repeat(2999))
  const notesDirectory = join(directory, '笔记')
  const progress = []
  const first = scripted(256000, ({ label, input }) => {
    if (label !== '摘记') return { text: '这是一封信。' }
    const part = input.聊天材料[0]
    return part.text.includes('拒') ? refusal : { text: '位置' + part.byteOffset + '〔1:1〕' }
  })
  const input = { directory, notesDirectory, onProgress: item => progress.push(item) }
  assert.equal(await generateLetter(first.ctx, input), '这是一封信。')
  const reads = first.calls.filter(call => call.label === '摘记').map(call => call.input.聊天材料[0])
  assert.deepEqual(reads.map(p => [...p.text].length), [4000, 2000, 1000, 1000, 500, 500, 2000])
  assert.deepEqual(reads.map(p => p.byteOffset), [0, 0, 0, 4000, 4000, 5500, 7000])
  const draft = first.calls.at(-1).input
  assert.deepEqual(draft.摘记, ['位置0〔1:1〕\n位置5500〔1:1〕\n位置7000〔1:1〕'])
  assert.doesNotMatch(JSON.stringify(draft), /拒|残缺|敏感/u)
  assert.equal(draft.未能读取的片段数, 1)
  assert.ok(draft.核对原文['1:1'].includes('🌟'))
  const reading = progress.filter(p => p.stage === 'reading').at(-1)
  assert.equal(reading.checked, 0)
  assert.deepEqual(reading.gaps, { batches: [1], total: 1, fragments: 1, characters: 500 })
  const files = await readdir(notesDirectory)
  assert.equal(files.filter(s => s.endsWith('.md')).length, 3)
  const logs = await readFile(join(notesDirectory, files.find(s => s.endsWith('.jsonl'))), 'utf8')
  assert.doesNotMatch(logs, /详情|残缺|🌟|甲/u)
  const entries = logs.trim().split('\n').map(JSON.parse)
  assert.equal(entries.filter(x => x.code === 'CONTENT_REFUSED' && x.phase === 'stream').length, 4)
  assert.equal(entries.filter(x => x.action === 'split').length, 3)
  assert.equal(entries.find(x => x.action === 'skip').batch, 'r1.1.2.1')
  const retry = scripted(256000, () => ({}))
  await generateLetter(retry.ctx, input)
  assert.deepEqual(retry.calls.map(x => x.label), ['写信'])
  assert.deepEqual(retry.calls[0].input, draft)
})

test('a refused 1000-character reading gets two attempts on new material, while 999 refused characters cannot produce a letter', async t => {
  const { directory, chats } = await makeExport(t, '人'.repeat(1000))
  const first = scripted(256000, (_, calls) => calls.length === 1 ? refusal : {})
  await generateLetter(first.ctx, { directory })
  assert.deepEqual(first.calls.map(x => x.input.聊天材料?.[0].text.length), [1000, 500, 500, undefined])
  assert.equal(first.calls.at(-1).input.未能读取的片段数, undefined)
  await writeFile(join(chats, '读书群.txt'), '人'.repeat(999))
  const second = scripted(256000, () => refusal)
  await assert.rejects(generateLetter(second.ctx, { directory }), /没有可用的摘记/u)
  assert.equal(second.calls.length, 1)
})

test('splitting a multi-file batch retains source numbers, line boundaries and dates without duplicating text', async t => {
  const { directory, chats } = await makeExport(t, '甲'.repeat(300))
  const content = '--- 2026-01-01 ---\n' + '乙'.repeat(280) + '\n' + '丙'.repeat(600)
  await writeFile(join(chats, '另一本.txt'), content)
  await writeFile(join(chats, '导出索引.txt'), '\n另一本.txt · 范围内本人 1 条 · 导出 1 条', { flag: 'a' })
  const run = scripted(256000, (_, calls) => calls.length === 1 ? refusal : {})
  await generateLetter(run.ctx, { directory })
  const pieces = run.calls.slice(1, 3).flatMap(call => call.input.聊天材料)
  assert.deepEqual(pieces.map(part => part.source), [1, 2, 2])
  assert.equal(pieces.map(part => part.text).join(''), '甲'.repeat(300) + content)
  assert.equal(pieces[2].firstLine, 3)
  assert.equal(pieces[2].previousDate, '2026-01-01')
  assert.equal(pieces[2].byteOffset, Buffer.byteLength(pieces[1].text))
})

test('transport errors, failed preparation and refusal to draft do not silently omit material', async t => {
  const { directory } = await makeExport(t, '片段'.repeat(800))
  const temporary = scripted(256000, (_, calls) => calls.length === 1
    ? { reason: { kind: 'error', failure: { code: 'TRANSPORT' } } } : {})
  await generateLetter(temporary.ctx, { directory })
  assert.deepEqual(temporary.calls.map(x => x.label), ['摘记', '摘记', '写信'])
  assert.deepEqual(temporary.calls[0].input, temporary.calls[1].input)
  const auth = scripted(256000, () => ({ reason: { kind: 'error', failure: { code: 'ACCOUNT_TOKEN_INVALID' } } }))
  await assert.rejects(generateLetter(auth.ctx, { directory }), /重新登录/u)
  assert.equal(auth.calls.length, 1)
  const unknown = scripted(256000, () => ({ reason: { kind: 'error', failure: { message: 'CONTENT_REFUSED' } } }))
  await assert.rejects(generateLetter(unknown.ctx, { directory }), /查看运行日志/u)
  assert.equal(unknown.calls.length, 1)
  const prepare = scripted(256000, () => ({}))
  prepare.ctx.llm.prepareCall = async () => { throw Object.assign(new Error(), { code: 'CONTENT_REFUSED' }) }
  await assert.rejects(generateLetter(prepare.ctx, { directory }), /准备模型/u)
  assert.equal(prepare.calls.length, 0)
  const final = scripted(256000, ({ label }) => label === '写信' ? refusal : {})
  await assert.rejects(generateLetter(final.ctx, { directory }), /写信.*拒绝/u)
  assert.equal(final.calls.length, 2)
})

test('omit an unsupported sentence locally and keep the personal invitation and verified paragraphs', async t => {
  const { directory } = await makeExport(t, '回家。\n')
  const letter = '# 收信人\n\n你好，\n\n去年你说“回家。”〔1:1〕\n\n还说“未核实的话”。\n\n愿你慢慢走。'
  const { ctx, calls } = scripted(256000, ({ label }) => {
    if (label === '摘记') return { text: '回家。〔1:1〕' }
    return { text: letter }
  })
  const result = await generateLetter(ctx, { directory, dateRange: '2025-02-01 至 2026-01-31' })
  assert.equal(result, letter.replace('〔1:1〕', '').replace('还说“未核实的话”。\n\n', ''))
  assert.equal(calls.length, 2)
  for (const call of calls.slice(1)) {
    assert.match(call.opts.system, /^2026年快要结束了，请给我写一封信吧。/u)
    assert.match(call.opts.system, /至于写什么、怎么写、写多长，都由你决定。/u)
    assert.doesNotMatch(call.opts.system, /简短|短信/u)
  }
  assert.match(calls[1].opts.system, /别替任何一方裁判/u)
})

test('a token-limit recovery retains the requested year, tone, and freedom to choose length', async t => {
  const { directory } = await makeExport(t, '寒假。')
  const { ctx, calls } = scripted(8192, (_, list) => list.length === 2
    ? { reason: { kind: 'max-tokens' }, text: '半份草稿' } : { text: '写完的信。' })
  assert.equal(await generateLetter(ctx, { directory, dateRange: '2024-01-01 至 2024-12-31' }), '写完的信。')
  assert.equal(calls.length, 3)
  assert.ok(calls.slice(1).every(c => c.opts.system.startsWith('2024年快要结束了') &&
    c.opts.system.includes('至于写什么、怎么写、写多长，都由你决定。') && !c.opts.system.includes('简短')))
})


test('the workflow compares months, saves selected material and writes from it without a second request', async t => {
  const { directory, chats } = await makeExport(t, [
    '会话 · 群聊 · 读书群', '本人：我自己', '--- 2026-01-01 ---',
    '我自己 01:02:03:', '我想把旧书修好。', '', '小林 01:03:00:', '那我去拿浆糊。', '> 我自己：我想把旧书修好。',
    '--- 中间有未导出的消息 · 以下为本人发言窗口 ---', '--- 2026-08-07 ---',
    '我自己 10:12:00:', '旧书已经在架子上了。', '', '--- 2026-12-24 ---',
    '我自己 21:09:08:', '又收到一本旧书，两个人总算都学会了。'
  ].join('\r\n'))
  const notesDirectory = join(directory, '快速版', '阅读笔记')
  const progress = []
  let snapshot
  const { ctx, calls } = scripted(256000, ({ label, input, opts }) => {
    if (label === '写信') {
      assert.ok(snapshot, '发起写信前应等材料保存完成')
      assert.deepEqual(input.核对原文, snapshot.evidence)
      assert.deepEqual(input.摘记, snapshot.notes)
      return { text: '你曾说“我想把旧书修好。”〔1:4〕' }
    }
    if (label === '摘记') {
      assert.match(input.聊天材料[0].text, /〔1:4〕我自己 01:02:03:/u)
      return { text: '元旦，想修旧书〔1:4〕\n回查词：旧书' }
    }
    if (input.取材任务.startsWith('跨月')) {
      assert.match(JSON.stringify(input.摘记), /2026-01-01[\s\S]+2026-08-07[\s\S]+2026-12-24/u)
      return { text: '从修一本书到两个人都会修〔1:4〕〔1:16〕' }
    }
    if (input.取材任务 === '确定写信材料') {
      assert.ok(input.摘记.some(item => item.includes('到两个人都会修')))
      assert.match(opts.system, /主线/u)
      return { text: '## 两个人的旧书\n年初〔1:4〕，年末〔1:16〕。' }
    }
    return { text: '一月有朋友帮忙〔1:7〕' }
  })
  const input = { directory, notesDirectory, onProgress: e => progress.push(e) }
  const letter = await generateLetter(ctx, {
    ...input,
    onMaterials: async materials => {
      assert.ok(!calls.some(c => c.label === '写信'))
      assert.ok(progress.some(e => e.stage === 'researching' && e.total > 0 && e.checked === e.total))
      assert.ok(!progress.some(e => e.stage === 'writing'))
      assert.match(materials.evidence['1:4'], /小林[\s\S]*浆糊/u)
      assert.doesNotMatch(materials.evidence['1:4'], /架子上/u)
      assert.match(materials.evidence['1:16'], /都学会了/u)
      const candidates = JSON.parse(await readFile(join(notesDirectory, '候选原话.json'), 'utf8'))
      assert.ok(candidates.some(x => x.line === 12 && x.text.includes('架子')))
      snapshot = materials
    },
  })
  assert.equal(letter, '你曾说“我想把旧书修好。”')
  assert.ok(progress.some(e => e.stage === 'writing' && e.checked === e.total))
  assert.equal(calls.filter(c => c.label === '写信').length, 1)
  const before = calls.length
  await writeFile(join(chats, '读书群.txt'), '恢复写信后不应重读此内容')
  assert.equal(await generateLetter(ctx, { ...input, savedMaterials: snapshot }), letter)
  assert.equal(calls.length, before + 1)
  assert.ok(calls.every(c => c.size <= 76800 && c.opts.reasoningEffort === 'high'))
  const { readingIndex } = await import('../dist/reading-index.js')
  assert.match(await readingIndex(join(directory, '快速版')), /阅读笔记\//u)
})

test('an unmarked first reading still gets an independent pass, linked excerpts and no made-up positions', async t => {
  const { directory } = await makeExport(t, '--- 2026-08-01 ---\n本人 01:01:01:\n我小时候想去的地方，后来终于去了。')
  const { ctx, calls } = scripted(8192, ({ input, label }) => ({
    text: label === '写信' ? '写完了。' : input.取材任务 === '确定写信材料' ? '后来终于去了〔99:1〕' : '今天出门了',
  }))
  let snapshot
  const result = await generateLetter(ctx, { directory, onMaterials: async materials => { snapshot = materials } })
  assert.equal(result, '写完了。')
  assert.deepEqual(snapshot.notes, ['后来终于去了'])
  assert.match(snapshot.evidence['1:2'], /我小时候/u)
  assert.ok(calls.some(c => c.input.取材任务?.startsWith('回查') && c.input.摘记[0].includes('〔1:2〕')))
  assert.ok(calls.every(c => c.size <= 2457))
})

test('a large, fully structured export uses bounded selection and cached inquiry passes', async t => {
  const { directory } = await makeExport(t, Array.from({length: 12}, (_, month) =>
    '--- 2026-' + String(month + 1).padStart(2, '0') + '-02 ---\n' +
      Array.from({length: 12}, (_, i) => '本人 11:22:' + String(i).padStart(2, '0') + ':\n' +
       '我原本想去那里。天气🌷\n' + '很久以前的一件小事。'.repeat(12)).join('\n')).join('\n'))
  const notesDirectory = join(directory, '快速版', '阅读笔记')
  const { calls, ctx } = scripted(8192, ({ input, label }) => {
    if (label === '写信') return { text: '写完了。' }
    if (input.取材任务 === '提名整段') return { text: '【候选1】' }
    if (input.取材任务 === '确定写信材料') return { text: '一年里几次提起。〔1:2〕' }
    return { text: '保留这句话〔1:2〕\n' + '一句具体的想法'.repeat(26) }
  })
  const snapshots = []
  const input = { directory, notesDirectory, onMaterials: async materials => { snapshots.push(materials) } }
  assert.equal(await generateLetter(ctx, input), '写完了。')
  assert.ok(calls.some(x => x.input.取材任务 === '提名整段'))
  assert.ok(calls.some(x => x.input.取材任务 === '确定写信材料'))
  assert.equal(snapshots.length, 1)
  assert.ok(snapshots[0].evidence['1:2'])
  const ballots = calls.filter(x => x.input.取材任务 === '提名整段').map(x => JSON.stringify(x.input))
  assert.equal(new Set(ballots).size, ballots.length)
  const count = calls.length
  assert.equal(await generateLetter(ctx, input), '写完了。')
  assert.deepEqual(calls.slice(count).map(c => c.label), ['写信'])
  assert.equal(snapshots.length, 2)
  assert.deepEqual(snapshots[1].notes, snapshots[0].notes)
  assert.notEqual(snapshots[1].id, snapshots[0].id)
  assert.ok(calls.every(c => c.size <= 2457))
})

test('a nearby reply or an embedded quote cannot verify an attribution to the focal message', async t => {
  const { directory } = await makeExport(t, '--- 2026-01-01 ---\n本人 01:02:03:\n我想把旧书修好。')
  const evidence = { '1:2': [
    '读书群.txt · 线索〔1:2〕', '〔1:2〕2026-01-01 01:02:03 本人（本人）', '我想把旧书修好。',
    '> 引用（不属发言正文）小林：带把剪刀。', '〔1:5〕2026-01-01 01:03:33 小林', '那我去拿浆糊。',
  ].join('\n') }
  const savedMaterials = { id: 'sample', notes: ['修旧书'], evidence }
  for (const phrase of ['带把剪刀。', '那我去拿浆糊。']) {
    const { ctx, calls } = scripted(8192, () => ({
      text: '你说“' + phrase + '”〔1:2〕。小林说“那我去拿浆糊。”〔1:5〕'
    }))
    const text = await generateLetter(ctx, { directory, savedMaterials })
    assert.equal(text, '小林说“那我去拿浆糊。”')
    assert.equal(calls.length, 1)
  }
})

test('resuming from saved materials can finish with several bad quotations and records only counts', async t => {
  const { directory } = await makeExport(t, '春天见。')
  const notesDirectory = join(directory, '快速版', '阅读笔记')
  const savedMaterials = { id: 'example', notes: ['约好春天再见。'], evidence: { '1:1': '春天见。' } }
  const draft = ['朋友：', '那天你说“春天见。”〔1:1〕', '那天你还说“私密样本”。还记得那棵树吗？',
    '有人说“没出现过”〔1:1〕。', '你曾说“完全不对”〔1:9〕。', '还有“最后一句”。愿你安好。'].join('\n\n')
  const { ctx, calls } = scripted(256000, () => ({ text: draft }))
  const text = await generateLetter(ctx, { directory, notesDirectory, savedMaterials })
  assert.equal(calls.length, 1)
  assert.equal(text, '朋友：\n\n那天你说“春天见。”\n\n还记得那棵树吗？\n\n愿你安好。')
  const log = (await readdir(notesDirectory)).find(file => file.startsWith('写信-'))
  const contents = await readFile(join(notesDirectory, log), 'utf8')
  assert.doesNotMatch(contents, /私密样本|春天见|没出现过|那棵树/u)
  const last = JSON.parse(contents.trim().split('\n').at(-1))
  assert.equal(last.action, 'verify_quotes')
  assert.equal(last.checked, 5)
  assert.equal(last.missingSource, 1)
  assert.equal(last.unmatched, 3)
  assert.equal(last.removedSentences, 4)
  assert.equal(last.outcome, 'ready')
})

test('an entirely unverifiable rewrite stops once instead of publishing an empty letter', async t => {
  const { directory } = await makeExport(t, '春天见。')
  const savedMaterials = { id: 'example', notes: ['小树'], evidence: {} }
  const { ctx, calls } = scripted(256000, () => ({ text: '小树：\n\n你说“一个编造的引文”。' }))
  await assert.rejects(generateLetter(ctx, { directory, savedMaterials }), /未得到可用的来信正文/u)
  assert.equal(calls.length, 2)
  assert.match(calls[1].opts.system, /全篇用自己的话转述/u)
  assert.doesNotMatch(JSON.stringify(calls[1].input), /编造的引文/u)
})
