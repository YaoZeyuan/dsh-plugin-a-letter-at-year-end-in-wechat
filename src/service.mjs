import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import * as data from './data.mjs'
import { renderLetter } from './letter-html.mjs'
import { discoverSources } from './local-sources.mjs'

export const MATERIALS = '聊天记录'
export const LETTER = '来信.html'
export const isId = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)

export function fail(status, message) {
  throw Object.assign(new Error(message), { status })
}

function requiredText(value, length, field) {
  if (typeof value !== 'string' || !value.trim() || value.length > length || /[\x00-\x1F]/u.test(value)) {
    fail(422, '请核对' + field)
  }
  return value.trim()
}

function sourceValues(input) {
  const account = requiredText(input.account, 256, '账号')
  if (/[\\/]/u.test(account) || account === '.' || account === '..') fail(422, '请填写微信账号标识')
  const databasePath = requiredText(input.databasePath, 4096, '资料目录')
  const manifestPath = input.manifestPath ? requiredText(input.manifestPath, 4096, '读取清单') : undefined
  if (!isAbsolute(databasePath) || (manifestPath && !isAbsolute(manifestPath))) fail(422, '请填写本机资料的绝对路径')
  return { account, databasePath, manifestPath }
}

function calendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(422, '请输入起止日期')
  const timestamp = Date.parse(value + 'T00:00:00+08:00')
  if (!Number.isFinite(timestamp) || new Date(timestamp + 28800000).toISOString().slice(0, 10) !== value) {
    fail(422, '日期无效')
  }
  return timestamp
}

export function dateBounds(start, end) {
  const from = calendarDate(start)
  const to = calendarDate(end)
  if (from > to) fail(422, '结束日期不得早于开始日期')
  return { start: from, end: to + 86400000 }
}

async function readJson(path, missing) {
  try { return JSON.parse(await readFile(path, 'utf8')) }
  catch (error) {
    if (error.code === 'ENOENT') return missing
    throw error
  }
}

async function save(path, contents) {
  const temporary = path + '.partial-' + randomUUID()
  try {
    await writeFile(temporary, contents, { flag: 'wx', mode: 0o600 })
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

async function fileExists(path) {
  return (await lstat(path).catch(() => undefined))?.isFile() === true
}

function message(error, fallback) {
  if (typeof error?.message !== 'string' || error.code) return fallback
  return error.message.slice(0, 350) || fallback
}

export class LetterService {
  #root
  #generate
  #backend
  #discover
  #discovered = []
  #sources = []
  #tasks = new Map()
  #selected
  #verified
  #rank
  #running = false
  #validating = false
  #active
  #mutations = Promise.resolve()

  constructor({ dataDir, generate, backend = data, discover = discoverSources }) {
    if (!isAbsolute(dataDir)) throw new Error('岁末来信数据目录须为绝对路径')
    this.#root = dataDir
    this.#generate = generate
    this.#backend = backend
    this.#discover = discover
  }

  #folder(id) { return join(this.#root, 'tasks', id) }

  #saveTask(task) {
    return save(join(this.#folder(task.id), 'task.json'), JSON.stringify(task, null, 2) + '\n')
  }

  async #transition(task, changes) {
    const updated = { ...task, ...changes }
    await this.#saveTask(updated)
    Object.assign(task, updated)
  }

  #session() {
    if (!this.#running) fail(409, '请先启动岁末来信')
  }

  #accounts() {
    const configured = new Set(this.#sources.map(source => source.databasePath.toLowerCase()))
    return [...this.#sources, ...this.#discovered.filter(source => !configured.has(source.databasePath.toLowerCase()))]
  }

  #source() {
    const source = this.#accounts().find(item => item.id === this.#selected)
    if (!source || this.#verified?.id !== source.id) fail(409, '请先验证当前读取账号')
    return source
  }

  #idle() {
    if (this.#active) fail(409, '请等待当前任务完成或取消后再操作')
  }

  #task(id) {
    if (!isId(id)) fail(404, '没有找到这封来信')
    const source = this.#source()
    const task = this.#tasks.get(id)
    if (!task || task.sourceId !== source.id) fail(404, '当前账号没有这封来信')
    return task
  }

  state() {
    const tasks = this.#verified ? [...this.#tasks.values()]
      .filter(task => task.sourceId === this.#verified.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(({ id, title, status, stage, progress, error, hasMaterials, hasLetter, createdAt }) =>
        ({ id, title, status, stage, progress, error, hasMaterials, hasLetter, createdAt })) : []
    return {
      running: this.#running,
      sources: this.#running ? this.#accounts().map(({ id, account, label }) => ({ id, account, label })) : [],
      selectedId: this.#selected, verified: this.#verified, validating: this.#validating, rank: this.#rank, tasks,
    }
  }

  async #start() {
    if (this.#running) return
    await mkdir(join(this.#root, 'tasks'), { recursive: true, mode: 0o700 })
    const sources = await readJson(join(this.#root, 'sources.json'), [])
    if (!Array.isArray(sources)) fail(422, '本机账号配置格式无效')
    this.#sources = sources.filter(item => isId(item?.id) && typeof item.account === 'string' &&
      typeof item.databasePath === 'string' && isAbsolute(item.databasePath))
    this.#discovered = await this.#discover()
    this.#tasks.clear()
    const entries = await readdir(join(this.#root, 'tasks'), { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory() || !isId(entry.name)) continue
      const task = await readJson(join(this.#folder(entry.name), 'task.json'), undefined).catch(() => undefined)
      if (!task || task.id !== entry.name || !isId(task.sourceId) || typeof task.createdAt !== 'string') continue
      task.hasMaterials = await fileExists(join(this.#folder(task.id), MATERIALS, '导出索引.txt'))
      task.hasLetter = await fileExists(join(this.#folder(task.id), LETTER))
      if (task.status === 'exporting' || task.status === 'writing') {
        task.status = 'failed'
        task.error = '服务上次退出时任务尚未完成'
        task.stage = undefined
        task.progress = undefined
        await this.#saveTask(task)
      }
      this.#tasks.set(task.id, task)
    }
    this.#running = true
  }

  async #stop() {
    const active = this.#active
    if (active) {
      active.controller.abort()
      await active.done
    }
    this.#running = false
    this.#selected = this.#rank = this.#verified = undefined
  }

  async #addSource(input) {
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
    this.#verified = this.#rank = undefined
  }

  async #verify(id) {
    if (this.#active?.kind === 'rank') {
      const active = this.#active
      active.controller.abort()
      await active.done
    }
    this.#idle()
    const source = this.#accounts().find(item => item.id === id)
    if (!source) fail(404, '请先添加该账号的本机资料')
    this.#selected = source.id
    this.#verified = this.#rank = undefined
    this.#validating = true
    try {
      const verified = await this.#backend.verifySource(source, { signal: AbortSignal.timeout(30_000) })
      this.#verified = { id: source.id, label: verified.label || source.label }
    } catch (error) {
      fail(422, message(error, '无法读取该账号的本机资料'))
    } finally {
      this.#validating = false
    }
  }

  #launch(kind, id, execute, rejected) {
    const controller = new AbortController()
    const active = { kind, id, controller }
    this.#active = active
    active.done = new Promise(resolve => setImmediate(resolve))
      .then(() => execute(controller.signal))
      .catch(error => rejected(error, controller.signal.aborted))
      .catch(error => console.error('岁末来信任务状态保存失败', error?.code ?? 'UNKNOWN'))
      .finally(() => { if (this.#active === active) this.#active = undefined })
  }

  #rankGroups(input) {
    this.#idle()
    const source = this.#source()
    const { start, end } = input
    const bounds = dateBounds(start, end)
    const rank = { id: randomUUID(), status: 'queued', start, end, progress: { checked: 0, total: 0 }, groups: [] }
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

  async #export(input) {
    this.#idle()
    const source = this.#source()
    const rank = this.#rank
    if (!rank || rank.status !== 'completed' || rank.id !== input.rankId) fail(409, '请重新统计当前账号的群聊')
    if (!Array.isArray(input.groupIds) || input.groupIds.length < 1) fail(422, '请至少选择一个群聊')
    const selected = new Set(input.groupIds)
    const groups = rank.groups.filter(group => selected.has(group.id))
    if (groups.length !== selected.size) fail(422, '所选群聊不属于本次统计')
    const task = { id: randomUUID(), sourceId: source.id, title: rank.start + ' 至 ' + rank.end,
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

  async #failed(task, error, cancelled, fallback) {
    await this.#transition(task, {
      status: cancelled ? 'cancelled' : 'failed', stage: undefined, progress: undefined,
      error: cancelled ? undefined : message(error, fallback),
    })
  }

  async #write(id) {
    this.#idle()
    const task = this.#task(id)
    if (!task.hasMaterials) fail(409, '请先完成 TXT 导出')
    const directory = this.#folder(id)
    if (!await fileExists(join(directory, MATERIALS, '导出索引.txt'))) fail(409, '找不到本次 TXT 索引，请重新导出')
    await this.#transition(task, { status: 'writing', stage: 'reading', error: undefined })
    this.#launch('write', id, async signal => {
      const result = await this.#generate({ directory, signal, onProgress: snapshot => {
        task.stage = snapshot.stage
        task.progress = { checked: snapshot.checked, total: snapshot.total }
      } })
      signal.throwIfAborted()
      const markup = renderLetter(result)
      await save(join(directory, LETTER), markup)
      await this.#transition(task, { status: 'completed', stage: undefined, progress: undefined, hasLetter: true })
    }, (error, cancelled) => this.#failed(task, error, cancelled, '写信失败，可以使用原来的 TXT 重试'))
  }

  async artifact(id, kind) {
    this.#session()
    const task = this.#task(id)
    if (kind === 'letter' && !task.hasLetter) fail(409, '请先完成写信')
    const path = kind === 'letter' ? join(this.#folder(id), LETTER) : this.#folder(id)
    const stat = await lstat(path).catch(() => undefined)
    if (!(kind === 'letter' ? stat?.isFile() : stat?.isDirectory())) fail(404, '找不到这次任务的本机文件')
    return path
  }

  change(action, input = {}, id) {
    const run = async () => {
      if (action === 'start') await this.#start()
      else if (action === 'stop') await this.#stop()
      else {
        this.#session()
        if (action === 'sources') await this.#addSource(input)
        else if (action === 'verify') await this.#verify(input.id)
        else if (action === 'rank') this.#rankGroups(input)
        else if (action === 'export') await this.#export(input)
        else if (action === 'write') await this.#write(id)
        else if (action === 'cancel') {
          this.#task(id)
          if (this.#active?.id === id) this.#active.controller.abort()
        } else fail(404, '找不到这个操作')
      }
      return this.state()
    }
    const operation = this.#mutations.then(run)
    this.#mutations = operation.catch(() => {})
    return operation
  }
}
