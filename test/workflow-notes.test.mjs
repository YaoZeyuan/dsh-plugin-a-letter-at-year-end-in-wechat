import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { generateLetter } from '../dist/model.js'
import { readingIndex } from '../dist/reading-index.js'
import { readingPeriod } from '../dist/workflow-materials.js'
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

test('conversation note labels show the person or group, actual days and split batch before the key', () => {
  const key = 'f'.repeat(64)
  const source = { title: '春天/山:海🌙', firstDate: '2025-12-30', lastDate: '2026-01-04' }
  const base = '春天／山：海🌙-2025-12-30~2026-01-04-'
  const direct = noteName('r5', key, 'md', false, 1, source)
  assert.equal(direct, '01-对话细读-' + base + 'r5-' + key + '.md')
  const group = noteName('r46.1.2', key, 'md', false, 2, source)
  assert.equal(group, '02-群聊细读-' + base + 'r46.1.2-' + key + '.md')
  const merged = noteName('c1', key, 'md', false, 6, source)
  assert.equal(merged, '06-会话回望-' + base + 'c1-' + key + '.md')
  for (const file of [direct, group, merged]) {
    assert.equal(noteFiles([file]).get(key + '.md'), file)
    assert.equal(noteFiles([file, key + '.md', noteName('r7', key, 'md', false, 2)]).get(key + '.md'), file)
  }
  const refusal = noteName('r5.2', key, 'refused', false, 1, { ...source, lastDate: source.firstDate })
  assert.equal(refusal, '01-对话细读-春天／山：海🌙-2025-12-30-拒答-r5.2-' + key + '.refused')
  assert.equal(noteFiles([refusal]).get(key + '.refused'), refusal)
  const noDay = noteName('r1', key, 'md', false, 2, { title: '读书群' })
  assert.equal(noDay, '02-群聊细读-读书群-日期不详-r1-' + key + '.md')
  assert.equal(noteFiles([noDay]).get(key + '.md'), noDay)
  assert.equal(noteName('select', key, 'md', false, 6, source), '06-年度选材-select-' + key + '.md')
})

test('a long or unusual conversation name stays a single safe filename and cannot change the cache path', () => {
  const key = 'b'.repeat(64)
  const directory = 'C:\\' + 'd'.repeat(126)
  const long = noteName('r1.1.1.2.2', key, 'md', false, 2, {
    title: '群-一\n\u202e\\:*?"<>|/🌳' + '杉🌳'.repeat(100), directory,
    firstDate: '2026-10-01', lastDate: '2026-10-03',
  })
  assert.ok(directory.length + 1 + long.length <= 259)
  assert.ok(Buffer.byteLength(long) <= 255)
  assert.match(long, /^02-群聊细读-群-一＼：＊？＂＜＞｜／🌳/u)
  assert.doesNotMatch(long, /[\p{Cs}\p{Bidi_Control}]/u)
  assert.equal(noteFiles([long]).get(key + '.md'), long)
  const invalid = ['../bad', '..\\bad', 'bad:stream', '\nbad', '\u202ebad', 'bad*', 'a'.repeat(37)]
  assert.equal(noteFiles(invalid.map(name => '02-群聊细读-' + name + '-2026-10-01-r1-' + key + '.md')).size, 0)
  assert.throws(() => noteName('r1', key, 'md', false, 1, { title: '朋友', firstDate: '../bad' }))
})

test('only days with content count, including a split in the middle of a message or at a day boundary', () => {
  const previousDate = '2025-12-31'
  const date = '2026-01-02'
  const heading = '--- ' + date + ' ---\r\n'
  assert.deepEqual(readingPeriod({ previousDate, text: '上一句的下半句。\r\n' + heading + '第二天。' }),
    { firstDate: previousDate, lastDate: date })
  assert.deepEqual(readingPeriod({ previousDate, text: '\n' + heading + '你好。\r\n--- 2026-01-03 ---\n' }),
    { firstDate: date, lastDate: date })
  assert.deepEqual(readingPeriod({ previousDate, text: '只有半句' }), { firstDate: previousDate, lastDate: previousDate })
  assert.deepEqual(readingPeriod({ text: '没有日期。' }), { firstDate: undefined, lastDate: undefined })
})

test('a cached result survives a legacy name or a different step number, including DSH handoff', async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'letter-names-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const chats = join(directory, '聊天记录')
  const quick = join(directory, '快速版')
  const notesDirectory = join(quick, '阅读笔记')
  await mkdir(chats)
  await writeFile(join(chats, '01-群聊-读书群.txt'),
    '会话 · 群聊 · 读书群/园艺\n本人：小明\n筛选范围（北京时间）：2026-01-01 至 2026-12-31\n--- 2026-02-07 ---\n春天见。\n--- 2026-03-11 ---\n花开了。')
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
  const file = (await readdir(notesDirectory)).find(name => name.startsWith('02-群聊细读-') && name.endsWith('.md'))
  assert.match(file, /^02-群聊细读-读书群／园艺-2026-02-07~2026-03-11-r1-[a-f0-9]{64}\.md$/u)
  await run()
  assert.equal(reads, 1)
  assert.ok((await readingIndex(quick)).includes('r1 · 快速版/阅读笔记/' + file))
  const legacy = file.slice(-67)
  const moved = noteName('r3', legacy.slice(0, 64), 'md')
  const plain = noteName('r1', legacy.slice(0, 64), 'md', false, 2)
  for (const [before, after] of [[file, plain], [plain, legacy], [legacy, moved]]) {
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
