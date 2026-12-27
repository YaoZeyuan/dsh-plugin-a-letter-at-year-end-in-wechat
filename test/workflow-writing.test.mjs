import assert from 'node:assert/strict'
import test from 'node:test'
import { inputSize } from '../dist/workflow-model.js'
import { fittingItems, itemsCost, fitReadingNotes, personalSamples, reread } from '../dist/workflow-writing.js'

const source = (text, index, extra = {}) => ({
  source: 1, line: index, endLine: index + 1, date: '2026-01-01', file: '群聊-书友.txt',
  time: '10:00:00', segment: 1, sender: '小溪', own: true, text, quote: '', ...extra,
})

test('rereading returns dialogue, not a quote misattributed to the sender or a hypothetical remark', async t => {
  const originals = [
    source('前一段不能接上来', 0, { segment: 0 }),
    source('我终于把花养活了。', 1, { sender: '小白', own: false }),
    source('我想看窗台上的花。', 2, { quote: '小白：我终于把花养活了。' }),
    source('那我拍给你。', 3, { sender: '小白', own: false }),
    source('次日的消息', 4, { date: '2026-01-02' }),
    source('不相关的转述', 5, { segment: 2, quote: '某某：我想看窗台上的花。' }),
    source('月亮下的老树。', 6, { segment: 3, file: '对话-秋秋.txt', source: 2 }),
  ]
  const passages = await reread(originals, ['那天“我想看窗台上的花”', '另一段「月亮下的老树」'],
    [], '我想对他说“不要忘记给花浇水”。', 1400, t.signal)
  assert.equal(passages.length, 2)
  assert.match(passages[0], /小白\n我终于把花养活了。[\s\S]*小溪（本人）\n我想看窗台上的花。\n> 小白：我终于把花养活了。[\s\S]*小白\n那我拍给你。/u)
  assert.match(passages[1], /对话-秋秋[\s\S]*月亮下的老树/u)
  assert.doesNotMatch(passages.join(''), /前一段|转述|次日|不要忘记/u)
  assert.ok(itemsCost(passages) <= 1400)
})

test('a busy session cannot consume every turn and notes without exact hits do not invent passages', async t => {
  const busy = Array.from({ length: 25 }, (_, i) => source('再来喝茶吧' + i, i,
    { date: '2026-01-' + String(i + 1).padStart(2, '0') }))
  const rare = source('我刚到家了。', 26, { source: 2, file: '对话-小白.txt' })
  const passages = await reread([...busy, rare], ['“我刚到家了”'], [], '“再来喝茶吧”', 210, t.signal)
  assert.match(passages.join(''), /再来喝茶吧/u)
  assert.match(passages.join(''), /我刚到家了/u)
  assert.ok(itemsCost(passages) <= 210)
  assert.deepEqual(await reread(busy, ['“这是一句假想”'], [], '', 1000, t.signal), [])
  await assert.rejects(reread(busy, ['“再来喝茶吧”'], [], '', 1000, AbortSignal.abort()), { name: 'AbortError' })
})

test('shortening first-pass notes retains source titles, complete lines and the final conversation within the serialized budget', () => {
  const notes = Array.from({ length: 19 }, (_, i) => '## 会话' + i + ' · 2026\n\n' +
    ('一段很长的分析。'.repeat(65)) + '\n\n1月3日 他轻声说“今天我也在”。🌿"\t\\\n\n' +
    '另一段补充分析。'.repeat(60))
  assert.equal(fitReadingNotes(notes, itemsCost(notes)).length, 19)
  const packed = fitReadingNotes(notes, 1900)
  assert.equal(packed.length, notes.length)
  assert.ok(packed.every((item, i) => item.startsWith('## 会话' + i + ' · ') && item.endsWith('🌿"\t\\')))
  const frame = items => ({ system: '说明', messages: [{ role: 'user', content: [{ type: 'text', text: JSON.stringify({ 阅读材料: items }) }] }] })
  assert.ok(inputSize(frame(packed)) - inputSize(frame([])) <= itemsCost(packed))
  assert.ok(itemsCost(packed) <= 1900)
  assert.deepEqual(fittingItems(['长'.repeat(200), '短'], 20), ['短'])
})

test('a private conversation review keeps the whole lead scene ahead of isolated dated quotes', () => {
  const scene = '### 一盆花的去处\n\n3月1日，她问“搬家时怎么办？”\n\n隔了一周，他把空出来的窗台拍给她看。'
  const note = '## 同行者 · 春天\n\n## 一、值得重读的谈话\n' + scene +
    '\n\n### 收拾书架\n4月8日，“旧书要留下吗？”\n' + '后来的回话。'.repeat(60) +
    '\n\n## 三、原话\n' + '5月1日，“春天好。”\n'.repeat(40)
  const room = itemsCost(['## 同行者 · 春天\n…\n' + scene]) + 15
  const result = fitReadingNotes([note], room, { keepScenes: true })
  assert.ok(result[0].includes(scene))
  assert.doesNotMatch(result[0], /旧书|收拾书架/u)
  assert.ok(itemsCost(result) <= room)
  assert.deepEqual(fitReadingNotes([note], itemsCost([note]), { keepScenes: true }), [note])
})

test('a second reading samples both long and short personal messages across months without leaking quotes', () => {
  const messages = [
    ...Array.from({ length: 150 }, (_, i) => source('小院里的风铃' + i, i)),
    source('小院里的风铃0', 151),
    source('年末的风铃真好听', 152, { date: '2026-12-01', quote: '转述的秘密' }),
    source('来年的第一天，我们把从前挂在院子里的风铃，又重新取出来了。🌻', 153, { date: '2027-01-01' }),
    source('旁人的来信也在这里', 154, { own: false }),
    source('https://example.test/file', 155),
    source('[转发]一些不相关的东西。', 156),
    source('长文'.repeat(250), 157),
  ]
  const sampled = personalSamples(messages, 1500)
  assert.deepEqual(sampled, personalSamples(messages, 1500))
  assert.equal(sampled.length, 12)
  assert.ok(itemsCost(sampled) <= 1500)
  assert.match(sampled.at(-1), /2027-01-01.+风铃/u)
  assert.match(sampled.at(-2), /2026-12-01.+年末/u)
  assert.doesNotMatch(sampled.join(''), /转述|旁人|转发|example|长文/u)
  assert.deepEqual(personalSamples(messages, 20), [])
})

test('a short phrase from the selected moment wins over a longer quote from the same day', async t => {
  const long = '楼下的水管昨天十点半已经修完，明天上午需要找几个人一起来看一看周边的路面。'
  const result = await reread([source(long, 1), source('花开了呀。', 2, { segment: 2 })],
    ['“' + long + '”'], ['“' + long + '”'], '“花开了呀”', 500, t.signal)
  assert.equal(result.length, 1)
  assert.match(result[0], /花开了呀/u)
  assert.doesNotMatch(result[0], /水管/u)
})
