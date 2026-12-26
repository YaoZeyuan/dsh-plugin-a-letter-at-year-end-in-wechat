import { parentPort, workerData } from 'node:worker_threads'
import { refreshLocalKeys, type LocalKeyRefreshInput } from './local-key-recovery.js'
import { ReaderError } from '../shared/input.js'

if (parentPort) {
  try {
    parentPort.postMessage({ result: refreshLocalKeys(workerData as LocalKeyRefreshInput) })
  } catch (error) {
    parentPort.postMessage({ error: error instanceof ReaderError ? error.message : '读取密钥失败，请检查微信状态和本机数据目录权限' })
  }
}
