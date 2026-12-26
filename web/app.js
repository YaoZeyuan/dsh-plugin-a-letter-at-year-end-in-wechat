import { chooseByCount, chooseByCoverage, rankGroups, selectionCounts } from './selection.js'

const root = '/wechat-year-end-letter'
const element = id => document.getElementById(id)
const count = new Intl.NumberFormat('zh-CN')
const kilobytes = new Intl.NumberFormat('zh-CN', { style: 'unit', unit: 'kilobyte', maximumFractionDigits: 1 })
const percentage = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2, style: 'percent' })
const today = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date())
const dateTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short',
})
const taskLabels = {
  exporting: '正在导出', ready: 'TXT 已就绪', writing: '正在写信',
  completed: '已成信', failed: '失败', cancelled: '已取消',
}

const from = element('from')
const through = element('through')
const account = element('account')
const preset = element('preset')
const search = element('search')
const taskNodes = new Map()

let state
let operation = ''
let refreshTimer
let refreshController
let syncVersion = 0
let chosenAccount = ''
let accountChanged = false
let presentedRank = ''
let accountList = ''
let groups = []
let selected = new Set()

from.value = today.slice(0, 4) + '-01-01'
through.value = today

function notice(target, text) {
  target.textContent = text
  target.hidden = !text
}

function showError(text) {
  notice(element('page-error'), text)
}

function showProgress(target, active, progress) {
  target.hidden = !active
  if (!active) return
  if (Number.isFinite(progress?.total) && progress.total > 0) {
    target.max = progress.total
    target.value = Number.isFinite(progress.checked) ? progress.checked : 0
  } else {
    target.removeAttribute('max')
    target.removeAttribute('value')
  }
}

async function request(path, options) {
  const response = await fetch(root + '/api' + path, {
    cache: 'no-store',
    credentials: 'same-origin',
    ...options,
  })
  const body = await response.json().catch(() => null)
  if (!response.ok || !body) throw new Error(body?.error || `请求失败（HTTP ${response.status}）`)
  return body
}

function rankingActive(rank) {
  return rank?.status === 'queued' || rank?.status === 'running'
}

function taskActive(task) {
  return task.status === 'exporting' || task.status === 'writing'
}

function stopRefresh() {
  clearTimeout(refreshTimer)
  refreshController?.abort()
}

function scheduleRefresh() {
  clearTimeout(refreshTimer)
  if (operation || !state?.running) return
  if (state.validating || rankingActive(state.rank) || state.tasks.some(taskActive)) {
    refreshTimer = setTimeout(refresh, 1000)
  }
}

function replaceState(snapshot) {
  if (!state && snapshot.rank?.start && snapshot.rank?.end) {
    from.value = snapshot.rank.start
    through.value = snapshot.rank.end
  }
  state = snapshot
  render()
}

async function refresh() {
  if (operation) return
  stopRefresh()
  const version = ++syncVersion
  const controller = refreshController = new AbortController()
  try {
    const snapshot = await request('/state', { signal: controller.signal })
    if (version === syncVersion) replaceState(snapshot)
  } catch (error) {
    if (!controller.signal.aborted && version === syncVersion) showError(error.message)
  } finally {
    if (version === syncVersion) scheduleRefresh()
  }
}

async function act(path, input = {}, label = '') {
  if (operation) return
  ++syncVersion
  stopRefresh()
  operation = label || path
  showError('')
  render()
  let accepted = false
  try {
    const snapshot = await request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Year-End-Letter': '1' },
      body: JSON.stringify(input),
    })
    replaceState(snapshot)
    accepted = true
  } catch (error) {
    showError(error.message)
  } finally {
    operation = ''
    render()
    if (accepted) scheduleRefresh()
    else await refresh()
  }
  return accepted
}

function resetChoices() {
  presentedRank = ''
  groups = []
  selected.clear()
  element('group-list').replaceChildren()
}

function renderAccounts() {
  const sources = state.sources
  if (!sources.some(item => item.id === chosenAccount)) {
    chosenAccount = state.selectedId || state.verified?.id || sources[0]?.id || ''
  }
  const list = JSON.stringify(sources)
  if (list !== accountList) {
    accountList = list
    const options = sources.map(source => {
      const label = source.label && source.label !== source.account
        ? source.label + '（' + source.account + '）'
        : source.account
      return new Option(label, source.id)
    })
    account.replaceChildren(...(options.length ? options : [new Option('尚未添加本机资料', '')]))
  }
  account.value = chosenAccount
  const busy = !!operation || !!state.validating || state.tasks.some(taskActive)
  account.disabled = busy || !sources.length
  element('verify').disabled = busy || !chosenAccount
  element('add-source').disabled = busy
  const verified = !accountChanged && state.verified?.id === chosenAccount ? state.verified : null
  const verifying = operation === 'verify' || state.validating
  notice(element('account-status'), verifying ? '正在验证读取' : verified ? '验证通过' : '')
  notice(element('ready-account'), verified ? verified.label : '')
  return !!verified
}

function render() {
  const running = !!state?.running
  element('boot').hidden = running
  element('workspace').hidden = !running
  element('start').disabled = !state || !!operation
  element('stop').hidden = !running
  element('stop').disabled = !!operation
  if (!running) {
    element('boot-status').textContent = operation === 'start' ? '正在启动服务' : state ? '本机服务未启动' : '正在检查服务状态'
    return
  }
  const verified = renderAccounts()
  renderRanking(verified)
  renderTasks(verified ? state.tasks : [])
}

function renderRanking(verified) {
  element('ranking').hidden = !verified
  if (!verified) {
    resetChoices()
    return
  }
  const rank = state.rank
  const matches = rank && rank.start === from.value && rank.end === through.value
  const busy = rankingActive(rank) || operation === 'rank'
  from.disabled = busy
  through.disabled = busy
  element('rank').disabled = !!operation || busy || state.tasks.some(taskActive)
  element('rank').textContent = rank?.status === 'completed' && matches ? '重新统计' : '统计本人发言'

  let info = ''
  if (busy) {
    const progress = rank?.progress
    info = progress?.total
      ? `正在统计本人发言 · 已扫 ${count.format(progress.checked)} / ${count.format(progress.total)} 个消息分库`
      : '正在准备群聊清单'
  } else if (matches && rank.status === 'failed') {
    info = rank.error || '统计失败，请重试。'
  } else if (matches && rank.status === 'cancelled') {
    info = '统计已取消。'
  }
  showProgress(element('rank-progress'), busy && !!rank?.progress?.total, rank?.progress)

  const ready = matches && rank.status === 'completed' && !busy
  if (ready && presentedRank !== rank.id) {
    presentedRank = rank.id
    groups = rankGroups(rank.groups)
    selected = chooseByCoverage(groups)
    preset.value = 'coverage'
    search.value = ''
    element('custom-count').value = ''
    renderGroups()
  }
  if (ready && !groups.length) info = '这个日期范围内没有本人群聊发言。'
  if (!matches && rank?.status === 'completed') info = '日期已更改，点击「统计本人发言」更新排行。'
  notice(element('rank-info'), info)
  element('group-controls').hidden = !ready || !groups.length
  renderCoverage()
}

function renderGroups() {
  const query = search.value.trim().toLocaleLowerCase('zh-CN')
  const fragment = document.createDocumentFragment()
  let visible = 0
  for (const group of groups) {
    if (query && !group.name.toLocaleLowerCase('zh-CN').includes(query)) continue
    const row = document.createElement('tr')
    const name = row.insertCell()
    const label = document.createElement('label')
    label.className = 'group-check'
    const check = document.createElement('input')
    check.type = 'checkbox'
    check.value = group.id
    check.checked = selected.has(group.id)
    const title = document.createElement('span')
    title.textContent = group.name
    label.append(check, title)
    name.append(label)
    row.insertCell().textContent = count.format(group.count)
    fragment.append(row)
    visible++
  }
  element('group-list').replaceChildren(fragment)
  element('no-match').hidden = visible > 0
}

function renderCoverage() {
  const values = selectionCounts(groups, selected)
  element('coverage').textContent = values.total ? percentage.format(Number(values.covered) / Number(values.total)) : '0%'
  element('selection-count').textContent = `已选 ${count.format(values.groups)} 个群聊 · 本人发言 ${count.format(values.covered)} / ${count.format(values.total)} 条`
  element('export').disabled = !values.groups || !!operation || state.tasks.some(taskActive)
}

function updateChoice() {
  for (const check of element('group-list').querySelectorAll('input')) check.checked = selected.has(check.value)
  renderCoverage()
}

function ensureTaskNode(task) {
  const prior = taskNodes.get(task.id)
  if (prior) return prior
  const row = element('task-template').content.firstElementChild.cloneNode(true)
  for (const action of ['write', 'cancel', 'open', 'folder']) {
    row.querySelector('[data-task-' + action + ']').addEventListener('click', () => {
      void act('/tasks/' + encodeURIComponent(task.id) + '/' + action)
    })
  }
  taskNodes.set(task.id, row)
  return row
}

function taskProgressText(task) {
  const { checked, total } = task.progress ?? {}
  const determinate = total > 0 && Number.isFinite(checked)
  if (task.status === 'exporting') {
    if (task.stage === 'writing') return determinate
      ? `写入 TXT · 已写入 ${count.format(checked)} / ${count.format(total)} 条消息` : '写入 TXT'
    return determinate ? `计算导出范围 · 已计算 ${count.format(checked)} / ${count.format(total)} 个群聊` : '计算导出范围'
  }
  if (task.stage === 'writing') return '撰写来信'
  return determinate ? `阅读聊天记录 · 已处理 ${kilobytes.format(checked / 1000)} / ${kilobytes.format(total / 1000)}` : '阅读聊天记录'
}

function renderTasks(tasks) {
  const list = element('task-list')
  const keep = new Set(tasks.map(task => task.id))
  const busy = !!operation || !!state.validating || rankingActive(state.rank) || state.tasks.some(taskActive)
  for (const [id, item] of taskNodes) {
    if (!keep.has(id)) {
      item.remove()
      taskNodes.delete(id)
    }
  }
  for (const [index, task] of tasks.entries()) {
    const item = ensureTaskNode(task)
    const info = name => item.querySelector('[data-task-' + name + ']')
    info('title').textContent = task.title || '岁末来信'
    info('status').textContent = taskLabels[task.status] || '处理中'
    info('status').dataset.status = task.status
    const created = new Date(task.createdAt)
    if (Number.isFinite(created.valueOf())) {
      info('time').textContent = dateTime.format(created)
      info('time').dateTime = created.toISOString()
    }
    const active = taskActive(task)
    notice(info('stage'), active ? taskProgressText(task) : '')
    notice(info('error'), task.error || '')
    showProgress(info('progress'), active, task.progress)
    info('cancel').hidden = !active
    info('write').hidden = active || !task.hasMaterials
    info('write').textContent = task.hasLetter || task.status === 'failed' || task.status === 'cancelled'
      ? '重新生成来信'
      : '生成来信'
    info('open').hidden = !task.hasLetter
    info('download').hidden = !task.hasLetter
    info('download').href = root + '/letters/' + encodeURIComponent(task.id) + '?download=1'
    info('folder').hidden = !task.hasMaterials
    for (const action of ['write', 'cancel', 'open', 'folder']) info(action).disabled = !!operation
    info('write').disabled = busy
    if (list.children[index] !== item) list.insertBefore(item, list.children[index] || null)
  }
  element('no-tasks').hidden = !!tasks.length
}

element('start').addEventListener('click', () => void act('/start', {}, 'start'))
element('stop').addEventListener('click', async () => {
  const busy = rankingActive(state.rank) || state.tasks.some(taskActive)
  if (busy && !window.confirm('停止服务将中止正在处理的任务。确定停止吗？')) return
  if (await act('/stop')) resetChoices()
})
account.addEventListener('change', () => {
  chosenAccount = account.value
  accountChanged = true
  render()
})
element('verify-form').addEventListener('submit', async event => {
  event.preventDefault()
  accountChanged = true
  if (await act('/verify', { id: account.value }, 'verify')) {
    accountChanged = false
    render()
  }
})
element('source-form').addEventListener('submit', async event => {
  event.preventDefault()
  const form = event.currentTarget
  const fields = Object.fromEntries([...new FormData(form)].map(([key, value]) => [key, value.trim()]))
  if (!fields.manifestPath) delete fields.manifestPath
  if (await act('/sources', fields)) {
    form.reset()
    element('source-details').open = false
    if (state.selectedId) chosenAccount = state.selectedId
    accountChanged = true
    render()
  }
})
for (const input of [from, through]) input.addEventListener('input', render)
element('rank-form').addEventListener('submit', event => {
  event.preventDefault()
  if (from.value > through.value) return showError('结束日期须等于或晚于开始日期。')
  resetChoices()
  void act('/rank', { start: from.value, end: through.value }, 'rank')
})
preset.addEventListener('change', () => {
  selected = preset.value === 'coverage' ? chooseByCoverage(groups) : chooseByCount(groups, preset.value)
  updateChoice()
})
element('custom-form').addEventListener('submit', event => {
  event.preventDefault()
  try {
    selected = chooseByCount(groups, element('custom-count').value.trim())
    preset.value = 'manual'
    updateChoice()
  } catch (error) {
    showError(error.message)
  }
})
search.addEventListener('input', renderGroups)
element('group-list').addEventListener('change', event => {
  const check = event.target
  if (!(check instanceof HTMLInputElement)) return
  if (check.checked) selected.add(check.value)
  else selected.delete(check.value)
  preset.value = 'manual'
  renderCoverage()
})
element('export').addEventListener('click', () => {
  if (state.rank?.id !== presentedRank || state.rank.start !== from.value || state.rank.end !== through.value) return
  void act('/export', { rankId: presentedRank, groupIds: [...selected] })
})
window.addEventListener('focus', () => void refresh())
void refresh()
