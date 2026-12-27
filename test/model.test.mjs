import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { inputSize, inputBudget } from '../dist/workflow-model.js'
import { generateLetter, quickCapability, QuickUnavailableError } from '../dist/model.js'

const directFile = '01-对话-同行者.txt'
const groupFile = '02-群聊-读书群.txt'
const dateRange = '2026-01-01 至 2026-12-31'
const recipient = '合成账号'
const draft = '朋友：\n\n记得你在春天提起了那盆花。'
const editor = '可以把花的细节再说两句。'
const reader = '两个人的说法都可以留下。'
const finalLetter = '朋友：\n\n窗台上的花开了，我想起你。'
const domainTopic = {
  name: '窗台的花',
  observation: '他在两个会话中都说起过茉莉花。',
  reason: '想知道日常的小事给他带来的变化。',
  questions: ['他什么时候开始种花？', '入秋以后有什么不同？'],
  originalKeywords: ['茉莉花', '窗台', '植物'],
  extendedKeywords: ['盆栽', '枝叶'],
}

function scripted(max = 256000, respond = () => undefined) {
  const calls = []
  const ctx = {
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'fixture', model: 'scripted', reasoningEffort: 'high' }),
    },
    llm: {
      async resolveModelInfo() {
        return {
          defaultMaxTokens: max, context: { contextWindow: 1_048_576 },
          reasoning: { efforts: [{ id: 'high' }] },
        }
      },
      async *stream(options) {
        assert.equal(options.provider, 'fixture')
        assert.equal(options.model, 'scripted')
        assert.equal(options.tools, undefined)
        const [header, raw] = options.messages[0].content[0].text.split('\n')
        const input = JSON.parse(raw)
        const call = {
          header, input, step: input.步骤, opts: options,
          size: inputSize({ system: options.system, messages: options.messages }),
        }
        calls.push(call)
        const result = await respond(call, calls)
        const fallbacks = {
          1: '对话笔记。',
          2: '群聊笔记。',
          3: '{"topics":[]}',
          4: '专题笔记。',
          5: JSON.stringify({ selections: [{ candidateIds: [input.候选?.[0]?.candidateId], reason: '留下这段回忆。' }] }),
          6: '按前几位读者的理解，从一件小事写起。',
          7: draft,
          8: editor,
          9: reader,
          10: finalLetter,
        }
        const output = result?.text ?? fallbacks[call.step]
        assert.equal(typeof output, 'string')
        if (output) yield { type: 'text-delta', index: 0, text: output }
        yield { type: 'usage', usage: { inputTokens: 50, outputTokens: 12 } }
        yield { type: 'finish', reason: result?.reason ?? { kind: 'stop' } }
      },
    },
  }
  return { ctx, calls }
}

async function makeExport(t, input) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'letter-model-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const chats = join(directory, '聊天记录')
  await mkdir(chats)
  const entries = typeof input === 'string' ? { [directFile]: input } : input
  await Promise.all(Object.entries(entries).map(([name, content]) => writeFile(join(chats, name), content)))
  await writeFile(join(chats, '03-群聊-未选中.txt'), '未选中文件禁止提交。')
  await writeFile(join(directory, '另一个任务.txt'), '任务目录外的文本禁止提交。')
  await writeFile(join(chats, '导出索引.txt'), [
    '岁末来信 · 聊天文本导出',
    ...Object.keys(entries).map(name => name + ' · 范围内本人 20 条 · 导出 30 条'),
    '略过群.txt · 范围内本人 4 条 · 略过：所选时段没有可确认的本人发言',
  ].join('\n'))
  return { directory, chats }
}

function reading(calls) {
  return calls.filter(call => call.step === 1 || call.step === 2)
}

function indexedChat(day, sender, body) {
  return '本人：' + recipient + '\n--- ' + day + ' ---\n' + sender + ' 12:34:56:\n' + body + '\n'
}

async function reviewData() {
  const html = await readFile(new URL('../plan/任务2-写信模式/快速模式写信提示词评审.html', import.meta.url), 'utf8')
  return JSON.parse(html.match(/<script id="data" type="application\/json">([\s\S]*?)<\/script>/u)[1])
}

function approvedPrompt(review, step, fields = {}) {
  const approved = review.parts[step - 1]
  const source = approved.prompt + (approved.standalone ? '' : '\n\n' + review.common)
  return source.replace(/\{\{([^{}]+)\}\}/gu, (_, key) => {
    assert.ok(Object.hasOwn(fields, key), 'The test must supply the placeholder ' + key)
    return fields[key]
  })
}

test('the review workflow uses the approved prompts, finds topic context once and passes both reviews into the revision', { timeout: 12000 }, async t => {
  const { directory } = await makeExport(t, {
    [directFile]: indexedChat('2026-04-20', recipient, '我在窗台种了一盆茉莉花。')
      + '同行者 12:35:00:\n我来教你怎么养植物。\n',
    [groupFile]: indexedChat('2026-10-08', recipient, '茉莉花入秋还在开，谢谢大家。'),
  })
  const review = await reviewData()
  const progress = []
  const reviewsStarted = []
  let startRevision
  const bothReviewing = new Promise(resolve => { startRevision = resolve })
  const { ctx, calls } = scripted(256000, async ({ step }) => {
    if (step === 3) return { text: JSON.stringify({ topics: [domainTopic] }) }
    if (step === 8 || step === 9) {
      reviewsStarted.push(step)
      if (reviewsStarted.length === 2) startRevision()
      await bothReviewing
    }
  })
  const result = await generateLetter(ctx, { directory, recipient, dateRange, onProgress: p => progress.push(p) })
  assert.equal(result, finalLetter)
  assert.deepEqual(calls.map(c => c.step).sort((a,b) => a-b), [1, 2, 3, 4, 6, 7, 8, 9, 10])
  assert.deepEqual(reviewsStarted.sort(), [8, 9])
  const byStep = new Map(calls.map(call => [call.step, call]))
  const specify = { 本人昵称: recipient }
  const input1 = byStep.get(1).input
  const input2 = byStep.get(2).input
  assert.equal(input1.对象, recipient)
  assert.equal(input1.资料日期, dateRange)
  const privatePrompt = byStep.get(1).opts.system
  assert.doesNotMatch(privatePrompt, /按月列出|每个月的不同日子/u)
  assert.match(privatePrompt, /三到五件事/u)
  assert.match(privatePrompt, /两个人当时的原话/u)
  assert.match(privatePrompt, /至少留一半篇幅/u)
  assert.match(input1.时间范围, /2026-04-20/u)
  assert.match(input2.时间范围, /2026-10-08/u)
  assert.deepEqual(input1.聊天材料.map(part => part.file), [directFile])
  assert.deepEqual(input2.聊天材料.map(part => part.file), [groupFile])
  assert.equal(byStep.get(1).opts.system,
    approvedPrompt(review, 1, { ...specify, 对方昵称: '同行者', 时间范围: input1.时间范围 }))
  assert.equal(byStep.get(2).opts.system,
    approvedPrompt(review, 2, { ...specify, 群聊名称: '读书群', 时间范围: input2.时间范围 }))
  assert.equal(byStep.get(3).opts.system,
    approvedPrompt(review, 3, { ...specify, 时间范围: dateRange }))
  assert.equal(byStep.get(4).opts.system, approvedPrompt(review, 4, {
    ...specify, 时间范围: dateRange,
    专题名称: domainTopic.name, 已有观察: domainTopic.observation,
    追问原因: domainTopic.reason, 待解问题: domainTopic.questions.map((value, i) => (i + 1) + '. ' + value).join('\n'),
  }))
  const invitation = (await readFile(new URL('../src/letter-prompt.md', import.meta.url), 'utf8'))
    .trim().replace(/\r\n/gu, '\n').replace('{{year}}', '2026')
  assert.equal(review.invitation.replace('{{year}}', '2026'), invitation)
  for (const step of [6, 7, 8, 9, 10]) {
    assert.equal(byStep.get(step).opts.system, approvedPrompt(review, step, { 邀请: invitation }))
  }
  assert.ok(byStep.get(7).opts.system.includes('最后再回顾下他向你发出的请求：\n\n' + invitation + '\n\n他愿意读一封'))
  assert.ok(byStep.get(10).opts.system.includes('最后再回顾下他向你发出的请求：\n\n' + invitation + '\n\n给他一封'))

  for (const step of [7, 8, 10]) assert.match(byStep.get(step).opts.system, /2000–4000 字/u)
  assert.deepEqual(byStep.get(3).input.阅读备忘录.map(note => note.备忘录), ['对话笔记。', '群聊笔记。'])
  assert.match(byStep.get(4).input.原文.join('\n'), /窗台种了一盆茉莉花/u)
  assert.match(byStep.get(4).input.原文.join('\n'), /我来教你/u)
  const material = byStep.get(7).input
  assert.match(JSON.stringify(material.阅读材料), /对话笔记.*群聊笔记.*专题笔记/u)
  assert.equal(byStep.get(6).input.邀请, invitation)
  assert.equal(material.邀请, invitation)
  assert.doesNotMatch(JSON.stringify(material), /从一件小事写起/u)
  assert.equal(byStep.get(8).input.邀请, invitation)
  assert.equal(byStep.get(9).input.邀请, invitation)
  assert.equal(byStep.get(10).input.邀请, invitation)
  assert.deepEqual(byStep.get(10).input.阅读材料, material.阅读材料)
  assert.deepEqual(byStep.get(9).input.阅读材料, material.阅读材料)
  assert.equal(byStep.get(8).input.初稿, draft)
  assert.equal(byStep.get(9).input.初稿, draft)
  assert.equal(byStep.get(10).input.初稿, draft)
  assert.equal(byStep.get(10).input.编辑意见, editor)
  assert.equal(byStep.get(10).input.读者提醒, reader)
  const all = JSON.stringify(calls.map(({ input }) => input))
  assert.doesNotMatch(all, /未选中文件|任务目录外的文本|核对原文|sourceId|readMore/u)
  assert.ok(progress.some(p => p.stage === 'reading'))
  assert.ok(progress.some(p => p.stage === 'researching'))
})

test('a missing topic falls through to annual selection, keeping every Markdown note under budget', async t => {
  const { directory } = await makeExport(t, indexedChat('2025-01-08', recipient, '散步。'))
  const { ctx, calls } = scripted(256000, ({ step }) => (
    step === 3 ? { text: JSON.stringify({ topics: [domainTopic] }) } : undefined
  ))
  const result = await generateLetter(ctx, { directory, recipient, dateRange: '2024-12-27 至 2025-12-26' })
  assert.equal(result, finalLetter)
  assert.deepEqual(calls.map(c => c.step).sort((a,b) => a-b), [1, 3, 6, 7, 8, 9, 10])
  const draftRequest = calls.find(c => c.step === 7)
  assert.match(JSON.stringify(draftRequest.input.阅读材料), /对话笔记/u)
  for (const step of [7, 10]) {
    assert.match(calls.find(c => c.step === step).opts.system, /2025年快要结束了，请给我写一封信吧。/u)
  }
})

test('the workflow preserves the approved request for structured output and repairs invalid theme output once', async t => {
  const { directory } = await makeExport(t, indexedChat('2026-01-08', recipient, '我种了一盆茉莉花。'))
  const { ctx, calls } = scripted(256000, ({ step }, history) => {
    if (step === 3 && history.filter(call => call.step === 3).length === 1) return { text: '这是非 JSON 回复。' }
    if (step === 3) return { text: JSON.stringify({ topics: [domainTopic] }) }
  })
  await generateLetter(ctx, { directory, recipient, dateRange })
  const requests = calls.filter(call => call.step === 3)
  assert.equal(requests.length, 2)
  assert.equal(requests[0].opts.system, requests[1].opts.system)
  assert.ok(calls.some(call => call.step === 4))
})

test('over-budget reading notes use the JSON selection step with temporary IDs before being passed to the writer', async t => {
  const { directory } = await makeExport(t, '甲乙丙\n'.repeat(2200))
  const { ctx, calls } = scripted(16000, ({ step, input }) => {
    if (step === 1) return { text: ['完整段落甲。', '完整段落乙。', '完整段落丙。'].map(x => x.repeat(125)).join('\n\n') }
    if (step === 5) {
      assert.ok(input.最多保留 > 0)
      assert.ok(input.候选.every(candidate => typeof candidate.candidateId === 'string' && candidate.笔记))
      return { text: JSON.stringify({ selections: [{ candidateIds: [input.候选[0].candidateId], reason: '留下了完整场景。' }] }) }
    }
  })
  await generateLetter(ctx, { directory, recipient, dateRange })
  const selection = calls.filter(call => call.step === 5)
  assert.ok(selection.length > 0)
  const { input } = calls.find(call => call.step === 7)
  assert.match(JSON.stringify(input.阅读材料), /完整段落/u)
  const review = await reviewData()
  for (const call of selection) assert.equal(call.opts.system, approvedPrompt(review, 5))
  assert.ok(calls.every(call => call.size <= 4800))
})

test('paths outside this task never reach the model', async t => {
  const { directory, chats } = await makeExport(t, '聊天内容。')
  await writeFile(join(chats, '导出索引.txt'), '../另一个任务.txt · 范围内本人 1 条 · 导出 1 条')
  const { ctx, calls } = scripted()
  await assert.rejects(generateLetter(ctx, { directory, recipient, dateRange }), /无效的文件名/u)
  assert.equal(calls.length, 0)
})

test('only an eligible DSH output maximum enables quick mode', async () => {
  for (const limit of [null, 0, -1, 0.2, NaN, Infinity, '256000']) {
    const { ctx, calls } = scripted(limit)
    assert.equal((await quickCapability(ctx)).available, false)
    await assert.rejects(generateLetter(ctx, { directory: 'unread' }), QuickUnavailableError)
    assert.equal(calls.length, 0)
  }
  const { ctx } = scripted()
  delete ctx.llm.resolveModelInfo
  assert.equal((await quickCapability(ctx)).available, false)
  ctx.llm.prepareCall = async route => ({ config: { ...route, maxTokens: 256000 } })
  assert.equal((await quickCapability(ctx)).available, true)
})

test('reading fits multiple months from one conversation in one call without mixing conversations', async t => {
  const group = indexedChat('2026-01-02', recipient, '年初定下了读书目标。')
    + '--- 2026-03-15 ---\n群友 12:35:00:\n三月读完了第一本。\n'
    + '--- 2026-12-27 ---\n合成账号 12:36:00:\n冬天读完了最后一本。\n'
  const direct = indexedChat('2026-12-27', recipient, '这是一段单独的对话。')
  const { directory } = await makeExport(t, { [groupFile]: group, [directFile]: direct })
  const { ctx, calls } = scripted()

  // Older exports can have dated messages without a global date header.
  await generateLetter(ctx, { directory, recipient })

  const reads = reading(calls)
  assert.equal(reads.length, 2)
  const groupRead = reads.find(call => call.step === 2)
  const directRead = reads.find(call => call.step === 1)
  assert.equal(groupRead.input.时间范围, '2026-01-02 至 2026-12-27')
  assert.equal(calls.find(call => call.step === 7).input.资料日期, '2026-01-02 至 2026-12-27')
  assert.match(groupRead.opts.system, /2026-01-02 至 2026-12-27/u)
  assert.deepEqual(groupRead.input.聊天材料.map(part => part.text), [group])
  assert.deepEqual(directRead.input.聊天材料.map(part => part.text), [direct])
  assert.ok(reads.every(call => call.size <= inputBudget(256000)))
})

test('serialized prompt and escaped bytes fit the model budget and preserve the full UTF-8 transcript', async t => {
  assert.equal(inputBudget(256000, 1048576), 76800)
  assert.equal(inputBudget(8192), 2457)
  assert.equal(inputBudget(256000, 8192), 2457)
  const input = '--- 2026-02-10 ---\r\n' + '晚安🌙"\\\t\u0001'.repeat(9800) + '\r\n--- 2026-03-01 ---\r\n隔月消息。'
  const { directory } = await makeExport(t, input)
  const { ctx, calls } = scripted()
  await generateLetter(ctx, { directory, recipient, dateRange })
  assert.ok(reading(calls).length > 1)
  assert.ok(calls.every(c => c.size <= 76800 && c.opts.maxTokens === undefined))
  assert.ok(calls.every(c => c.opts.reasoningEffort === 'high'))
  const parts = reading(calls).flatMap(x => x.input.聊天材料).sort((a, b) => a.byteOffset - b.byteOffset)
  assert.equal(parts.map(x => x.text).join(''), input)
  assert.equal(reading(calls).find(c => c.input.聊天材料.some(p => p.text.includes('隔月消息。'))).input.时间范围,
    '2026-02-10 至 2026-03-01')
})

test('32 workers refill free slots and keep notes in source order', { timeout: 12000 }, async t => {
  const names = Array.from({length: 33}, (_, i) => String(i + 1).padStart(2, '0') + '-群聊-读书群' + (i + 1) + '.txt')
  const { directory } = await makeExport(t, Object.fromEntries(names.map(name => [name, '春日晴。'])))
  let unblock
  const waitFor33 = new Promise(resolve => { unblock = resolve })
  let active = 0, peak = 0, firstFinished = false, reached33 = false, count = 0
  const { ctx, calls } = scripted(256000, async ({ step, input }) => {
    if (step !== 2) return
    active++
    peak = Math.max(peak, active)
    const request = ++count
    if (request === 33) {
      reached33 = !firstFinished
      unblock()
    }
    if (request < 32) await waitFor33
    if (request === 1) firstFinished = true
    active--
    return { text: input.聊天材料[0].file }
  })
  await generateLetter(ctx, { directory, recipient, dateRange, signal: AbortSignal.timeout(8_000) })
  assert.equal(peak, 32)
  assert.ok(reached33)
  assert.deepEqual(calls.find(c => c.step === 3).input.阅读备忘录.map(note => note.备忘录), names)
})

test('model failures preserve complete outputs for retry and diagnostic logs omit private text', async t => {
  const { directory, chats } = await makeExport(t, '隐私合成文本甲乙')
  const notesDirectory = join(directory, '快速版', '阅读笔记')
  const input = { directory, recipient, dateRange, notesDirectory }
  const first = scripted(256000, ({ step }) => {
    if (step === 1) return { text: '完整笔记。'.repeat(3050) }
    if (step === 10) return { reason: { kind: 'max-tokens' }, text: '不要缓存的残稿' }
  })
  await assert.rejects(generateLetter(first.ctx, input))
  assert.equal(reading(first.calls).length, 1)
  assert.ok(first.calls.some(c => c.step === 10))
  assert.ok(first.calls.filter(c => c.step === 10).every(c => c.opts.system === first.calls.at(-1).opts.system))
  const second = scripted(256000, ({ step }) => step === 1 ? { text: '完整笔记。'.repeat(3050) } : undefined)
  assert.equal(await generateLetter(second.ctx, input), finalLetter)
  assert.deepEqual(second.calls.map(c => c.step), [10])
  const files = await readdir(notesDirectory)
  const journals = await Promise.all(files.filter(name => name.endsWith('.jsonl')).map(name => readFile(join(notesDirectory, name), 'utf8')))
  assert.doesNotMatch(journals.join(''), /隐私合成文本|完整笔记|不要缓存的残稿/u)
  assert.match(journals.join(''), /"outcome":"cached"/u)
  assert.match(journals.join(''), /"outputTokens":12/u)
  const newContent = '后来修改过的材料。'
  await writeFile(join(chats, directFile), newContent)
  const third = scripted()
  await generateLetter(third.ctx, input)
  assert.equal(reading(third.calls).length, 1)
  assert.equal(reading(third.calls)[0].input.聊天材料[0].text, newContent)
})

test('an invalid final body cannot be cached or published', async t => {
  const { directory } = await makeExport(t, '春日晴。')
  const notesDirectory = join(directory, '快速版', '阅读笔记')
  const input = { directory, notesDirectory, recipient, dateRange }
  const first = scripted(256000, ({ step }) => step === 10 ? { text: '# 没有正文' } : undefined)
  await assert.rejects(generateLetter(first.ctx, input))
  const second = scripted()
  assert.equal(await generateLetter(second.ctx, input), finalLetter)
  assert.deepEqual(second.calls.map(c => c.step), [10])
})

test('a rate limit retries the same prompt and a quota failure stops before more requests', async t => {
  const { directory } = await makeExport(t, '春日晴。')
  const input = { directory, recipient, dateRange }
  const rate = scripted(256000, (_, calls) => calls.length === 1
    ? { reason: { kind: 'error', failure: { code: 'RATE_LIMIT', providerRetryAfterMs: 15 } } } : undefined)
  await generateLetter(rate.ctx, input)
  assert.equal(rate.calls[0].opts.system, rate.calls[1].opts.system)
  assert.deepEqual(rate.calls[0].input, rate.calls[1].input)
  const quota = scripted(256000, () => ({ reason: { kind: 'error', failure: { code: 'QUOTA' } } }))
  await assert.rejects(generateLetter(quota.ctx, input), /额度不足/u)
  assert.equal(quota.calls.length, 1)
})

test('cancelled capability lookup and streaming stop even when the model does not cooperate', async t => {
  const lookup = scripted()
  lookup.ctx.llm.resolveModelInfo = () => new Promise(() => {})
  const capability = new AbortController()
  const pending = quickCapability(lookup.ctx, capability.signal)
  capability.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  const { directory } = await makeExport(t, '春日晴。')
  const controller = new AbortController()
  const cancelled = scripted(256000, () => { controller.abort() })
  await assert.rejects(generateLetter(cancelled.ctx, { directory, signal: controller.signal }), { name: 'AbortError' })
  assert.equal(cancelled.calls.length, 1)
})

test('prepared routes keep actual requests within the lower effective budget', async t => {
  const { directory } = await makeExport(t, '片'.repeat(3900))
  const { ctx, calls } = scripted(256000)
  ctx.llm.prepareCall = async route => ({ config: { ...route, maxTokens: 12000 }, stream: ctx.llm.stream })
  assert.equal(await generateLetter(ctx, { directory, recipient, dateRange }), finalLetter)
  assert.ok(reading(calls).length > 1)
  assert.ok(calls.every(call => call.opts.maxTokens === 12000 && call.size <= 3600))
})

test('a slow reading gets three identical timeouts, preserves other notes and never uses the incomplete output', async t => {
  const names = ['01-对话-第一份.txt', '02-对话-第二份.txt']
  const { directory } = await makeExport(t, { [names[0]]: '超时范围', [names[1]]: '正常材料' })
  const progress = []
  const { ctx, calls } = scripted(256000, ({ input }) => (
    input.聊天材料?.[0]?.file === names[0]
      ? { reason: { kind: 'error', failure: { code: 'TIMEOUT' } }, text: '到超时时还没写完的回复' }
      : undefined
  ))
  await generateLetter(ctx, { directory, recipient, dateRange, onProgress: item => progress.push(item) })
  const attempts = reading(calls).filter(c => c.input.聊天材料[0].file === names[0])
  assert.equal(attempts.length, 3)
  assert.ok(attempts.every(c => c.opts.system === attempts[0].opts.system))
  assert.ok(attempts.every(c => JSON.stringify(c.input) === JSON.stringify(attempts[0].input)))
  assert.equal(progress.filter(item => item.stage === 'reading').at(-1).gaps.timeoutFragments, 1)
  const writer = calls.find(c => c.step === 7).input
  assert.doesNotMatch(JSON.stringify(writer), /超时范围|还没写完的回复/u)
  assert.match(JSON.stringify(writer), /对话笔记。/u)
})

test('refused reading batches split on Unicode boundaries, reuse the prompt and exclude skipped bytes', async t => {
  const { directory } = await makeExport(t, '🌟'.repeat(1000) + '拒' + '甲'.repeat(2999))
  const notesDirectory = join(directory, '快速版', '阅读笔记')
  const progress = []
  const { ctx, calls } = scripted(256000, ({ input }) => {
    const part = input.聊天材料?.[0]
    if (!part) return
    return part.text.includes('拒')
      ? { reason: { kind: 'error', failure: { code: 'CONTENT_REFUSED' } }, text: '拒绝前的残缺回复' }
      : { text: '位置' + part.byteOffset }
  })
  await generateLetter(ctx, { directory, recipient, dateRange, notesDirectory, onProgress: item => progress.push(item) })
  const reads = reading(calls).map(c => c.input.聊天材料[0])
  assert.deepEqual(reads.map(p => [...p.text].length), [4000, 2000, 1000, 1000, 500, 500, 2000])
  assert.deepEqual(reads.map(p => p.byteOffset), [0, 0, 0, 4000, 4000, 5500, 7000])
  assert.ok(reading(calls).every(c => c.opts.system === calls[0].opts.system))
  const writer = calls.find(c => c.step === 7).input
  assert.match(JSON.stringify(writer.阅读材料), /位置0.*位置5500.*位置7000/u)
  assert.doesNotMatch(JSON.stringify(writer), /残缺回复|🌟/u)
  assert.equal(progress.filter(p => p.stage === 'reading').at(-1).gaps.characters, 500)
})

test('split notes and the conversation review reflect their own spans and remain reusable', async t => {
  const line = day => '--- ' + day + ' ---\n' + recipient + ' 12:34:56:\n' + '花开了。'.repeat(145) + '\n'
  const { directory } = await makeExport(t, line('2026-03-01') + line('2026-08-09'))
  const notesDirectory = join(directory, '快速版', '阅读笔记')
  const { ctx, calls } = scripted(256000, ({ step, input }) => {
    if (step === 1 && input.时间范围.includes(' 至 ')) return {
      reason: { kind: 'error', failure: { code: 'CONTENT_REFUSED' } }, text: '',
    }
  })
  const args = { directory, notesDirectory, recipient, dateRange }
  await generateLetter(ctx, args)
  const files = await readdir(notesDirectory)
  for (const prefix of ['01-对话细读-同行者-2026-03-01~2026-08-09-拒答-r1-',
    '01-对话细读-同行者-2026-03-01-r1.1-', '01-对话细读-同行者-2026-08-09-r1.2-',
    '06-会话回望-同行者-2026-03-01~2026-08-09-c1-']) {
    assert.ok(files.some(name => name.startsWith(prefix)), prefix)
  }
  assert.equal(reading(calls).length, 3)
  const replay = scripted()
  await generateLetter(replay.ctx, args)
  assert.equal(replay.calls.length, 0)
})

test('a selected quote retrieves the full exchange for draft, friend and revision, including continuation from the checkpoint', async t => {
  const { directory } = await makeExport(t, {
    [groupFile]: indexedChat('2026-01-02', recipient, '春天我们去种树。')
      + '--- 中间有未导出的消息 · 以下为本人发言窗口 ---\n'
      + '--- 2026-01-02 ---\n同学 12:39:51:\n不能把我当做上一条的答复。\n',
    [directFile]: indexedChat('2026-08-05', '同行者', '门口的小树还好吗？')
      + recipient + ' 12:35:30:\n竟然结了两个果！\n'
      + '同行者 12:36:00:\n等我回来看看。\n'
      + '--- 2027-02-01 ---\n同行者 10:35:00:\n竟然结了两个果，明年的话。\n',
  })
  const simulate = ({ step }) => {
    if (step === 1) return { text: '他说“竟然结了两个果”。' }
    if (step === 2) return { text: '春天有个约定。' }
    if (step === 6) return { text: '“春天我们去种树”值得重提。建议用这句写一封信。' }
  }
  const { ctx, calls } = scripted(256000, simulate)
  let checkpoint
  const args = { directory, recipient, dateRange, onMaterials: value => { checkpoint = value } }
  await generateLetter(ctx, args)
  assert.equal(Object.keys(checkpoint.evidence).length, 2)
  for (const call of calls.filter(c => [7, 9, 10].includes(c.step))) {
    const text = call.input.聊天原文.join('\n')
    assert.match(text, /春天我们去种树/u)
    assert.match(text, /门口的小树还好吗？[\s\S]*合成账号（本人）\n竟然结了两个果！[\s\S]*等我回来看看/u)
    assert.doesNotMatch(JSON.stringify(call.input), /建议用这句|明年的话|不能把我/u)
  }
  assert.equal(calls.find(c => c.step === 8).input.聊天原文, undefined)
  const replay = scripted()
  await generateLetter(replay.ctx, { ...args, savedMaterials: checkpoint })
  assert.deepEqual(replay.calls.map(c => c.input), calls.filter(c => c.step >= 7).map(c => c.input))
})

test('annual selection cannot erase a conversation from the writing and revision passes', async t => {
  const names = ['甲', '乙', '丙', '丁']
  const { directory } = await makeExport(t, Object.fromEntries(names.map((name, i) => [
    '0' + (i + 1) + '-对话-' + name + '.txt', indexedChat('2026-01-05', recipient, name + '还记得小树吗？'),
  ])))
  const { ctx, calls } = scripted(20000, ({ step, input }) => {
    if (step === 1) return { text: '1月5日 “' + input.会话 + '还记得小树吗？”\n' + ('一段回忆。'.repeat(35) + '\n').repeat(10) }
  })
  await generateLetter(ctx, { directory, recipient, dateRange })
  assert.ok(calls.some(call => call.step === 5))
  const selection = calls.find(call => call.step === 6).input.阅读备忘录
  assert.ok(selection.length < names.length)
  for (const call of calls.filter(c => [7, 9, 10].includes(c.step))) {
    assert.equal(call.input.阅读材料.length, names.length)
    for (const name of names) {
      assert.ok(call.input.聊天原文.some(item => item.includes(name + '还记得小树吗？')))
    }
  }
  assert.ok(calls.every(call => call.size <= 6000))
})

test('long conversations get their own reader with raw samples before the writer chooses one thread', async t => {
  const transcript = (name, other) => indexedChat('2026-01-08', recipient, name + '我们把那串风铃留下吧。')
    + other + ' 12:35:00:\n好，等你回来。\n'
    + Array.from({ length: 120 }, (_, i) => recipient + ' 12:50:00:\n' + name + '那棵树下的果子又熟了。'.repeat(8) + i + '\n').join('')
    + '--- 2026-09-08 ---\n' + recipient + ' 09:00:00:\n' + name + '窗外终于有风了。\n'
    + '> 他人：这不是我本人说过的话。\n'
    + '--- 2027-01-08 ---\n' + recipient + ' 10:00:00:\n下一年不在取样范围。\n'
  const { directory } = await makeExport(t, {
    '01-对话-同名.txt': transcript('河边', '一月'),
    '02-群聊-同名.txt': transcript('街角', '明月'),
  })
  const { ctx, calls } = scripted(24000, ({ step, input }) => {
    if (step < 3) return { text: (step === 1 ? '河边' : '街角') + '几个月里的一段笔记。' }
    if (step !== 6) return
    if (input.分段笔记) return { text: input.类型 + '读者的回信。“窗外终于有风了”。' }
    return { text: '我想和你聊聊当初为什么要说“我们把那串风铃留下吧”。' }
  })
  let savedMaterials
  const args = { directory, recipient, dateRange, onMaterials: value => { savedMaterials = value } }
  await generateLetter(ctx, args)
  const review = await reviewData()
  const readers = calls.filter(call => call.input.分段笔记)
  assert.equal(readers.length, 2)
  for (const { input, opts } of readers) {
    assert.equal(opts.system, review.parts[5].conversation.prompt
      .replace('{{本人昵称}}', recipient).replace('{{会话}}', '同名') + '\n\n' + review.common)
    const group = input.类型 === '群聊'
    assert.ok(input.分段笔记.length > 1)
    assert.doesNotMatch(JSON.stringify(input), group ? /河边/u : /街角/u)
    const samples = input.本人发言.join('\n')
    assert.match(samples, /窗外终于有风了/u)
    assert.doesNotMatch(samples, /下一年不在取样范围|这不是我本人|等你回来/u)
  }
  const joint = calls.find(c => c.step === 6 && c.input.阅读备忘录).input
  assert.match(joint.阅读备忘录.join(''), /对话读者[\s\S]+群聊读者/u)
  for (const { input } of calls.filter(c => [7, 9, 10].includes(c.step))) {
    const notes = input.阅读材料.join('')
    assert.match(notes, /提笔前的便条[\s\S]*当初为什么[\s\S]*对话读者[\s\S]*群聊读者/u)
    assert.match(input.聊天原文.join(''), /好，等你回来/u)
    assert.equal(input.邀请, joint.邀请)
  }
  assert.ok(calls.every(c => c.size <= 7200))
  const replay = scripted(24000)
  await generateLetter(replay.ctx, { ...args, savedMaterials })
  assert.deepEqual(replay.calls.map(c => c.input), calls.filter(c => c.step >= 7).map(c => c.input))
})
