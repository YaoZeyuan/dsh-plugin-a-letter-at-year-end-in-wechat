import { parentPort, workerData } from 'node:worker_threads'
import { recoverLocalKeys, type LocalKeyRecoveryInput } from './local-key-recovery.js'
import { ReaderError } from '../shared/input.js'

if (parentPort) {
  try {
    const recovered = recoverLocalKeys(workerData as LocalKeyRecoveryInput)
    parentPort.postMessage({ summary: recovered.summary, manifest: recovered.manifest })
    recovered.manifest?.fill(0)
  } catch (error) {
    parentPort.postMessage({ error: error instanceof ReaderError ? error.message : '读取密钥失败，请检查微信状态和本机数据目录权限' })
  }
}
