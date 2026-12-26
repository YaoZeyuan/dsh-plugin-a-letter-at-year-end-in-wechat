import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveRoute, WorkflowClient } from '../dist/workflow-model.js'

const prompt = {
  system: '合成测试',
  messages: [{ role: 'user', content: [{ type: 'text', text: '只用测试文本' }] }],
}

async function fixture(stream, signal = new AbortController().signal) {
  const ctx = {
    agentDefaultModel: { currentSelection: () => ({ provider: 'fixture', model: 'test' }) },
    llm: { stream, resolveModelInfo: async () => ({ defaultMaxTokens: 8192 }) },
  }
  const entries = []
  const client = new WorkflowClient(ctx, await resolveRoute(ctx, signal), signal, async row => { entries.push(row) })
  return { client, entries }
}

function blockedStream(reads) {
  const requests = Array.from({ length: reads }, () => ({
    started: Promise.withResolvers(),
    response: Promise.withResolvers(),
  }))
  const closed = Promise.withResolvers()
  let index = 0
  return {
    requests, closed,
    stream({ signal }) {
      return {
        [Symbol.asyncIterator]() { return this },
        next() {
          const request = requests[index++]
          request.started.resolve(signal)
          return request.response.promise
        },
        return() {
          closed.resolve()
          // The provider ignores abort and never finishes closing its iterator.
          return new Promise(() => {})
        },
      }
    },
  }
}

test('one model attempt has a five-minute deadline even if the provider still sends chunks', { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const stalled = blockedStream(2)
  const { client, entries } = await fixture(stalled.stream)
  const result = client.complete('摘记', 'r24', prompt, 1)
  const rejected = assert.rejects(result, { kind: 'timeout', message: /摘记第 24 批.*模型响应超时/u })
  const scope = await stalled.requests[0].started.promise
  assert.equal(entries[0].action, 'start')
  assert.equal(entries[0].timeoutMs, 300000)
  t.mock.timers.tick(180000)
  stalled.requests[0].response.resolve({ done: false, value: { type: 'reasoning-delta' } })
  await stalled.requests[1].started.promise
  t.mock.timers.tick(119999)
  assert.equal(scope.aborted, false)
  assert.equal(client.active, 1)
  t.mock.timers.tick(1)
  await rejected
  await stalled.closed.promise
  assert.equal(scope.aborted, true)
  assert.equal(client.active, 0)
  assert.equal(entries.at(-1).code, 'TIMEOUT')
  assert.equal(entries.at(-1).outcome, 'timeout')
  assert.equal(entries.at(-1).attempt, 1)
  // Late events cannot form a complete reply or be counted as work in progress.
  stalled.requests[1].response.resolve({ done: false, value: { type: 'usage', usage: { outputTokens: 99 } } })
  await Promise.resolve()
  assert.equal(entries.length, 2)
  assert.equal(entries.at(-1).outputTokens, undefined)
})

test('task cancellation releases the worker even when the provider never resolves or closes', { timeout: 5000 }, async () => {
  const stalled = blockedStream(1)
  const parent = new AbortController()
  const { client, entries } = await fixture(stalled.stream, parent.signal)
  const result = client.complete('写信', 'letter', prompt, 1)
  const rejected = assert.rejects(result, { name: 'AbortError' })
  const scope = await stalled.requests[0].started.promise
  parent.abort()
  await rejected
  await stalled.closed.promise
  assert.equal(scope.aborted, true)
  assert.equal(client.active, 0)
  assert.equal(entries.at(-1).outcome, 'cancelled')
})
