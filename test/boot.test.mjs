import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createLetterApplication, PREFIX } from '../dist/nest-letter.js'

for (const [platform, arch, supported] of [
  ['darwin', 'arm64', false], ['win32', 'arm64', false], ['linux', 'x64', false], ['win32', 'x64', true],
]) {
  test(`boot on ${platform} ${arch}`, async t => {
    const dataDir = await mkdtemp(join(tmpdir(), 'letter-boot-'))
    let app, server
    t.after(async () => {
      await server?.[Symbol.asyncDispose]()
      await app?.close()
      await rm(dataDir, { recursive: true, force: true })
    })
    let discoveries = 0
    app = await createLetterApplication({
      dataDir, runtime: { platform, arch },
      discover: async () => { discoveries++; return [] },
    }, async () => {})
    server = createServer(app.handle).listen(0, '127.0.0.1')
    await once(server, 'listening')
    const root = `http://127.0.0.1:${server.address().port}${PREFIX}`
    const state = async () => (await fetch(root + '/api/state')).json()
    assert.equal((await state()).startSupported, supported)
    const response = await fetch(root + '/api/start?startSupported=true', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Year-End-Letter': '1' },
      body: JSON.stringify({ startSupported: true }),
    })
    assert.equal(response.status, supported ? 200 : 501)
    assert.equal(discoveries, supported ? 1 : 0)
    assert.equal((await state()).running, supported)
    if (supported) {
      const redirect = await fetch(root + '?preview=construction', { redirect: 'manual' })
      assert.equal(redirect.status, 302)
      assert.equal(redirect.headers.get('location'), PREFIX + '/?preview=construction')
    }
  })
}
