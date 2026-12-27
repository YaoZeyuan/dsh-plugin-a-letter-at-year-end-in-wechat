import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { generateLetter } from '../dist/model.js'
import { readingIndex } from '../dist/reading-index.js'
import { noteFiles, noteName } from '../dist/workflow-notes.js'

test('note names show the task and preserve the full cache key, including split batches', () => {
  const key = 'a'.repeat(64)
  const examples = [
    ['r24', '02-细读-摘记-r24'],
    ['r135.1.2', '02-细读-摘记-r135.1.2'],
    ['q1', '03-回查-跨月对读-q1', true],
    ['q2', '03-回查-查找线索-q2'],
    ['m2.3.pick', '04-选材-整段提名-m2.3.pick'],
    ['m2.3', '04-选材-分组取舍-m2.3'],
    ['m2.3.pick.2', '04-选材-分段整理-m2.3.pick.2'],
    ['select', '04-选材-确定材料-select'],
  ]
  for (const [id, label, annual] of examples) {
    const file = noteName(id, key, 'md', annual)
    assert.equal(file, label + '-' + key + '.md')
    assert.equal(noteFiles([file]).get(key + '.md'), file)
  }
  for (const [step, label] of [[1, '01-对话细读'], [2, '02-群聊细读']]) {
    const note = noteName('r55.2', key, 'md', false, step)
    assert.equal(note, label + '-r55.2-' + key + '.md')
    assert.equal(noteFiles([note]).get(key + '.md'), note)
    const skipped = noteName('r55.2', key, 'refused', false, step)
    assert.equal(skipped, label + '-拒答-r55.2-' + key + '.refused')
    assert.equal(noteFiles([skipped]).get(key + '.refused'), skipped)
  }
  const refusal = noteName('r55.2', key, 'refused')
  assert.equal(refusal, '02-细读-拒答-r55.2-' + key + '.refused')
  assert.equal(noteFiles([refusal]).get(key + '.refused'), refusal)
  const legacy = '02-细读-拒答-旧记录-' + key + '.refused'
  assert.equal(noteFiles([legacy]).get(key + '.refused'), legacy)
  assert.equal(noteFiles([key + '.md', key + '.refused']).size, 2)
  assert.equal(noteFiles(['../' + key + '.md', '来信-' + key + '.md', '02-细读-摘记-evil-' + key + '.md']).size, 0)
  assert.throws(() => noteName('r1/../bad', key, 'md'))
})

test('a cached result survives a legacy name or a different step number, including DSH handoff', async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'letter-names-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const chats = join(directory, '聊天记录')
  const quick = join(directory, '快速版')
  const notesDirectory = join(quick, '阅读笔记')
  await mkdir(chats)
  await writeFile(join(chats, '01-群聊-读书群.txt'), '春天见。')
  await writeFile(join(chats, '导出索引.txt'), '岁末来信 · 聊天文本导出\n01-群聊-读书群.txt · 范围内本人 1 条 · 导出 1 条')
  let reads = 0
  const ctx = {
    agentDefaultModel: { currentSelection: () => ({ provider: 'test', model: 'scripted' }) },
    llm: {
      async resolveModelInfo() { return { defaultMaxTokens: 256000 } },
      async *stream(options) {
        const [, payload] = options.messages[0].content[0].text.split('\n')
        const step = JSON.parse(payload).步骤
        if (step === 2) reads++
        const text = step === 2 ? '春天。' : step === 3 ? '{"topics":[]}' : '晚安。'
        yield { type: 'text-delta', text, index: 0 }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }
  const run = () => generateLetter(ctx, { directory, notesDirectory })
  await run()
  const file = (await readdir(notesDirectory)).find(name => name.startsWith('02-群聊细读-r1-') && name.endsWith('.md'))
  assert.match(file, /^02-群聊细读-r1-[a-f0-9]{64}\.md$/u)
  const legacy = file.slice(-67)
  const moved = noteName('r3', legacy.slice(0, 64), 'md')
  for (const [before, after] of [[file, legacy], [legacy, moved]]) {
    await rename(join(notesDirectory, before), join(notesDirectory, after))
    await run()
    assert.equal(reads, 1)
    assert.ok((await readingIndex(quick)).includes('r1 · 快速版/阅读笔记/' + after))
    assert.equal(await readFile(join(notesDirectory, after), 'utf8'), '春天。')
  }
})

test('a per-conversation reading has a distinct reusable name in the annual selection pass', () => {
  const key = 'e'.repeat(64)
  const name = noteName('c12', key, 'md', false, 6)
  assert.equal(name, '06-会话回望-c12-' + key + '.md')
  assert.equal(noteFiles([name]).get(key + '.md'), name)
  assert.equal(noteFiles([name.replace('会话回望', '年度选材')]).size, 0)
  assert.throws(() => noteName('c../', key, 'md', false, 6))
})
