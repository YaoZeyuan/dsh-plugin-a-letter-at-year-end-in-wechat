import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import Database from 'better-sqlite3-multiple-ciphers'

export async function createFixture(dir, { encrypted = false, avatarUrl } = {}) {
  const account = 'fixture-owner'
  const year = Number(new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Asia/Shanghai' }).format(Date.now()))
  const start = Date.parse(year + '-01-01T00:00:00+08:00')
  const end = Date.parse((year + 1) + '-01-01T00:00:00+08:00')
  const base = start / 1000 + 60
  const groups = [40, 40, 18, 2].map((count, index) => ({
    id: 'letter-fixture-' + index + '@chatroom', name: '测试群 ' + (index + 1), count, kind: 'group',
  }))
  const expected = [{ id: 'fixture-friend', name: '同行者', count: 75, kind: 'private' }, ...groups]
  const sessions = [...expected,
    { id: 'fixture-no-owner@chatroom', name: '旁听群', count: 0 },
    { id: 'fixture-no-reply', name: '未回复的朋友', count: 0 },
  ]
  const databasePath = join(dir, 'wechat-fixture')
  const manifestPath = join(dir, 'fixture-keys.json')
  const manifest = {}
  const key = '21'.repeat(32)

  async function create(filename, setup) {
    const slash = filename.indexOf('/')
    await mkdir(join(databasePath, filename.slice(0, slash)), { recursive: true })
    const db = new Database(join(databasePath, filename))
    try {
      if (encrypted) {
        db.pragma("cipher = 'sqlcipher'")
        db.pragma('legacy = 4')
        db.pragma('key = "x\'' + key + '\'"')
        manifest[filename] = key
      }
      setup(db)
    } finally {
      db.close()
    }
  }

  await create('contact/contact.db', db => {
    db.exec('CREATE TABLE contact (username TEXT, nick_name TEXT, remark TEXT, alias TEXT)')
    const insert = db.prepare('INSERT INTO contact VALUES (?, ?, ?, ?)')
    insert.run(account, '合成账号', '', '')
    for (const { id, name } of sessions) insert.run(id, name, '', '')
    if (avatarUrl) {
      db.exec('ALTER TABLE contact ADD COLUMN small_head_url TEXT')
      db.prepare('UPDATE contact SET small_head_url = ? WHERE username = ?').run(avatarUrl, account)
    }
  })
  await create('session/session.db', db => {
    db.exec('CREATE TABLE SessionTable (username TEXT, last_timestamp INTEGER)')
    const insert = db.prepare('INSERT INTO SessionTable VALUES (?, ?)')
    for (const { id } of sessions) insert.run(id, base + 1000)
  })
  for (const shard of [0, 1]) {
    await create('message/message_' + shard + '.db', db => {
      db.exec("CREATE TABLE Name2Id (user_name TEXT); INSERT INTO Name2Id VALUES ('fixture-owner'), ('fixture-friend'), ('fixture-no-reply')")
      for (const { id, count } of sessions) {
        const table = 'Msg_' + createHash('md5').update(id).digest('hex')
        db.exec('CREATE TABLE ' + table + ' (local_id INTEGER PRIMARY KEY, sort_seq INTEGER, create_time INTEGER, local_type INTEGER, message_content TEXT, real_sender_id INTEGER, server_id INTEGER)')
        const insert = db.prepare('INSERT INTO ' + table + ' VALUES (?, ?, ?, ?, ?, ?, ?)')
        const other = id === 'fixture-no-reply' ? 3 : 2
        if (shard === 0) insert.run(4, 4, base + 4, 1, id === 'fixture-friend' ? '对话里的问候' : '同行者的一条上下文', other, 101)
        for (let index = shard; index < count; index += 2) {
          const number = 10 + index
          const text = index === 0 && id === groups[0].id
            ? '<msg><appmsg><type>57</type><title>回看那个春天</title><refermsg><type>1</type><svrid>101</svrid><displayname>同行者</displayname><content>同行者的一条上下文</content></refermsg></appmsg></msg>'
            : '合成发言 ' + (index + 1)
          insert.run(number, number, base + number, text.startsWith('<msg>') ? 49 : 1, text, 1, 200 + number)
        }
        if (shard === 1) {
          insert.run(400, 400, base - 86400, 1, '上一年的发言', 1, 400)
          insert.run(500, 500, base + 86400, 1, '最后锚点之后的他人消息', other, 500)
        }
      }
    })
  }
  if (encrypted) await writeFile(manifestPath, JSON.stringify(manifest), { mode: 0o600 })
  return {
    source: { account, databasePath, ...(encrypted ? { manifestPath } : {}) },
    bounds: { start, end }, year, expected,
  }
}
