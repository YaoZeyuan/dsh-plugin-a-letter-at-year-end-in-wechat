import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join, normalize } from 'node:path'
import { prepareAutomaticReading, type AutomaticReadingResult } from '../reader/dist/accounts/automatic-keys.js'
import { avatarResource } from '../reader/dist/messages/message-structured.js'
import * as data from './data.js'
import { fallbackLetterFont, importLetterFont, letterFontFile } from './letter-font.js'
import { renderLetter } from './letter-html.js'
import { discoverSources, discoverSourcesAt } from './local-sources.js'
import type {
  AccountProfile, AnnualBounds, ExportProgress, LetterConversation, LetterInput, LetterState, QuickLetterSummary, RankGroup,
  RankJob, RankProgress, ReadSource, Source, StoredSource, Task, TaskSummary,
} from './contracts.js'

export const MATERIALS = '聊天记录'
export const LETTER = '来信.html'
const QUICK = '快速版'
const LETTER_PROMPT = '写信提示词.md'
const manifestLimit = 4 * 1024 * 1024
const preparationTimeout = 120_000
export const isId = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)

export function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status })
}

function requiredText(value: unknown, length: number, field: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > length || /[\x00-\x1F]/u.test(value)) {
    fail(422, '请核对' + field)
  }
  return value.trim()
}

function sourceValues(input: Record<string, unknown>): Source {
  const account = requiredText(input.account, 256, '账号')
  if (/[\\/]/u.test(account) || account === '.' || account === '..') fail(422, '请填写微信账号标识')
  const databasePath = requiredText(input.databasePath, 4096, '资料目录')
  const manifestPath = input.manifestPath ? requiredText(input.manifestPath, 4096, '读取清单') : undefined
  if (!isAbsolute(databasePath) || (manifestPath && !isAbsolute(manifestPath))) fail(422, '请填写本机资料的绝对路径')
  return { account, databasePath, manifestPath }
}

function sourcePathKey(path: string): string {
  const normalized = normalize(path)
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function sameSource(left: Source, right: Source): boolean {
  return left.account === right.account && sourcePathKey(left.databasePath) === sourcePathKey(right.databasePath)
}

async function readManifest(path: string, signal: AbortSignal): Promise<Buffer> {
  if (!isAbsolute(path) || /^[/\\]{2}/u.test(path)) fail(422, '请选择本机已有的读取清单')
  signal.throwIfAborted()
  const handle = await open(path, 'r')
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size < 1 || info.size > manifestLimit) fail(422, '读取清单文件大小无效')
    const bytes = Buffer.alloc(info.size + 1)
    try {
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
      signal.throwIfAborted()
      if (bytesRead !== info.size) fail(422, '读取清单在读取期间发生了变化，请重试')
      return bytes.subarray(0, bytesRead)
    } catch (error) {
      bytes.fill(0)
      throw error
    }
  } finally {
    await handle.close()
  }
}

function accountProfile(value: unknown): AccountProfile | undefined {
  if (!isRecord(value) || typeof value.label !== 'string') return
  const label = value.label.trim()
  if (!label || label.length > 256 || /[\x00-\x1F]/u.test(label)) return
  const avatarUrl = typeof value.avatarUrl === 'string' && value.avatarUrl.length <= 4096
    ? avatarResource(value.avatarUrl) : ''
  return { label, ...(avatarUrl ? { avatarUrl } : {}) }
}

function calendarDate(value: unknown): number {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(422, '请输入起止日期')
  const timestamp = Date.parse(value + 'T00:00:00+08:00')
  if (!Number.isFinite(timestamp) || new Date(timestamp + 28800000).toISOString().slice(0, 10) !== value) {
    fail(422, '日期无效')
  }
  return timestamp
}

export function dateBounds(start: unknown, end: unknown): AnnualBounds {
  const from = calendarDate(start)
  const to = calendarDate(end)
  if (from > to) fail(422, '结束日期不得早于开始日期')
  return { start: from, end: to + 86400000 }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function errorCode(error: unknown): string | undefined {
  return isRecord(error) && typeof error.code === 'string' ? error.code : undefined
}

async function readJson(path: string, missing: unknown): Promise<unknown> {
  try { return JSON.parse(await readFile(path, 'utf8')) }
  catch (error) {
    if (errorCode(error) === 'ENOENT') return missing
    throw error
  }
}

async function save(path: string, contents: string): Promise<void> {
  const temporary = path + '.partial-' + randomUUID()
  try {
    await writeFile(temporary, contents, { flag: 'wx', mode: 0o600 })
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

async function fileExists(path: string): Promise<boolean> {
  return (await lstat(path).catch(() => undefined))?.isFile() === true
}

function message(error: unknown, fallback: string): string {
  if (!isRecord(error) || typeof error.message !== 'string' || errorCode(error)) return fallback
  return error.message.slice(0, 350) || fallback
}

function readStoredSource(value: unknown): StoredSource | undefined {
  if (!isRecord(value) || !isId(value.id) || typeof value.account !== 'string' ||
      typeof value.databasePath !== 'string' || !isAbsolute(value.databasePath)) return undefined
  return {
    id: value.id,
    account: value.account,
    databasePath: value.databasePath,
    manifestPath: typeof value.manifestPath === 'string' ? value.manifestPath : undefined,
    label: typeof value.label === 'string' ? value.label : value.account,
  }
}

function readTaskStatus(value: unknown): TaskSummary['status'] | undefined {
  switch (value) {
    case 'exporting':
    case 'ready':
    case 'writing':
    case 'submitted':
    case 'completed':
    case 'failed':
    case 'cancelled':
      return value
    default:
      return undefined
  }
}

function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/u.test(value)
}

function readQuickLetter(value: unknown): QuickLetterSummary | undefined {
  if (!isRecord(value)) return
  const { status, stage, error } = value
  if (status !== 'writing' && status !== 'completed' && status !== 'failed' && status !== 'cancelled') return
  return {
    status, hasLetter: false,
    stage: stage === 'reading' || stage === 'writing' || stage === 'rendering' ? stage : undefined,
    error: typeof error === 'string' ? error : undefined,
  }
}

function readTask(value: unknown, id: string): Task | undefined {
  if (!isRecord(value) || value.id !== id || !isId(value.sourceId) || typeof value.createdAt !== 'string') return undefined
  const status = readTaskStatus(value.status)
  if (!status) return undefined
  const handoff = value.handoff
  return {
    id, sourceId: value.sourceId, status, createdAt: value.createdAt,
    title: typeof value.title === 'string' ? value.title : '岁末来信',
    error: typeof value.error === 'string' ? value.error : undefined,
    hasMaterials: false,
    hasLetter: false,
    quick: readQuickLetter(value.quick),
    handoff: isRecord(handoff) && isSessionId(handoff.sessionId) && isId(handoff.requestId) && typeof handoff.accepted === 'boolean'
      ? { sessionId: handoff.sessionId, requestId: handoff.requestId, accepted: handoff.accepted }
      : undefined,
  }
}

interface WorkOptions<Progress> {
  signal: AbortSignal
  onProgress: (progress: Progress) => void
}

interface Backend {
  verifySource(source: ReadSource, options: { signal: AbortSignal }): Promise<AccountProfile>
  rankGroups(source: ReadSource, bounds: AnnualBounds, options: WorkOptions<RankProgress>): Promise<RankGroup[]>
  exportGroups(source: ReadSource, bounds: AnnualBounds, groups: RankGroup[], target: string,
    options: WorkOptions<ExportProgress>): Promise<unknown>
}

type AutomaticKeys = (source: ReadSource, signal: AbortSignal) => Promise<AutomaticReadingResult>

interface ServiceOptions {
  dataDir: string
  startSupported?: boolean
  conversation?: LetterConversation
  quickWriter?: { available(): boolean; write(input: LetterInput): Promise<string> }
  backend?: Backend
  discover?: () => Promise<StoredSource[]>
  automaticKeys?: AutomaticKeys
}

interface ActiveTask {
  kind: 'rank' | 'export' | 'quick'
  id: string
  controller: AbortController
  done: Promise<void>
}

export class LetterService {
  #root: string
  readonly #startSupported: boolean
  #conversation: ServiceOptions['conversation']
  #quickWriter: ServiceOptions['quickWriter']
  #hasFont = false
  #backend: Backend
  #discover: NonNullable<ServiceOptions['discover']>
  #automaticKeys: AutomaticKeys
  #discovered: StoredSource[] = []
  #sources: StoredSource[] = []
  #profiles = new Map<string, AccountProfile>()
  #profileWrites = Promise.resolve()
  #tasks = new Map<string, Task>()
  #selected: string | undefined
  #verified: LetterState['verified']
  #prepared?: ReadSource & { id: string }
  #preparing?: AbortController
  #prepareNotice?: string
  #rank: RankJob | undefined
  #running = false
  #validating = false
  #active: ActiveTask | undefined
  #mutations: Promise<unknown> = Promise.resolve()

  constructor({
    dataDir, startSupported = true, conversation, quickWriter, backend = data, discover = discoverSources, automaticKeys,
  }: ServiceOptions) {
    if (!isAbsolute(dataDir)) throw new Error('岁末来信数据目录须为绝对路径')
    this.#root = dataDir
    this.#startSupported = startSupported
    this.#conversation = conversation
    this.#quickWriter = quickWriter
    this.#backend = backend
    this.#discover = discover
    this.#automaticKeys = automaticKeys ?? ((source, signal) => prepareAutomaticReading(source, dataDir, signal))
  }

  #folder(id: string): string { return join(this.#root, 'tasks', id) }

  #saveTask(task: Task): Promise<void> {
    return save(join(this.#folder(task.id), 'task.json'), JSON.stringify(task, null, 2) + '\n')
  }

  async #transition(task: Task, changes: Partial<Task>): Promise<void> {
    const updated = { ...task, ...changes }
    await this.#saveTask(updated)
    Object.assign(task, updated)
  }

  #session() {
    if (!this.#running) fail(409, '请先启动岁末来信')
  }

  #accounts() {
    const configured = new Set(this.#sources.map(source => sourcePathKey(source.databasePath)))
    return [...this.#sources, ...this.#discovered.filter(source => !configured.has(sourcePathKey(source.databasePath)))]
  }

  async #loadProfiles() {
    await this.#profileWrites
    const saved = await readJson(join(this.#root, 'account-profiles.json'), {}).catch(() => ({}))
    this.#profiles.clear()
    if (!isRecord(saved)) return
    for (const [id, value] of Object.entries(saved)) {
      const profile = accountProfile(value)
      if (isId(id) && profile) this.#profiles.set(id, profile)
    }
  }

  #rememberProfile(source: StoredSource, value: unknown) {
    const found = accountProfile(value)
    if (!found || (found.label === source.account && !found.avatarUrl)) return
    const previous = this.#profiles.get(source.id)
    const profile = { ...previous, ...found }
    if (profile.label === previous?.label && profile.avatarUrl === previous?.avatarUrl) return
    this.#profiles.set(source.id, profile)
    this.#profileWrites = this.#profileWrites.then(() =>
      save(join(this.#root, 'account-profiles.json'), JSON.stringify(Object.fromEntries(this.#profiles), null, 2) + '\n'),
    ).catch(() => {})
  }

  #clearPreparation() {
    this.#prepared?.manifestBytes?.fill(0)
    this.#prepared = this.#verified = this.#rank = undefined
    this.#prepareNotice = undefined
  }

  #source() {
    const source = this.#prepared
    if (!source || source.id !== this.#selected) fail(409, '请先授权并准备读取当前账号')
    return source
  }

  #idle() {
    if (this.#active) fail(409, '请等待当前任务完成或取消后再操作')
  }

  #task(id: unknown): Task {
    if (!isId(id)) fail(404, '没有找到这封来信')
    const source = this.#source()
    const task = this.#tasks.get(id)
    if (!task || task.sourceId !== source.id) fail(404, '当前账号没有这封来信')
    return task
  }

  state(): LetterState {
    const verified = this.#verified
    const sorted = [...this.#tasks.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    const tasks = sorted.filter(task => task.sourceId === verified?.id)
      .map(({ id, title, status, stage, progress, error, hasMaterials, hasLetter, createdAt, handoff, quick }): TaskSummary =>
        ({ id, title, status: hasLetter ? 'completed' : status, stage, progress, error, hasMaterials, hasLetter, createdAt, quick,
          sessionId: handoff?.accepted ? handoff.sessionId : undefined }))
    const savedLetters = sorted.filter(task => task.hasLetter || task.quick?.hasLetter)
      .map(({ id, title, createdAt, hasLetter, handoff, quick }): TaskSummary =>
      ({ id, title, status: 'completed', hasLetter, hasMaterials: false, createdAt, quick,
        sessionId: handoff?.accepted ? handoff.sessionId : undefined }))
    return {
      running: this.#running,
      startSupported: this.#startSupported,
      sources: this.#running ? this.#accounts().map(({ id, account, label }) => ({
        id, account, label, ...this.#profiles.get(id),
      })) : [],
      selectedId: this.#selected, verified, validating: this.#validating, prepareNotice: this.#prepareNotice,
      rank: this.#rank, tasks, savedLetters, hasFont: this.#hasFont,
      quickAvailable: this.#quickWriter?.available() ?? false,
    }
  }

  async #letterPath(task: Task, mode: 'free' | 'quick'): Promise<string | undefined> {
    const directory = this.#folder(task.id)
    const folder = await lstat(directory).catch(() => undefined)
    if (!folder?.isDirectory()) return
    const parent = mode === 'quick' ? join(directory, QUICK) : directory
    if (mode === 'quick' && !(await lstat(parent).catch(() => undefined))?.isDirectory()) return
    const file = join(parent, LETTER)
    const info = await lstat(file).catch(() => undefined)
    if (info?.isFile() && info.size > 0) return file
  }

  async refreshState(): Promise<LetterState> {
    const tasks = [...this.#tasks.values()].filter(task => task.handoff?.accepted)
    await Promise.all(tasks.map(async task => { task.hasLetter = !!await this.#letterPath(task, 'free') }))
    return this.state()
  }

  async loadHistory(repair = false) {
    this.#hasFont = await fileExists(join(this.#root, letterFontFile))
    const tasks = new Map<string, Task>()
    const entries = await readdir(join(this.#root, 'tasks'), { withFileTypes: true }).catch(error => {
      if (!repair && errorCode(error) === 'ENOENT') return []
      throw error
    })
    for (const entry of entries) {
      if (!entry.isDirectory() || !isId(entry.name)) continue
      const saved = await readJson(join(this.#folder(entry.name), 'task.json'), undefined).catch(() => undefined)
      const task = readTask(saved, entry.name)
      if (!task) continue
      if (repair) task.hasMaterials = await fileExists(join(this.#folder(task.id), MATERIALS, '导出索引.txt'))
      task.hasLetter = !!await this.#letterPath(task, 'free')
      let repaired = false
      if (repair && (task.status === 'exporting' || task.status === 'writing')) {
        task.status = 'failed'
        task.error = '服务上次退出时任务尚未完成'
        task.stage = undefined
        task.progress = undefined
        repaired = true
      }
      if (task.quick) {
        const quick = task.quick
        quick.hasLetter = !!await this.#letterPath(task, 'quick')
        if (quick.hasLetter && quick.status !== 'completed') {
          task.quick = { status: 'completed', hasLetter: true }
          repaired = true
        } else if (!quick.hasLetter && (quick.status === 'writing' || quick.status === 'completed')) {
          task.quick = { status: 'failed', stage: quick.stage, hasLetter: false,
            error: quick.status === 'writing' ? '上次写信未完成，可以继续生成' : '找不到快速版来信，可以重新生成' }
          repaired = true
        }
      }
      if (repair && repaired) await this.#saveTask(task)
      tasks.set(task.id, task)
    }
    this.#tasks = tasks
  }

  async #start() {
    if (!this.#startSupported) fail(501, '岁末来信目前仅支持在 Windows x64 上启动')
    if (this.#running) return
    await mkdir(join(this.#root, 'tasks'), { recursive: true, mode: 0o700 })
    const sources = await readJson(join(this.#root, 'sources.json'), [])
    if (!Array.isArray(sources)) fail(422, '本机账号配置格式无效')
    this.#sources = sources.map(readStoredSource).filter(source => source !== undefined)
    this.#discovered = await this.#discover()
    await this.#loadProfiles()
    await this.loadHistory(true)
    this.#running = true
  }

  async #stop() {
    const active = this.#active
    if (active) {
      active.controller.abort()
      await active.done
    }
    this.#running = false
    this.#clearPreparation()
    this.#selected = undefined
    await this.#profileWrites
  }

  async #addSource(input: Record<string, unknown>): Promise<void> {
    this.#idle()
    const values = sourceValues(input)
    const previous = this.#sources.find(source => source.account === values.account &&
      source.databasePath === values.databasePath && source.manifestPath === values.manifestPath)
    const detected = this.#discovered.find(item => item.account === values.account && item.databasePath === values.databasePath)
    const seen = this.#sources.some(item => item.id === detected?.id)
    const source = previous ?? { ...values, id: detected && !seen ? detected.id : randomUUID(), label: values.account }
    if (!previous) {
      const sources = [...this.#sources, source]
      await save(join(this.#root, 'sources.json'), JSON.stringify(sources, null, 2) + '\n')
      this.#sources = sources
    }
    this.#selected = source.id
    this.#clearPreparation()
  }

  async #discoverAt(input: Record<string, unknown>): Promise<void> {
    this.#idle()
    const location = requiredText(input.location, 4096, '微信位置')
    if (!isAbsolute(location)) fail(422, '请选择本机微信的绝对路径')
    const detected = await discoverSourcesAt(location)
    if (!detected.length) fail(404, '该位置未找到支持的微信消息库。请选择微信设置中的文件管理目录，或手动添加资料。')

    const known = new Set(this.#sources.map(source => sourcePathKey(source.databasePath)))
    const additions: StoredSource[] = []
    for (const source of detected) {
      const key = sourcePathKey(source.databasePath)
      if (known.has(key)) continue
      known.add(key)
      additions.push(source)
    }
    if (additions.length) {
      const sources = [...this.#sources, ...additions]
      await save(join(this.#root, 'sources.json'), JSON.stringify(sources, null, 2) + '\n')
      this.#sources = sources
    }
    const firstPath = sourcePathKey(detected[0].databasePath)
    const matching = this.#sources.filter(source => sourcePathKey(source.databasePath) === firstPath)
    this.#selected = (matching.find(source => source.id === this.#selected) ?? matching[0]).id
    if (this.#verified?.id !== this.#selected) this.#clearPreparation()
  }

  async #prepare(input: Record<string, unknown>): Promise<LetterState> {
    if (input.consent !== true) fail(403, '请先确认本次微信资料读取授权')
    const source = this.#accounts().find(item => item.id === input.id)
    if (!source) fail(404, '请先添加该账号的本机资料')
    const manual = input.manifestText !== undefined
    if (manual && (typeof input.manifestText !== 'string' || !input.manifestText.trim()
        || Buffer.byteLength(input.manifestText) > manifestLimit)) fail(422, '请选择有效的读取清单 JSON')
    if (this.#active?.kind === 'rank') {
      const active = this.#active
      active.controller.abort()
      await active.done
    }
    this.#idle()
    this.#selected = source.id
    this.#clearPreparation()
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(preparationTimeout)])
    this.#preparing = controller
    this.#validating = true
    let bytes: Buffer | undefined
    let prepared: ReadSource & { id: string } | undefined
    let verifiedResult: AccountProfile | undefined
    let fallback: string | undefined
    const fallbackNotice = (note?: string) => !note || note === '未找到需要密钥的加密数据库。'
      ? '未能自动取得数据库密钥，请确认微信已登录并保持运行后重试，或选择已有的授权读取配置。'
      : note
    try {
      if (manual) {
        bytes = Buffer.from(input.manifestText as string, 'utf8')
        prepared = { id: source.id, account: source.account, databasePath: source.databasePath, manifestBytes: bytes }
        verifiedResult = await this.#backend.verifySource(prepared, { signal })
      } else {
        let configuredFailed = false
        let notice: string | undefined
        const path = source.manifestPath ?? this.#sources.find(item => item.manifestPath && sameSource(item, source))?.manifestPath
        if (path) {
          try {
            bytes = await readManifest(path, signal)
            prepared = { id: source.id, account: source.account, databasePath: source.databasePath, manifestBytes: bytes }
            verifiedResult = await this.#backend.verifySource(prepared, { signal })
          } catch (error) {
            if (signal.aborted) throw error
            bytes?.fill(0)
            bytes = undefined
            prepared = undefined
            configuredFailed = true
            notice = message(error, '已登记的读取配置暂不可用')
          }
        }
        if (!verifiedResult) {
          let automatic: AutomaticReadingResult | undefined
          try {
            automatic = await this.#automaticKeys({ account: source.account, databasePath: source.databasePath }, signal)
          } catch (error) {
            if (signal.aborted) throw error
            fallback = fallbackNotice(message(error, '未能自动读取本机数据库密钥'))
          }
          signal.throwIfAborted()
          if (!fallback) {
            if (automatic?.state === 'ready') {
              bytes = automatic.manifestBytes
              notice = automatic.note ?? notice
            } else if (automatic?.state === 'incomplete' || configuredFailed) {
              fallback = fallbackNotice(automatic?.note ?? notice)
            } else {
              notice = automatic?.note ?? notice
            }
          }
          if (!fallback) {
            prepared = { id: source.id, account: source.account, databasePath: source.databasePath, ...(bytes ? { manifestBytes: bytes } : {}) }
            try {
              verifiedResult = await this.#backend.verifySource(prepared, { signal })
            } catch (error) {
              if (signal.aborted) throw error
              fallback = fallbackNotice(message(error, notice ?? '未能自动验证本机微信资料'))
            }
          }
        }
      }
      if (verifiedResult && prepared) {
        signal.throwIfAborted()
        this.#rememberProfile(source, verifiedResult)
        this.#verified = { id: source.id, label: this.#profiles.get(source.id)?.label || verifiedResult.label || source.label }
        this.#prepared = prepared
        bytes = undefined
      }
    } catch (error) {
      if (signal.aborted) fail(409, '本次读取准备已取消或超时，请重新授权')
      if (!manual) fallback = fallbackNotice(message(error, '未能取得可用的数据库密钥'))
      else fail(422, message(error, '无法使用所选读取清单，请核对账号和资料'))
    } finally {
      bytes?.fill(0)
      this.#validating = false
      this.#preparing = undefined
    }
    if (fallback) {
      this.#prepareNotice = fallback.slice(0, 350)
      return { ...this.state(), prepareFileRequired: true }
    }
    return this.state()
  }

  #launch(kind: ActiveTask['kind'], id: string, execute: (signal: AbortSignal) => Promise<void>,
    rejected: (error: unknown, cancelled: boolean) => void | Promise<void>): void {
    const controller = new AbortController()
    const active: ActiveTask = {
      kind, id, controller,
      done: new Promise<void>(resolve => setImmediate(resolve))
        .then(() => execute(controller.signal))
        .catch(error => rejected(error, controller.signal.aborted))
        .catch(error => console.error('岁末来信任务状态保存失败', errorCode(error) ?? 'UNKNOWN'))
        .finally(() => { if (this.#active === active) this.#active = undefined }),
    }
    this.#active = active
  }

  #rankGroups(input: Record<string, unknown>): void {
    this.#idle()
    const source = this.#source()
    const start = typeof input.start === 'string' ? input.start : ''
    const end = typeof input.end === 'string' ? input.end : ''
    const bounds = dateBounds(start, end)
    const rank: RankJob = { id: randomUUID(), status: 'queued', start, end, progress: { checked: 0, total: 0 }, groups: [] }
    this.#rank = rank
    this.#launch('rank', rank.id, async signal => {
      rank.status = 'running'
      const groups = await this.#backend.rankGroups(source, bounds, {
        signal, onProgress: ({ checked, total }) => { rank.progress = { checked, total } },
      })
      signal.throwIfAborted()
      rank.groups = groups.filter(group => group.count > 0)
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN') || a.id.localeCompare(b.id))
      rank.status = 'completed'
    }, (error, cancelled) => {
      rank.status = cancelled ? 'cancelled' : 'failed'
      if (!cancelled) rank.error = message(error, '统计群聊发言失败')
    })
  }

  async #export(input: Record<string, unknown>): Promise<void> {
    this.#idle()
    const source = this.#source()
    const rank = this.#rank
    if (!rank || rank.status !== 'completed' || rank.id !== input.rankId) fail(409, '请重新统计当前账号的群聊')
    if (!Array.isArray(input.groupIds) || input.groupIds.length < 1) fail(422, '请至少选择一个群聊')
    const selected = new Set<unknown>(input.groupIds)
    const groups = rank.groups.filter(group => selected.has(group.id))
    if (groups.length !== selected.size) fail(422, '所选群聊不属于本次统计')
    const task: Task = { id: randomUUID(), sourceId: source.id, title: rank.start + ' 至 ' + rank.end,
      status: 'exporting', stage: 'planning', createdAt: new Date().toISOString(), hasMaterials: false, hasLetter: false }
    const directory = this.#folder(task.id)
    await mkdir(directory, { mode: 0o700 })
    await this.#saveTask(task)
    this.#tasks.set(task.id, task)
    this.#launch('export', task.id, async signal => {
      await this.#backend.exportGroups(source, dateBounds(rank.start, rank.end), groups, join(directory, MATERIALS), {
        signal,
        onProgress: snapshot => {
          task.stage = snapshot.stage
          task.progress = { checked: snapshot.checked, total: snapshot.total }
        },
      })
      await this.#transition(task, { hasMaterials: true, status: 'ready', stage: undefined, progress: undefined })
    }, (error, cancelled) => this.#failed(task, error, cancelled, '导出 TXT 失败'))
  }

  async #failed(task: Task, error: unknown, cancelled: boolean, fallback: string): Promise<void> {
    await this.#transition(task, {
      status: cancelled ? 'cancelled' : 'failed', stage: undefined, progress: undefined,
      error: cancelled ? undefined : message(error, fallback),
    })
  }

  async #materialDirectory(task: Task): Promise<string> {
    if (!task.hasMaterials) fail(409, '请先完成 TXT 导出')
    const directory = this.#folder(task.id)
    if (!(await lstat(directory).catch(() => undefined))?.isDirectory() ||
        !await fileExists(join(directory, MATERIALS, '导出索引.txt'))) fail(409, '找不到本次 TXT 索引，请重新导出')
    return directory
  }

  async #font(): Promise<string> {
    const path = join(this.#root, letterFontFile)
    return this.#hasFont && await fileExists(path) ? readFile(path, 'utf8') : fallbackLetterFont
  }

  async #writeQuick(id: unknown): Promise<void> {
    const task = this.#task(id)
    if (task.quick?.status === 'writing') return
    if (task.quick?.hasLetter && await this.#letterPath(task, 'quick')) return
    this.#idle()
    const writer = this.#quickWriter
    if (!writer?.available()) fail(503, '当前 DSH 无法使用快速模式，请检查 DSH 模型配置')
    const directory = await this.#materialDirectory(task)
    const output = join(directory, QUICK)
    const recipient = this.#verified?.label
    const pending: QuickLetterSummary = { status: 'writing', stage: 'reading', hasLetter: false }
    await this.#transition(task, { quick: pending })
    this.#launch('quick', task.id, async signal => {
      await mkdir(output, { recursive: true, mode: 0o700 })
      if (!(await lstat(output)).isDirectory()) fail(409, '快速版目录不可写')
      const markdown = await writer.write({ directory, notesDirectory: join(output, '阅读笔记'), recipient,
        dateRange: task.title, signal, onProgress: ({ stage, checked, total }) => {
          if (!signal.aborted) { pending.stage = stage; pending.progress = { checked, total } }
        } })
      signal.throwIfAborted()
      pending.stage = 'rendering'
      pending.progress = undefined
      const fontCss = await this.#font()
      const html = renderLetter(markdown, { fontCss, dateRange: task.title })
      signal.throwIfAborted()
      await save(join(output, LETTER), html)
      await this.#transition(task, { quick: { status: 'completed', hasLetter: true } })
    }, (error, cancelled) => this.#transition(task, { quick: {
      status: cancelled ? 'cancelled' : 'failed', stage: pending.stage, hasLetter: false,
      error: cancelled ? undefined : message(error, '快速模式未完成，可以重试'),
    } }))
  }

  async #handoff(id: unknown): Promise<void> {
    const task = this.#task(id)
    if (task.handoff?.accepted) return
    this.#idle()
    const conversation = this.#conversation
    if (!conversation) fail(503, '当前 DSH 无法创建写信对话')
    const directory = await this.#materialDirectory(task)
    let handoff = task.handoff
    const promptPath = join(directory, LETTER_PROMPT)
    if (!handoff) {
      const label = this.#verified?.label ?? '本人'
      const instructions = await readFile(new URL('./letter-handoff-prompt.md', import.meta.url), 'utf8')
      const prompt = `收信人：${JSON.stringify(label)}\n资料时间：${JSON.stringify(task.title)}\n\n${instructions.trimEnd()}\n`
      await save(join(directory, letterFontFile), await this.#font())
      await save(promptPath, prompt)
      const sessionId = await conversation.create(directory)
      if (!isSessionId(sessionId)) fail(502, 'DSH 未返回有效的写信对话')
      handoff = { sessionId, requestId: randomUUID(), accepted: false }
      // Persist the request identity before sending so a lost reply can be retried in the same conversation.
      await this.#transition(task, { handoff })
    }
    await conversation.send(handoff.sessionId, handoff.requestId, await readFile(promptPath, 'utf8'))
    await this.#transition(task, { handoff: { ...handoff, accepted: true }, status: 'submitted',
      stage: undefined, progress: undefined, error: undefined })
  }

  async #saveFont(value: unknown): Promise<void> {
    if (typeof value !== 'string') fail(422, '请选择包含仓耳今楷字体的 HTML 或 CSS 文件')
    let font: string
    try { font = importLetterFont(value) }
    catch (error) { fail(422, message(error, '未识别到可用的仓耳今楷字体')) }
    await save(join(this.#root, letterFontFile), font)
    this.#hasFont = true
  }

  async artifact(id: unknown, kind: 'letter' | 'folder', mode: 'free' | 'quick' = 'free'): Promise<string> {
    if (!isId(id)) fail(404, '没有找到这封来信')
    const task = kind === 'letter' ? this.#tasks.get(id) : this.#task(id)
    if (!task) fail(404, '没有找到这封来信')
    if (kind === 'letter') {
      const path = mode === 'quick' && !task.quick ? undefined : await this.#letterPath(task, mode)
      if (mode === 'free') task.hasLetter = !!path
      else if (task.quick) task.quick.hasLetter = !!path
      if (!path) fail(409, '请先完成写信')
      return path
    }
    const path = this.#folder(task.id)
    const stat = await lstat(path).catch(() => undefined)
    if (!stat?.isDirectory()) fail(404, '找不到这次任务的本机文件')
    return path
  }

  change(action: string, input: Record<string, unknown> = {}, id?: string): Promise<LetterState> {
    if (action === 'stop') this.#preparing?.abort()
    const run = async () => {
      if (action === 'start') await this.#start()
      else if (action === 'stop') await this.#stop()
      else {
        this.#session()
        if (action === 'sources') await this.#addSource(input)
        else if (action === 'discover') await this.#discoverAt(input)
        else if (action === 'prepare' || action === 'verify') return this.#prepare(input)
        else if (action === 'rank') this.#rankGroups(input)
        else if (action === 'export') await this.#export(input)
        else if (action === 'quick') await this.#writeQuick(id)
        else if (action === 'handoff') await this.#handoff(id)
        else if (action === 'font') await this.#saveFont(input.text)
        else if (action === 'cancel') {
          const task = this.#task(id)
          const active = this.#active
          if (active?.id === task.id) active.controller.abort()
        } else fail(404, '找不到这个操作')
      }
      return this.state()
    }
    const operation = this.#mutations.then(run)
    this.#mutations = operation.catch(() => {})
    return operation
  }
}
