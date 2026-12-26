import { randomUUID } from 'node:crypto'
import { lstat, rename, rm } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { readLocalAccountProfile, runAnnualPreview, verifyLocalSource } from '../reader/dist/exports/annual-preview.js'
import { runAnnualExport, type AnnualSession, type AnnualWorkerMessage } from '../reader/dist/exports/annual-export-worker.js'
import { ReaderError } from '../reader/dist/shared/input.js'
import { annualSessionKind } from '../reader/dist/exports/annual-session-kind.js'
import type { AnnualBounds, ExportProgress, RankGroup, RankProgress, ReadSource } from './contracts.js'

export interface VerifySourceOptions {
  signal?: AbortSignal
}

export interface RankOptions extends VerifySourceOptions {
  onProgress?: (progress: RankProgress) => void
}

export interface ExportOptions extends VerifySourceOptions {
  onProgress?: (progress: ExportProgress) => void
}

type ExportUpdate = Extract<AnnualWorkerMessage, { type: 'progress' | 'complete' }>

const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' })

function localPath(value: unknown, label: string) {
  if (typeof value !== 'string' || value.length > 4096 || !isAbsolute(value) || /^[/\\]{2}/.test(value) || value.includes('\0')) {
    throw new ReaderError(422, '请填写' + label + '的本机绝对路径')
  }
  return value
}

function checkedSource(source: ReadSource): ReadSource {
  if (typeof source?.account !== 'string' || !/^[\w.-]{1,128}$/.test(source.account)) {
    throw new ReaderError(422, '请填写有效的本机微信账号标识')
  }
  return {
    account: source.account,
    databasePath: localPath(source.databasePath, '数据库目录'),
    ...(source.manifestPath ? { manifestPath: localPath(source.manifestPath, '读取清单') } : {}),
    ...(source.manifestBytes ? { manifestBytes: source.manifestBytes } : {}),
  }
}

function checkedBounds(bounds: AnnualBounds): AnnualBounds {
  if (!Number.isSafeInteger(bounds?.start) || !Number.isSafeInteger(bounds?.end)
    || bounds.start < 0 || bounds.start >= bounds.end || bounds.end > 8.64e15) {
    throw new ReaderError(422, '请选择有效的导出时间范围')
  }
  return { start: bounds.start, end: bounds.end }
}

async function ensureAbsent(path: string) {
  try {
    await lstat(path)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return
    throw error
  }
  throw new ReaderError(409, '聊天记录文件夹已存在')
}

export async function verifySource(source: ReadSource, { signal = new AbortController().signal }: VerifySourceOptions = {}) {
  return verifyLocalSource(checkedSource(source), signal)
}

export async function readProfile(source: ReadSource, { signal = new AbortController().signal }: VerifySourceOptions = {}) {
  return readLocalAccountProfile(checkedSource(source), signal)
}

export async function rankGroups(source: ReadSource, bounds: AnnualBounds, {
  signal = new AbortController().signal, onProgress = () => {},
}: RankOptions = {}): Promise<RankGroup[]> {
  const result = await runAnnualPreview(checkedSource(source), checkedBounds(bounds), onProgress, signal)
  return result.sessions
}

function exportProgress(message: ExportUpdate): ExportProgress {
  const view = message.annual_progress
  if (view?.phase === 'planning') {
    return {
      stage: 'planning', checked: view.planned_sessions, total: message.total_sessions,
      session: message.current_session, step: view.current_stage,
      current: view.current_checked, currentTotal: view.current_total,
    }
  }
  return {
    stage: 'writing', checked: message.count, total: message.total_count,
    session: message.current_session, current: view?.session_count, currentTotal: view?.session_total,
  }
}

export async function exportGroups(source: ReadSource, bounds: AnnualBounds, groups: readonly RankGroup[], target: string, {
  signal = new AbortController().signal, onProgress = () => {},
}: ExportOptions = {}) {
  const credentials = checkedSource(source)
  const range = checkedBounds(bounds)
  if (!Array.isArray(groups) || !groups.length) throw new ReaderError(422, '请至少选择一个会话')
  const ids = new Set<string>()
  const sessions = groups.map(({ id, name, count, kind }): AnnualSession => {
    const expected = annualSessionKind(id)
    if (!expected || (kind !== undefined && kind !== expected) || ids.has(id)
      || typeof name !== 'string' || !Number.isSafeInteger(count) || count < 1) {
      throw new ReaderError(422, '会话列表已失效，请重新统计后选择')
    }
    ids.add(id)
    return { id, name, count, kind: expected }
  })
  await ensureAbsent(target)
  const scope = date.format(range.start) + ' 至 ' + date.format(range.end - 1)
  const temporary = join(dirname(target), '.导出-' + randomUUID())
  const result: { completed?: ExportUpdate } = {}
  try {
    await runAnnualExport({
      ...credentials, mode: 'export', contents: 'own-windows', bounds: range,
      sessions, target: temporary, scope,
    }, message => {
      if (message.type !== 'progress' && message.type !== 'complete') return
      onProgress(exportProgress(message))
      if (message.type === 'complete') result.completed = message
    }, signal)
    const { completed } = result
    if (!completed?.count) throw new ReaderError(422, '这段时间，所选会话里没有可以收集的消息。')
    signal.throwIfAborted()
    await ensureAbsent(target)
    await rename(temporary, target)
    return {
      count: completed.count,
      total_count: completed.total_count,
      total_sessions: completed.total_sessions,
      processed_sessions: completed.processed_sessions,
    }
  } catch (error) {
    await rm(temporary, { force: true, recursive: true }).catch(() => {})
    throw error
  }
}
