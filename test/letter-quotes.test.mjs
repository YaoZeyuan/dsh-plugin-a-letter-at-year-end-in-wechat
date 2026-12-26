import assert from 'node:assert/strict'
import { test } from 'node:test'
import { filterLetterQuotes, hasLetterBody } from '../dist/letter-quotes.js'

const evidence = { '1:4': [
  '示例.txt · 线索〔1:4〕',
  '〔1:4〕2026-04-04 12:11:01 自己（本人）', '我还记得。', '> 引用（不属发言正文）小明：你好吗？',
  '〔1:6〕2026-04-04 12:11:25 小明', '到家了。',
].join('\n') }

test('drop an unverified sentence, including its attribution, not the surrounding paragraph', () => {
  const draft = '见字如面。\n\n去年你说“我还记得。”〔1:4〕你还说：“一句。另一句！”〔1:6〕后来你回家了。\n\n小明说“到家了。”〔1:6〕'
  assert.deepEqual(filterLetterQuotes(draft, evidence), {
    text: '见字如面。\n\n去年你说“我还记得。”后来你回家了。\n\n小明说“到家了。”',
    checked: 3, unmatched: 1, missingSource: 0, removedSentences: 1,
  })
})

test('a missing ID, reply, embedded citation, or invented quote cannot leak through', () => {
  const draft = '你好。\n\n你说“到家了。”〔1:4〕\n\n你说“你好吗？”〔1:4〕\n\n你说“我还记得。”〔9:1〕\n\n还有“编的内容”。回头再见。'
  const filtered = filterLetterQuotes(draft, evidence)
  assert.equal(filtered.text, '你好。\n\n回头再见。')
  assert.equal(filtered.checked, 4)
  assert.equal(filtered.unmatched, 3)
  assert.equal(filtered.missingSource, 1)
  assert.equal(filtered.removedSentences, 4)
  assert.doesNotMatch(JSON.stringify({ ...filtered, text: undefined }), /回头|编的/u)
})

test('titles and a salutation do not count as a finished letter when every quote is omitted', () => {
  const draft = '# 一封信\n\n小树：\n\n你说“孤零零的引文”。'
  assert.equal(hasLetterBody(filterLetterQuotes(draft, evidence).text), false)
  assert.ok(hasLetterBody('愿你睡个好觉。'))
})

test('unchecked phrases do not remain as apparent facts, and verified unnumbered quotes survive', () => {
  assert.equal(filterLetterQuotes('“我还记得。”\n\n那年你说“新造的话”，我一直记得。好梦。', evidence).text,
    '“我还记得。”\n\n好梦。')
  assert.equal(filterLetterQuotes('你说“多行\n引语”〔1:4〕。想起那场雨。', evidence).text, '想起那场雨。')
})

test('a standalone rejected block quote does not leave an empty attribution', () => {
  const draft = '那天有雪。你写道：\n\n> “不是原文。”〔1:4〕\n\n春天见。'
  assert.equal(filterLetterQuotes(draft, evidence).text, '那天有雪。\n\n春天见。')
})
