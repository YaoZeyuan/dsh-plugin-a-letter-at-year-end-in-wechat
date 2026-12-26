import type { LetterState, RankJob, TaskSummary } from '../../src/contracts.js'

export const ROOT = import.meta.env.BASE_URL.replace(/\/$/, '')

export interface Dates {
  start: string
  end: string
}

export type TaskAction = 'quick' | 'handoff' | 'cancel' | 'folder'
export const MAX_REQUEST_BYTES = 1024 * 1024

export type Command =
  | { kind: 'delete'; id: string; input: { confirm: true } }
  | { kind: 'start' | 'stop' | 'detect' }
  | { kind: 'discover'; input: { location: string } }
  | { kind: 'prepare'; input: { id: string; consent: true; manifestText?: string } }
  | { kind: 'logout'; input: { id: string } }
  | { kind: 'rank'; input: Dates }
  | { kind: 'export'; input: { rankId: string; groupIds: string[]; mode?: 'quick' | 'free' } }
  | { kind: 'resume'; id: string; input: { mode: 'quick' | 'free' } }
  | { kind: 'task'; id: string; action: TaskAction }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function hasStateFields(body: unknown): body is Record<string, unknown> {
  return isRecord(body) && typeof body.running === 'boolean' && Array.isArray(body.sources) &&
    Array.isArray(body.tasks)
}

function isState(body: unknown): body is LetterState {
  return hasStateFields(body) && Array.isArray(body.savedLetters) && typeof body.startSupported === 'boolean'
}

async function request(path: string, options: RequestInit) {
  const response = await fetch(ROOT + '/api' + path, {
    cache: 'no-store',
    credentials: 'same-origin',
    ...options,
  })
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const error = isRecord(body) && typeof body.error === 'string'
      ? body.error
      : '请求失败（HTTP ' + response.status + '）'
    throw new Error(error)
  }
  return { body, response }
}

async function requestState(path: string, options: RequestInit): Promise<LetterState> {
  const { body, response } = await request(path, options)
  if (!isState(body)) {
    if (hasStateFields(body)) {
      throw new Error('岁末来信的页面和宿主版本不一致。请完全退出并重新打开 DSH。')
    }
    const mediaType = response.headers.get('content-type') ?? ''
    if (mediaType.includes('text/html')) {
      throw new Error('状态接口返回了网页。请在 DSH 中重载岁末来信插件后重试。')
    }
    throw new Error('岁末来信返回了无效的服务状态。请重载插件后重试。')
  }
  return body
}

export function getState(signal: AbortSignal) {
  return requestState('/state', { signal })
}

function post(body: string, signal: AbortSignal): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Year-End-Letter': '1' }, body, signal }
}

export function postCommand(command: Command, signal: AbortSignal) {
  let path = '/' + command.kind
  if (command.kind === 'resume' || command.kind === 'delete') {
    path = '/tasks/' + encodeURIComponent(command.id) + '/' + command.kind
  }
  if (command.kind === 'task') path = '/tasks/' + encodeURIComponent(command.id) + '/' + command.action
  if (command.kind === 'discover') path = '/sources/discover'
  const body = JSON.stringify('input' in command ? command.input : {})
  if (command.kind === 'prepare' && new Blob([body]).size > MAX_REQUEST_BYTES) {
    throw new Error('读取配置文件过大，请选择较小的 JSON 文件')
  }
  return requestState(path, post(body, signal))
}

export function rankingActive(rank?: RankJob) {
  return rank?.status === 'queued' || rank?.status === 'running'
}

export function taskActive(task: TaskSummary) {
  return task.status === 'exporting' || task.status === 'writing' || task.quick?.status === 'writing'
}
