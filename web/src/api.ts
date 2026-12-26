import type { LetterState, RankJob, Source, TaskSummary } from '../../src/contracts.js'

export const ROOT = import.meta.env.BASE_URL.replace(/\/$/, '')

export interface Dates {
  start: string
  end: string
}

export type TaskAction = 'write' | 'cancel' | 'open' | 'folder'
export const MAX_REQUEST_BYTES = 1024 * 1024

export type Command =
  | { kind: 'start' | 'stop' }
  | { kind: 'sources'; input: Source }
  | { kind: 'discover'; input: { location: string } }
  | { kind: 'prepare'; input: { id: string; consent: true; manifestText?: string } }
  | { kind: 'rank'; input: Dates }
  | { kind: 'export'; input: { rankId: string; groupIds: string[] } }
  | { kind: 'task'; id: string; action: TaskAction }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isState(body: unknown): body is LetterState {
  return isRecord(body) && typeof body.running === 'boolean' && Array.isArray(body.sources) &&
    Array.isArray(body.tasks) && Array.isArray(body.savedLetters)
}

async function request(path: string, options: RequestInit): Promise<LetterState> {
  const response = await fetch(ROOT + '/api' + path, {
    cache: 'no-store',
    credentials: 'same-origin',
    ...options,
  })
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok || !isState(body)) {
    const error = isRecord(body) && typeof body.error === 'string'
      ? body.error
      : '请求失败（HTTP ' + response.status + '）'
    throw new Error(error)
  }
  return body
}

export function getState(signal: AbortSignal) {
  return request('/state', { signal })
}

export function postCommand(command: Command, signal: AbortSignal) {
  let path = '/' + command.kind
  if (command.kind === 'task') path = '/tasks/' + encodeURIComponent(command.id) + '/' + command.action
  if (command.kind === 'discover') path = '/sources/discover'
  const body = JSON.stringify('input' in command ? command.input : {})
  if (command.kind === 'prepare' && new Blob([body]).size > MAX_REQUEST_BYTES) {
    throw new Error('读取配置文件过大，请选择较小的 JSON 文件')
  }
  return request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Year-End-Letter': '1' },
    body,
    signal,
  })
}

export function rankingActive(rank?: RankJob) {
  return rank?.status === 'queued' || rank?.status === 'running'
}

export function taskActive(task: TaskSummary) {
  return task.status === 'exporting' || task.status === 'writing'
}
