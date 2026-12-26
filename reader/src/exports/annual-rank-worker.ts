import { closeAllMessageConnections, SqlcipherReader } from '../reader/sqlcipher-reader.js'
import type { Source } from '../reader/source.js'
import { ReaderError, record } from '../shared/input.js'
import type { AnnualSession } from './annual-export-worker.js'
import { annualSessionKind } from './annual-session-kind.js'

type Candidate = Omit<AnnualSession, 'count'>
export type AnnualRankPlan = {
  sessions: Candidate[]
  memberId: string
  shards: string[]
}
type Range = { startSeconds: number; endSeconds: number; memberId: string }
export type AnnualRankInput = Source & ({ mode: 'verify' | 'profile' | 'plan' } | {
  mode: 'rank'; shards: string[]; sessionIds: string[]; range: Range
})
export type VerifiedSource = ReturnType<SqlcipherReader['verifyGroupSource']>
export type AnnualRankMessage = { type: 'plan'; plan: AnnualRankPlan }
  | { type: 'shard'; shard: string; counts: Map<string, number> }
  | { type: 'verified'; source: VerifiedSource }
  | { type: 'profile'; source: ReturnType<SqlcipherReader['ownerProfile']> }
  | { type: 'error'; message: string; status: number }

function planAnnual(reader: SqlcipherReader): AnnualRankPlan {
  const memberId = reader.ownerUsername()
  if (!memberId) throw new ReaderError(409, '当前读取账号无法确认本人身份')
  const conversations = new Map<string, Candidate>()
  for (const { id, name, kind } of reader.conversations('', 'all', 0, Number.MAX_SAFE_INTEGER).items) {
    const expected = annualSessionKind(id)
    if (id !== memberId && expected && kind === expected) conversations.set(id, { id, name, kind: expected })
  }
  const { ordinary, businessSessions } = reader.historyCountSources([...conversations.keys()])
  for (const id of businessSessions) conversations.delete(id)
  return { memberId, sessions: [...conversations.values()], shards: ordinary }
}

function send(result: AnnualRankMessage) {
  return new Promise<void>((resolve, reject) => {
    if (!process.connected || !process.send) {
      reject(new Error('年度统计进程连接已关闭'))
      return
    }
    process.send(result, error => { if (error) reject(error); else resolve() })
  })
}

async function run(input: AnnualRankInput) {
  try {
    const reader = new SqlcipherReader(input.account, input.databasePath, input.manifestBytes ?? input.manifestPath)
    if (input.mode === 'verify') await send({ type: 'verified', source: reader.verifyGroupSource() })
    if (input.mode === 'profile') await send({ type: 'profile', source: reader.ownerProfile() })
    if (input.mode === 'plan') await send({ type: 'plan', plan: planAnnual(reader) })
    if (input.mode === 'rank') for (const shard of input.shards) {
      if (!process.connected) break
      await send({ type: 'shard', shard, counts: reader.historyCountsInShard(shard, input.sessionIds, input.range) })
    }
  } catch (error) {
    await send({
      type: 'error',
      status: error instanceof ReaderError ? error.status : 502,
      message: error instanceof ReaderError ? error.message : '无法读取本机微信资料，请核对账号和目录',
    })
  } finally {
    input.manifestBytes?.fill(0)
    try { closeAllMessageConnections() }
    finally { if (process.connected) process.disconnect() }
  }
}

if (process.argv[2] === '--annual-rank' && process.connected && process.send) {
  process.once('message', input => {
    if (!record(input) || (input.mode !== 'verify' && input.mode !== 'profile' && input.mode !== 'plan' && input.mode !== 'rank')) {
      process.exitCode = 1
      if (process.connected) process.disconnect()
      return
    }
    void run(input as unknown as AnnualRankInput).catch(() => { process.exitCode = 1 })
  })
}
