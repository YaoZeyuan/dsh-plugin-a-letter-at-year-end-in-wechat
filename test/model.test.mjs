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
  assert.ok(calls.every(c => c.opts.reasoningEffort === (c.label === '写信' ? 'high' : 'off')))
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

test('a merge that alternates between two sizes stops after one failed compression', async t => {
  const { directory } = await makeExport(t, '短句')
  const { ctx, calls } = scripted(8192, ({ label, opts }) => ({
    text: label === '摘记' || opts.system.includes('三分之一') ? '甲'.repeat(2000) : '乙'.repeat(2100),
  }))
  const signal = AbortSignal.timeout(5000)
  await assert.rejects(generateLetter(ctx, { directory, signal }), /过长/u)
  assert.equal(calls.length, 3)
})

test('unsupported quotations are replaced with a single bounded paraphrase pass', async t => {
  const { directory } = await makeExport(t, '第一行')
  const { ctx, calls } = scripted(8192, ({ label, opts }) => {
    if (label === '摘记') return { text: '已阅读〔1:1〕' }
    if (opts.system.includes('转述内容')) return { text: '简短的一封信。' }
    return { text: '你说“没有出现的原文。”〔1:1〕' }
  })
  assert.equal(await generateLetter(ctx, { directory }), '简短的一封信。')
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

test('only an explicit reading refusal can omit material, never a transport error, failed preparation or refusal to draft', async t => {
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
