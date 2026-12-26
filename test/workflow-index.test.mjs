import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { indexMessages, messageWindow } from '../dist/workflow-index.js'
import { planBatches } from '../dist/workflow-materials.js'

async function transcript(t, source, text) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'year-end-index-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const name = source + '.txt'
  const path = join(dir, name)
  await writeFile(path, text)
  const { size, mtimeMs, ino } = await stat(path)
  return { source, path, name, size, mtimeMs, ino }
}

test('message index preserves source lines and nested quotes across batches and calendar dates', async t => {
  const long = '🌿'.repeat(800)
  const first = await transcript(t, 1, [
    '会话 · 群聊 · 夏日', '本人：清 风', '', '--- 2026-06-30 ---', '清 风 23:59:58:',
    '上段', '', long, '', '> 对方：还好吗？', '>> 猫 00:00:00:', '', '--- 2026-07-01 ---',
    '清 风二号 00:00:02:', '本人：清 风二号', '早', '', '--- 中间有未导出的消息 · 以下为本人发言窗口 ---',
    '', '--- 2026-07-01 ---', '清 风 12:42:06:', '还行', '', '--- 以下为引用回查 ---',
    '--- 2026-07-01 ---', '甲 13:00:00:', '晚点见', '', '--- 附录 ---', '乙 14:00:00:', '忽略',
  ].join('\r\n'))
  const second = await transcript(t, 2, '--- 2026-07-02 ---\n甲 01:02:03:\n再见')
  const batches = await planBatches([first, second], 270, t.signal)
  assert.ok(batches.length > 4)
  const messages = await indexMessages(batches, '甲', t.signal)
  assert.equal(messages.length, 5)
  const [a, b, c, d, e] = messages
  assert.deepEqual(a, {
    source: 1, file: '1.txt', line: 5, endLine: 11, date: '2026-06-30', time: '23:59:58',
    sender: '清 风', own: true, text: '上段\n\n' + long, quote: '对方：还好吗？\n> 猫 00:00:00:', segment: a.segment,
  })
  assert.deepEqual(messages.map(m => m.own), [true, false, true, false, true])
  assert.equal(b.text, '本人：清 风二号\n早')
  assert.equal(b.date, '2026-07-01')
  assert.equal(e.text, '再见')
  assert.notEqual(c.segment, b.segment)
  assert.notEqual(c.segment, d.segment)
  assert.notEqual(e.segment, d.segment)
  assert.deepEqual(messageWindow(messages, 0), [a, b])
  assert.deepEqual(messageWindow(messages, 2), [c])
  assert.deepEqual(messageWindow(messages, 4), [e])
  assert.deepEqual(messageWindow(messages, -1), [])
})

test('refused bytes are never indexed or joined to either side of a gap', async t => {
  const before = '本人：小溪\n--- 2026-01-20 ---\n小溪 12:34:00:\n保留\n前半'
  const skipped = '拒绝的正文\n乙 12:34:01:\n拒绝的消息'
  const after = '残余\n小溪 12:34:02:\n继续\n'
  const file = await transcript(t, 1, before + skipped + after)
  const ranges = [
    [{ file, offset: 0, size: Buffer.byteLength(before), firstLine: 1, lastLine: 5 }],
    [],
    [{ file, offset: Buffer.byteLength(before + skipped), size: Buffer.byteLength(after),
      firstLine: 7, lastLine: 9, previousDate: '2026-01-20' }],
  ]
  const messages = await indexMessages(ranges, undefined, t.signal)
  assert.deepEqual(messages.map(m => [m.line, m.text, m.own]), [[3, '保留', true], [8, '继续', true]])
  assert.deepEqual(messageWindow(messages, 1), [messages[1]])
  await assert.rejects(indexMessages(ranges, undefined, AbortSignal.abort()), { name: 'AbortError' })
})
