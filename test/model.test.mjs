import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { generateLetter } from '../dist/model.js'

function fakeDsh(calls) {
  return {
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'fixture', model: 'scripted' }),
    },
    llm: {
      async *stream(options) {
        assert.equal(options.provider, 'fixture')
        assert.equal(options.model, 'scripted')
        assert.equal(options.tools, undefined)
        const [header, body] = options.messages[0].content[0].text.split('\n')
        calls.push({ header, body: JSON.parse(body) })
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
  assert.equal(calls.length, 1)
  assert.equal(calls[0].body.聊天材料[0].file, '读书群.txt')
  assert.match(calls[0].body.聊天材料[0].text, /看完了/)
  assert.doesNotMatch(JSON.stringify(calls), /不可以读|另一个任务/u)
  assert.deepEqual(progress.at(-1), { stage: 'writing', checked: 1, total: 1 })
})

test('large exports read all batches and consolidate notes before writing', async t => {
  const { directory } = await makeExport(t, '--- 2026-12-07 ---\n' + '今天又读了一本书。\n'.repeat(5500) + '最后一条消息。')
  const calls = []
  const progress = []
  await generateLetter(fakeDsh(calls), { directory, onProgress: x => progress.push(x) })
  assert.ok(calls.filter(call => call.header === '阶段：摘记').length > 6)
  assert.ok(calls.some(call => call.header === '阶段：合并'))
  assert.match(JSON.stringify(calls), /最后一条消息/)
  assert.ok(calls.at(-1).body.摘记.length <= 6)
  const reading = progress.filter(item => item.stage === 'reading')
  assert.equal(reading.at(-1).checked, reading[0].total)
})

test('rejects index paths outside this task before requesting a model', async t => {
  const { directory, chats } = await makeExport(t, '聊天内容。')
  await writeFile(join(chats, '导出索引.txt'), '../另一个任务.txt · 范围内本人 1 条 · 导出 1 条')
  const calls = []
  await assert.rejects(generateLetter(fakeDsh(calls), { directory }), /无效的文件名/)
  assert.equal(calls.length, 0)
})
