import { Worker } from 'node:worker_threads'
import { readCachedManifest } from './local-key-files.js'
import type { LocalKeyRefreshInput, LocalKeyRefreshResult, LocalKeyState } from './local-key-recovery.js'
import { ReaderError } from '../shared/input.js'

export type AutomaticReadingResult =
  | { state: 'ready'; manifestBytes: Buffer; note?: string }
  | { state: Exclude<LocalKeyState, 'ready'>; note?: string }

function refreshInWorker(input: LocalKeyRefreshInput, signal: AbortSignal): Promise<LocalKeyRefreshResult> {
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
    worker.once('message', (message: { result?: LocalKeyRefreshResult; error?: string }) => {
      if (message?.error) return finish(() => reject(new ReaderError(502, message.error!)))
      const result = message?.result
      if (!result || !['ready', 'none', 'incomplete'].includes(result.state) || typeof result.note !== 'string') {
        return finish(() => reject(new ReaderError(502, '密钥读取线程返回了无效结果')))
      }
      finish(() => resolve(result))
    })
    worker.once('error', () => finish(() => reject(new ReaderError(502, '密钥读取线程异常退出，请检查运行日志或重新启动'))))
    worker.once('exit', code => {
      if (!settled) finish(() => reject(new ReaderError(502, `密钥读取线程已中断（${code}）`)))
    })
    signal.addEventListener('abort', aborted, { once: true })
    if (signal.aborted) aborted()
  })
}

/** Recover and validate local database keys without asking the owner for a JSON manifest. */
export async function prepareAutomaticReading(
  source: { account: string; databasePath: string }, dataDir: string, signal: AbortSignal,
): Promise<AutomaticReadingResult> {
  const result = await refreshInWorker({
    account: { account: source.account, database_path: source.databasePath }, dataDir,
  }, signal)
  signal.throwIfAborted()
  if (result.state !== 'ready') return { state: result.state, note: result.note }
  const manifestBytes = readCachedManifest(dataDir, source.account, source.databasePath)
  if (!manifestBytes) {
    return { state: 'incomplete', note: '数据库密钥已取得，但本地密钥缓存无法复用，请重新准备读取数据。' }
  }
  return { state: 'ready', manifestBytes, note: result.note }
}
