import { Worker } from 'node:worker_threads'
import type { LocalKeyRecoveryInput, LocalKeyRecoveryResult, LocalKeyRecoverySummary } from './local-key-recovery.js'
import { ReaderError } from '../shared/input.js'

export type AutomaticReadingResult =
  | { state: 'ready'; manifestBytes: Buffer; note?: string }
  | { state: 'none' | 'incomplete'; note?: string }

type WorkerReply = { summary?: LocalKeyRecoverySummary; manifest?: Uint8Array; error?: string }

function validSummary(value: unknown): value is LocalKeyRecoverySummary {
  if (!value || typeof value !== 'object') return false
  const summary = value as Partial<LocalKeyRecoverySummary>
  return ['ready', 'none', 'incomplete'].includes(summary.state ?? '') && typeof summary.note === 'string'
}

function recoverInWorker(input: LocalKeyRecoveryInput, signal: AbortSignal): Promise<LocalKeyRecoveryResult> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./wechat-keys-worker.js', import.meta.url), {
      workerData: input, execArgv: [],
    })
    let settled = false
    const finish = (callback: () => void) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', aborted)
      callback()
    }
    const aborted = () => {
      finish(() => reject(signal.reason ?? new Error('密钥读取已取消')))
      void worker.terminate().catch(() => {})
    }
    worker.once('message', (message: WorkerReply) => {
      const incoming = message?.manifest
      if (message?.error) {
        incoming?.fill(0)
        return finish(() => reject(new ReaderError(502, message.error!)))
      }
      const summary = message?.summary
      if (!validSummary(summary)) {
        incoming?.fill(0)
        return finish(() => reject(new ReaderError(502, '密钥读取线程返回了无效结果')))
      }
      if (summary.state === 'ready') {
        if (!(incoming instanceof Uint8Array) || !incoming.byteLength) {
          return finish(() => reject(new ReaderError(502, '密钥读取线程未返回本次会话的读取清单')))
        }
        const manifestBytes = Buffer.from(incoming)
        incoming.fill(0)
        return finish(() => resolve({ summary, manifest: manifestBytes }))
      }
      incoming?.fill(0)
      finish(() => resolve({ summary }))
    })
    worker.once('error', () => finish(() => reject(new ReaderError(502, '密钥读取线程异常退出，请检查运行日志或重新启动'))))
    worker.once('exit', code => {
      if (!settled) finish(() => reject(new ReaderError(502, `密钥读取线程已中断（${code}）`)))
    })
    signal.addEventListener('abort', aborted, { once: true })
    if (signal.aborted) aborted()
  })
}

/** Recover, verify and return database keys for this service session without touching disk. */
export async function prepareAutomaticReading(
  source: { account: string; databasePath: string }, signal: AbortSignal,
): Promise<AutomaticReadingResult> {
  const recovered = await recoverInWorker({
    account: { account: source.account, database_path: source.databasePath },
  }, signal)
  signal.throwIfAborted()
  if (recovered.summary.state !== 'ready' || !recovered.manifest) {
    recovered.manifest?.fill(0)
    return {
      state: recovered.summary.state === 'ready' ? 'incomplete' : recovered.summary.state,
      note: recovered.summary.state === 'ready' ? '数据库密钥已取得，但无法生成本次会话的读取清单，请重新准备。' : recovered.summary.note,
    }
  }
  return { state: 'ready', manifestBytes: recovered.manifest, note: recovered.summary.note }
}
