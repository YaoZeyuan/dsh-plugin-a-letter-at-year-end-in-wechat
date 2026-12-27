import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { createFixture } from './data-fixture.mjs'
import { letterDateRanges } from '../web/src/format.ts'

const playwrightEntry = process.env.YEAR_END_LETTER_PLAYWRIGHT
assert.ok(playwrightEntry, '请用 run-dsh-smoke.ps1 -PlaywrightEntry 指定本机 Playwright 的入口')
const { chromium } = await import(pathToFileURL(playwrightEntry).href)
const url = new URL(process.argv[2] || 'http://127.0.0.1:3097')
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
const pageUrl = new URL('/dsh/wechat-year-end-letter/', url)
const root = await mkdtemp(join(tmpdir(), 'dsh-year-end-browser-'))
const avatarUrl = 'https://wx.qlogo.cn/fixture-avatar'
const manual = process.argv.includes('--manual-source')
const fixture = await createFixture(root, { avatarUrl, encrypted: manual })
const dataLocation = join(root, 'xwechat_files')
const accountDirectory = join(dataLocation, fixture.source.account)
const databasePath = join(accountDirectory, 'db_storage')
await mkdir(accountDirectory, { recursive: true })
await rename(fixture.source.databasePath, databasePath)
const format = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
})
const browser = await chromium.launch({ headless: true, executablePath: process.env.YEAR_END_LETTER_CHROMIUM })

async function seedCurrentConversation(page, rightPane) {
  const previewName = 'preview-fixture.txt'
  const previewBody = '原有 DSH 文件预览仍然可读'
  const selected = page.getByRole('button', { name: '选择工作区', exact: true })
  await selected.getByText('conversation-fixture', { exact: true }).waitFor()
  const composer = page.locator('[data-composer-input][contenteditable="true"]').first()
  await composer.waitFor()
  const model = page.locator('[data-provider-id="year-end-letter-fixture"][data-model-id="scripted"]')
  if (!(await model.count())) {
    await page.getByRole('button', { name: /^(请选择模型|选择模型)/u }).first().click()
    await page.getByRole('menuitem', { name: /^模型/u }).click()
    await page.getByRole('menuitemradio', { name: '岁末来信验收模型', exact: true }).click()
  }
  await model.first().waitFor()
  await composer.fill('岁末来信侧栏验收用合成对话')
  await page.getByRole('button', { name: '发送消息', exact: true }).click()
  // The response may also become the session title and breadcrumb.
  await page.getByRole('paragraph').filter({ hasText: /^合成对话已就绪。$/u }).waitFor()

  // Build a native DSH file preview before opening the plugin's own tab.
  await page.locator('[data-sidebar-right-expand]').click()
  await rightPane.locator('[data-sidebar-right-guide-entry="files"]').click()
  await rightPane.locator('[data-files-entry="file"]').getByRole('button', { name: previewName, exact: true }).click()
  await rightPane.locator('[data-textpreview-url$="/' + previewName + '"]').getByText(previewBody, { exact: true }).waitFor()
  const previewTab = rightPane.locator('[data-dockkit-tab]').filter({
    has: page.getByText(previewName, { exact: true }),
  })
  await previewTab.waitFor()
  return { previewTab, previewName, previewBody }
}

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN', serviceWorkers: 'block' })
  // Only the local DSH server is reachable. Fulfil the synthetic avatar in memory.
  let avatarRequests = 0
  await context.route(candidate => candidate.origin !== pageUrl.origin, route => {
    if (route.request().url() !== avatarUrl) return route.abort()
    avatarRequests++
    return route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="15" fill="green"/></svg>',
    })
  })
  const page = await context.newPage()
  const preparePath = pageUrl.pathname + 'api/prepare'
  const isPrepare = request => request.method() === 'POST' && new URL(request.url()).pathname === preparePath
  let prepareRequests = 0
  let accountRefreshRequests = 0
  page.on('request', request => {
    if (isPrepare(request)) prepareRequests++
    if (request.method() === 'POST' && new URL(request.url()).pathname === pageUrl.pathname + 'api/detect') accountRefreshRequests++
  })
  if (!manual) {
    // Only the desktop dialog is simulated. The real DSH sidebar, iframe
    // message exchange and local account discovery run in the installed plugin.
    await page.addInitScript(directory => {
      if (window.top === window) window.__DSH_DIRECTORY_PICKER__ = { pick: async () => directory }
    }, dataLocation)
  }
  const frontendErrors = []
  const recordError = message => {
    const safe = message.replace(/([?&]token=)[\w-]+/gu, '$1[已隐藏]').slice(0, 300)
    if (frontendErrors.length < 12) frontendErrors.push(safe)
  }
  page.on('pageerror', error => recordError(error.message))
  page.on('console', message => {
    if (message.type() === 'error' && /client-modules|year-end-letter|harness.*module/iu.test(message.text())) {
      recordError(message.text())
    }
  })
  const cookie = process.env.YEAR_END_LETTER_SMOKE_COOKIE
  if (cookie) {
    const separator = cookie.indexOf('=')
    assert.ok(separator > 0, '测试启动器未取得可用的 DSH 所有者会话')
    await page.context().addCookies([{ name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: pageUrl.origin }])
  }
  page.setDefaultTimeout(30_000)
  const home = await page.goto(new URL('/', url).href)
  assert.ok(home?.ok(), 'DSH 首页应可通过本机所有者会话打开')
  const entry = page.getByRole('button', { name: '岁末来信', exact: true })
  const welcome = page.getByRole('dialog', { name: /^(预览版说明|Preview Notice)$/u })
  const rightPane = page.locator('[data-rightbar-col]:visible')
  const tab = rightPane.locator('[data-dockkit-tab]:visible').filter({
    has: page.getByText('岁末来信', { exact: true }),
  })
  const iframe = rightPane.locator('iframe[title="岁末来信"]:visible')
  const panel = iframe.contentFrame()
  const consentDialog = panel.getByRole('dialog', { name: '可以翻开这一年的聊天吗？', exact: true })
  const prepareButton = panel.locator('#verify')
  const selected = panel.locator('#account .account-choice.single')
  const shelf = panel.locator('dialog.shelf[open]')
  const closeShelf = () => shelf.getByRole('button', { name: '关闭', exact: true }).click()
  const openHistory = async () => {
    await panel.getByRole('button', { name: '历史来信', exact: true }).click()
    await shelf.getByRole('heading', { name: '历史来信', exact: true }).waitFor()
  }
  const openConsent = async () => {
    await prepareButton.click()
    await consentDialog.waitFor()
  }
  const cancelConsent = async () => {
    const previous = prepareRequests
    await openConsent()
    await consentDialog.getByRole('button', { name: '先等等', exact: true }).click()
    await consentDialog.waitFor({ state: 'hidden' })
    assert.equal(prepareRequests, previous, '取消授权时不应发送准备请求')
    assert.equal(await panel.getByRole('button', { name: '统计本人发言', exact: true }).count(), 0)
  }
  async function assertAccountProfile() {
    await selected.getByText('合成账号', { exact: true }).waitFor()
    const avatar = selected.locator('.account-avatar img')
    await avatar.scrollIntoViewIfNeeded()
    await avatar.waitFor()
    assert.equal(await avatar.getAttribute('src'), avatarUrl)
    assert.equal(await avatar.getAttribute('referrerpolicy'), 'no-referrer')
    const width = await avatar.evaluate(async image => {
      await image.decode()
      return image.naturalWidth
    })
    assert.equal(width, 32, '已选账号显示的是测试提供的头像')
    assert.ok(avatarRequests > 0, '测试头像必须由本地拦截器提供')
  }
  const composer = page.locator('[data-composer-input][contenteditable="true"]').first()
  const draft = '验收草稿保留在当前对话'
  let originalUrl
  let originalComposer
  let hasDraft = false
  let preview
  async function assertChatPreserved() {
    assert.equal(page.url(), originalUrl, '打开岁末来信时应保持 DSH 对话的顶层网址')
    assert.ok(await originalComposer.evaluate(element => element.isConnected), '当前聊天输入控件应继续挂载')
    if (hasDraft) assert.equal(await composer.textContent(), draft, '打开面板后应保留原有聊天草稿')
  }
  try {
    await welcome.getByRole('button', { name: /^(继续|Continue)$/u }).click()
    await welcome.waitFor({ state: 'hidden' })
    await entry.waitFor()
    const winter = await entry.evaluate(async button => {
      const css = getComputedStyle(button).backgroundImage
      const image = new Image()
      image.src = css.match(/url\("([^"]+winter-letter\.webp)"\)/u)?.[1] ?? ''
      await image.decode()
      return new URL(image.src).pathname
    })
    assert.equal(winter, pageUrl.pathname + 'assets/winter-letter.webp', '侧栏应加载首页插画')
    await entry.screenshot({ path: join(root, 'sidebar.png') })
    preview = await seedCurrentConversation(page, rightPane)
    await composer.waitFor()
    originalComposer = await composer.elementHandle()
    await composer.fill(draft)
    hasDraft = true
    originalUrl = page.url()
    await entry.click()
    await tab.waitFor()
    await iframe.waitFor()
    assert.equal(new URL(await iframe.getAttribute('src'), page.url()).href, pageUrl.href, '右侧面板使用同源岁末来信页面')
    await panel.locator('#start:enabled').waitFor()
    assert.equal(await panel.getByRole('link', { name: /返回 DSH/u }).count(), 0, '右侧预览不应显示返回 DSH 的链接')
    await assertChatPreserved()

    const originalFrame = await iframe.elementHandle()
    await entry.click()
    await panel.locator('#start:enabled').waitFor()
    assert.equal(await tab.count(), 1, '重复点击应复用右侧标签')
    assert.equal(await iframe.count(), 1, '重复点击应复用面板')
    assert.ok(await originalFrame.evaluate(element => element.isConnected), '重复点击后原面板应继续挂载')
    await assertChatPreserved()

    await preview.previewTab.click()
    await rightPane.locator('[data-textpreview-url$="/' + preview.previewName + '"]')
      .getByText(preview.previewBody, { exact: true }).waitFor()
    await entry.click()
    await panel.locator('#start:enabled').waitFor()
    assert.equal(await preview.previewTab.count(), 1, '切换插件后原有 DSH 文件预览应继续保留')

    await rightPane.locator('[data-dockkit-add-tab]').first().click()
    const otherTab = rightPane.locator('[data-dockkit-tab]').filter({
      hasNot: page.getByText('岁末来信', { exact: true }),
    })
    await otherTab.first().waitFor()
    const otherTabId = await otherTab.first().getAttribute('data-dockkit-tab')
    await entry.click()
    await panel.locator('#start:enabled').waitFor()
    assert.equal(await otherTab.first().getAttribute('data-dockkit-tab'), otherTabId, '原有右侧标签应继续保留')
    await assertChatPreserved()
  } catch (error) {
    const buttons = (await page.getByRole('button').allTextContents()).map(label => label.trim()).filter(Boolean).slice(0, 25)
    const dialogs = (await page.getByRole('dialog').allTextContents()).map(label => label.trim().slice(0, 300)).slice(0, 3)
    throw new Error('DSH 首页侧栏入口验收失败：' + JSON.stringify({
      path: new URL(page.url()).pathname, buttons, dialogs, entryCount: await entry.count(), frontendErrors,
    }), { cause: error })
  }
  await panel.getByRole('button', { name: '开始写信' }).click()
  const chooseLocation = panel.getByRole('button', { name: '选择微信存储位置', exact: true })
  await chooseLocation.waitFor()
  const framePath = () => panel.locator('body').evaluate(() => window.location.pathname)
  const workspacePath = pageUrl.pathname + 'workspace'
  assert.equal(await framePath(), workspacePath, '启动后应打开专用工作区路由')
  assert.equal(accountRefreshRequests, 0, '启动时不应额外提交活动账号检测')
  const startedFrame = await (await iframe.elementHandle()).contentFrame()
  assert.ok(startedFrame)
  await startedFrame.goto(pageUrl.href)
  await panel.locator('#start:enabled').waitFor()
  assert.equal(accountRefreshRequests, 0, '服务运行中重新打开首页不应自动检测活动账号')
  await panel.locator('#start').click()
  await chooseLocation.waitFor()
  if (manual) {
    await panel.getByText('粘贴文件夹路径', { exact: true }).click()
    await panel.locator('#location').fill(dataLocation)
  }
  const [discovery] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === pageUrl.pathname + 'api/sources/discover'),
    manual ? panel.locator('#locate').click() : chooseLocation.click(),
  ])
  assert.ok(discovery.ok(), '通过微信存储位置查找合成账号')
  assert.deepEqual(discovery.request().postDataJSON(), { location: dataLocation })
  await selected.getByText(fixture.source.account, { exact: true }).waitFor()
  assert.equal(await chooseLocation.count(), 0, '已找到账号时隐藏目录选择入口')
  assert.equal(await selected.getByRole('radio').count(), 0, '只有一个账号时直接确认')
  assert.equal(await selected.getByText('合成账号', { exact: true }).count(), 0, '首次授权前不读取联系人资料')
  assert.equal(avatarRequests, 0)
  assert.equal(await panel.locator('#ready-account').count(), 0)
  const [accountRefresh] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === pageUrl.pathname + 'api/detect'),
    panel.getByRole('button', { name: '刷新本机账号', exact: true }).click(),
  ])
  assert.ok(accountRefresh.ok(), '用户可以主动刷新本机账号列表')
  assert.equal(accountRefreshRequests, 1)
  await selected.getByText(fixture.source.account, { exact: true }).waitFor()
  assert.ok(await prepareButton.isEnabled(), '刷新后保留已发现账号的选择')
  await cancelConsent()

  await openConsent()
  const [automatic] = await Promise.all([
    page.waitForResponse(response => isPrepare(response.request())),
    consentDialog.getByRole('button', { name: '同意并继续', exact: true }).click(),
  ])
  assert.ok(automatic.ok(), '同意后应开始尝试现有读取资料')
  assert.equal(prepareRequests, 1, '只有明确同意后才发送一次自动准备请求')
  const submittedConsent = automatic.request().postDataJSON()
  assert.match(submittedConsent.id, /^[0-9a-f-]{36}$/u)
  assert.deepEqual(submittedConsent, { id: submittedConsent.id, consent: true })
  let prepared = await automatic.json()
  if (manual) {
    assert.equal(prepared.prepareFileRequired, true, '找不到现有配置时应要求选择文件')
    assert.equal(prepared.verified, undefined)
    const picker = panel.getByRole('dialog', { name: '再确认一下读取资料' })
    await picker.waitFor()
    await picker.getByRole('button', { name: '选择配置文件', exact: true }).waitFor()
    const [explicit] = await Promise.all([
      page.waitForResponse(response => isPrepare(response.request())),
      picker.locator('input[type="file"]').setInputFiles(fixture.source.manifestPath),
    ])
    assert.ok(explicit.ok(), '授权后可使用明确选中的合成配置文件')
    assert.equal(prepareRequests, 2)
    const submittedFile = explicit.request().postDataJSON()
    assert.equal(submittedFile.id, submittedConsent.id)
    assert.equal(submittedFile.consent, true)
    assert.equal(typeof submittedFile.manifestText, 'string')
    prepared = await explicit.json()
  }
  assert.equal(prepared.verified?.id, submittedConsent.id)
  await panel.locator('#workspace').waitFor()
  assert.equal(await panel.locator('#ready-account').textContent(), '合成账号')
  assert.ok(await panel.locator('#logout').isEnabled(), '进入书桌后提供注销并删除密钥的按钮')
  assert.equal(prepared.sources.find(source => source.id === submittedConsent.id)?.avatarUrl, avatarUrl)
  const selection = panel.locator('#ranking')
  assert.equal(await selection.locator('.modes').count(), 0)
  const ranges = letterDateRanges()
  const period = selection.locator('.period')
  const expectRange = async dates => assert.equal((await period.textContent()).trim(),
    dates.start.replaceAll('-', '.') + ' — ' + dates.end.replaceAll('-', '.'))
  await expectRange(ranges.annual)
  await panel.getByLabel('选择年份').selectOption('recent')
  await expectRange(ranges.recent)
  await panel.getByLabel('选择年份').selectOption('2024')
  await expectRange({ start: '2024-01-01', end: '2024-12-31' })
  await panel.getByLabel('选择年份').selectOption(ranges.annual.start.slice(0, 4))
  await panel.getByText('想把手机上的聊天也写进信里？').click()
  await panel.getByText(/聊天记录管理 → 导入聊天记录/u).waitFor()
  await expectRange(ranges.annual)
  await panel.getByLabel('选择年份').selectOption('custom')
  await panel.getByLabel('开始日期').fill(format.format(fixture.bounds.start))
  await panel.getByLabel('结束日期').fill(format.format(fixture.bounds.end - 1))
  await panel.getByRole('button', { name: '统计本人发言' }).click()
  await panel.locator('#selection-count').waitFor({ timeout: 120_000 })
  const quickChoice = selection.getByRole('radio', { name: '快速模式', exact: true })
  const freeChoice = selection.getByRole('radio', { name: '自由模式', exact: true })
  assert.ok(await freeChoice.isChecked(), '首次写信默认交给 DSH 对话')
  assert.ok(await quickChoice.isEnabled(), '测试模型提供输出上限，允许手动选择快速模式')
  assert.equal(await panel.locator('#coverage').textContent(), '88.57%')
  await panel.getByText('调整会话', { exact: true }).click()
  await panel.getByText('已选 3 个会话 · 本人发言 155 / 175 条').waitFor()
  const direct = panel.getByRole('checkbox', { name: /同行者/u })
  assert.ok(await direct.isChecked())
  await panel.getByRole('button', { name: '取消勾选所有对话' }).click()
  assert.ok(!await direct.isChecked())
  await panel.getByLabel('按本人发言数选择').selectOption('all')
  assert.equal(await panel.locator('#coverage').textContent(), '100%')
  await panel.getByLabel('按本人发言数选择').selectOption('custom')
  await panel.getByLabel('输入会话数').fill('2')
  await panel.getByText('已选 2 个会话 · 本人发言 115 / 175 条').waitFor()
  await panel.getByRole('checkbox', { name: '测试群 2' }).check()
  assert.equal(await panel.locator('#coverage').textContent(), '88.57%')
  await panel.locator('#apply-groups').click()
  await panel.locator('#write-letter').click()
  const confirm = panel.getByRole('dialog', { name: '确认这次写信的材料' })
  await confirm.getByText(/1 个对话、2 个群聊/u).waitFor()
  await confirm.getByText('自由模式 · DSH 对话', { exact: true }).waitFor()
  await confirm.getByRole('button', { name: '取消' }).click()
  await quickChoice.check()
  await panel.locator('#write-letter').click()
  await confirm.getByText('快速模式', { exact: true }).waitFor()
  await confirm.getByRole('button', { name: '取消' }).click()
  await selection.getByRole('button', { name: '只收集材料', exact: true }).click()
  const detail = panel.locator('#workspace .tasks.detail')
  await detail.waitFor({ timeout: 120_000 })
  const taskPath = await framePath()
  assert.match(taskPath, /\/tasks\/[0-9a-f-]{36}$/u, '提交导出后应打开当前任务详情路由')
  await detail.locator('[data-task-status][data-status="ready"]').waitFor({ timeout: 120_000 })
  await panel.getByRole('button', { name: '材料存档', exact: true }).click()
  await shelf.getByRole('button', { name: '从这份存档开始' }).click()
  assert.ok(await shelf.getByRole('radio', { name: '自由模式', exact: true }).isChecked(), '从存档开始默认交给 DSH 对话')
  await shelf.getByRole('button', { name: '返回材料存档' }).click()
  await shelf.getByRole('button', { name: '删除存档', exact: true }).click()
  await shelf.getByRole('button', { name: '保留存档' }).click()
  await closeShelf()
  assert.ok(await detail.getByRole('radio', { name: '自由模式', exact: true }).isChecked(), '仅收集材料后，详情页默认交给 DSH 对话')

  const id = taskPath.split('/').at(-1)
  const handoffPath = pageUrl.pathname + 'api/tasks/' + id + '/handoff'
  let handoffRequests = 0
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === handoffPath) handoffRequests++
  })
  await detail.getByRole('button', { name: '交给 DSH 写信', exact: true }).waitFor()
  await detail.getByRole('radio', { name: '快速模式', exact: true }).check()
  const taskApiPath = pageUrl.pathname + 'api/tasks/' + id
  const workflowRequests = []
  page.on('request', request => {
    const pathname = new URL(request.url()).pathname
    if (request.method() !== 'POST' || !pathname.startsWith(taskApiPath + '/')) return
    const action = pathname.slice(taskApiPath.length + 1)
    if (['quick', 'review', 'approve'].includes(action)) workflowRequests.push(action)
  })
  await detail.locator('[data-task-write]').click()
  const outcome = detail.locator('[data-task-status]:is([data-status="review"], [data-status="failed"])')
  await outcome.waitFor({ timeout: 120_000 })
  assert.equal(await outcome.getAttribute('data-status'), 'failed', '应直接进入模型写信并触发脚本模型的模拟写信失败')
  assert.deepEqual(workflowRequests, ['quick'], '只提交一次写信请求，无须读取或确认材料')
  assert.equal(await detail.locator('[data-task-approve]').count(), 0)
  assert.equal(await framePath(), taskPath)
  assert.match(await detail.locator('[data-task-quick-error]').innerText(), /没有返回完整来信/u)
  const retry = detail.locator('[data-task-handoff-retry]')
  assert.equal((await retry.innerText()).trim(), '用 DSH 对话重新写信')
  assert.ok(await retry.isEnabled(), '快速模式未写完时可以使用已收集的材料重新写信')
  assert.equal(handoffRequests, 0, '失败后应等用户主动选择 DSH 对话')
  const [handoff] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === handoffPath),
    retry.click(),
  ])
  assert.ok(handoff.ok(), '应成功向普通 DSH 对话提交写信消息')
  const task = (await handoff.json()).tasks.find(item => item.id === id)
  assert.match(task?.sessionId, /^session-[0-9a-f-]{36}$/u)
  assert.equal(task.status, 'submitted')
  assert.equal(task.quick?.stage, 'writing', '交接前已完成摘记，在写信阶段失败')
  assert.equal(task.quick?.status, 'failed')
  const letterConversation = page.locator(`[data-conversation-session="${task.sessionId}"]:visible`)
  await letterConversation.waitFor()
  await letterConversation.getByText('岁末来信已生成。', { exact: true }).waitFor({ timeout: 120_000 })

  await entry.click()
  const frame = await (await iframe.elementHandle()).contentFrame()
  assert.ok(frame)
  const reloaded = await frame.goto(new URL(taskPath, url).href)
  assert.ok(reloaded?.ok(), '任务深链应能直接刷新')
  await detail.locator('[data-task-status][data-status="completed"]').waitFor().catch(async failure => {
    const text = await panel.locator('body').innerText()
    throw new Error('合成来信返回页面未显示完成状态 ' + text.slice(0, 360), { cause: failure })
  })
  assert.equal(await framePath(), taskPath)
  assert.equal(await detail.locator('[data-task-handoff-retry]').count(), 0, '已有写信对话时无需再次交接')
  await detail.locator('[data-task-session]').click()
  await letterConversation.waitFor()
  assert.equal(handoffRequests, 1, '再次打开对话不应重复提交提示词')
  await detail.getByRole('button', { name: '更多选项' }).click()
  assert.equal(await detail.locator('[data-task-download]').getAttribute('download'), '', '任务详情应沿用服务端文件名')
  const download = await detail.locator('[data-task-download]').getAttribute('href')
  const letter = new URL(download, url)
  letter.search = ''
  assert.equal(letter.pathname, pageUrl.pathname + 'letters/' + id)
  await detail.getByRole('link', { name: '回到书桌', exact: true }).click()
  await panel.locator('#start:enabled').waitFor()
  await panel.locator('#start').click()
  await selection.waitFor()
  assert.equal(await framePath(), workspacePath)
  await openHistory()
  await shelf.getByRole('button', { name: '全部记录', exact: true }).click()
  await shelf.getByRole('heading', { name: '写信记录', exact: true }).waitFor()
  const dataDir = process.env.YEAR_END_LETTER_SMOKE_DATA
  if (dataDir) {
    const directory = join(dataDir, 'tasks', id)
    const inputs = join(directory, '聊天记录')
    const texts = (await readdir(inputs)).filter(name => name.endsWith('.txt'))
    assert.equal(texts.length, 4, '三个会话 TXT 和一个索引')
    const prompt = await readFile(join(directory, '写信提示词.md'), 'utf8')
    assert.match(prompt, /摘记索引\.txt/u)
    const noteIndex = await readFile(join(directory, '摘记索引.txt'), 'utf8')
    assert.match(noteIndex, /快速版\/阅读笔记\/(?:01-对话细读|02-群聊细读)-[^\r\n/]+-\d{4}-\d{2}-\d{2}(?:~\d{4}-\d{2}-\d{2})?-r1-[a-f0-9]{64}\.md · 文件 1 第/u)
    const index = await readFile(join(inputs, '导出索引.txt'), 'utf8')
    assert.match(index, /岁末来信/)
    const file = await readFile(join(directory, '来信.html'), 'utf8')
    assert.match(file, /根据合成群聊完成的验收来信/)
  }
  await shelf.locator('[data-task-open]').click()
  const letterPreview = panel.getByRole('dialog', { name: '来信预览' })
  await letterPreview.waitFor()
  assert.equal(await letterPreview.locator('.reading-gaps').count(), 0, '读信时不显示材料读取详情')
  const previewFrame = letterPreview.locator('iframe[title="岁末来信 HTML"]')
  assert.equal(await previewFrame.getAttribute('sandbox'), '')
  const reading = previewFrame.contentFrame()
  const heading = reading.getByRole('heading', { name: '岁末来信', exact: true })
  await heading.waitFor()
  const scrollPage = reading.locator('html')
  assert.equal(await scrollPage.evaluate(el => getComputedStyle(el).scrollbarWidth), 'none')
  // Give the short synthetic letter a second page without modifying its saved file.
  await reading.locator('body').evaluate(el => { el.style.minHeight = '300vh' })
  // A hidden iframe can stop receiving animation frames. Keep the wait bounded in Node.
  const waitForScroll = async condition => {
    for (let i = 0; i < 60; i++) {
      if (await scrollPage.evaluate(condition)) return true
      await sleep(25)
    }
    return false
  }
  await heading.click()
  await page.keyboard.press('PageDown')
  assert.ok(await waitForScroll(el => el.scrollTop > 0), '隐藏滚动条后仍应支持键盘翻页')
  // Finish the keyboard animation before testing an independent wheel gesture.
  await scrollPage.evaluate(el => el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }))
  assert.ok(await waitForScroll(el => el.scrollTop + el.clientHeight >= el.scrollHeight - 1), '测试前应滚到页尾')
  await previewFrame.hover()
  const scrolledUp = el => el.scrollTop + el.clientHeight < el.scrollHeight - 1
  for (let i = 0; i < 4 && !await scrollPage.evaluate(scrolledUp); i++) {
    await sleep(120)
    await page.mouse.wheel(0, -400)
  }
  assert.ok(await waitForScroll(scrolledUp), '仍可用滚轮向上读信')
  const saveLetter = letterPreview.getByRole('link', { name: '保存这封信', exact: true })
  assert.equal(await saveLetter.getAttribute('download'), '', '预览保存应沿用服务端文件名')
  const [saved] = await Promise.all([page.waitForEvent('download'), saveLetter.click()])
  try {
    assert.equal(saved.suggestedFilename(), format.format(fixture.bounds.end - 1).slice(0, 4) + '岁末来信-合成账号亲启.html')
  } finally {
    await saved.cancel()
  }
  await letterPreview.getByRole('button', { name: '关闭预览' }).click()
  await letterPreview.waitFor({ state: 'hidden' })
  await closeShelf()
  if (process.argv.includes('--open')) {
    const response = await context.request.post(new URL(pageUrl.pathname + 'api/tasks/' + id + '/open', url).href, {
      headers: { 'X-Year-End-Letter': '1' }, data: {},
    })
    assert.ok(response.ok(), '系统浏览器打开操作通过')
  }
  const letterPage = await context.newPage()
  await letterPage.goto(letter.href)
  await letterPage.getByRole('heading', { name: '岁末来信', exact: true }).first().waitFor()
  await letterPage.getByText('这是一封由 DSH 脚本模型根据合成群聊完成的验收来信。').waitFor()
  await letterPage.close()

  await panel.locator('#stop').click()
  await panel.locator('#start:enabled').waitFor()
  await openHistory()
  const historyDownload = shelf.getByRole('link', { name: '下载 HTML', exact: true })
  await historyDownload.waitFor()
  assert.equal(await historyDownload.getAttribute('download'), '', '停服后保存仍应沿用服务端文件名')
  const stoppedLetter = new URL(await historyDownload.getAttribute('href'), url)
  stoppedLetter.search = ''
  assert.equal(stoppedLetter.href, letter.href, '停服后历史来信指向同一静态文件')
  const historyPage = await context.newPage()
  await historyPage.goto(stoppedLetter.href)
  await historyPage.getByText('这是一封由 DSH 脚本模型根据合成群聊完成的验收来信。').waitFor()
  await historyPage.close()
  await closeShelf()

  await tab.hover()
  await tab.locator('[data-dockkit-tab-close]').click()
  await tab.waitFor({ state: 'detached' })
  await iframe.waitFor({ state: 'detached' })
  await entry.click()
  await panel.locator('#start:enabled').waitFor()
  await openHistory()
  await historyDownload.waitFor()
  await closeShelf()

  const [restarted] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === pageUrl.pathname + 'api/start'),
    panel.getByRole('button', { name: '开始写信' }).click(),
  ])
  const restored = await restarted.json()
  assert.equal(restored.sources[0].label, '合成账号', '重启后可显示已缓存的昵称')
  assert.equal(restored.sources[0].avatarUrl, avatarUrl, '重启后可显示已缓存的头像')
  assert.equal(restored.verified, undefined, '停服清除读取授权')
  assert.ok(restored.savedLetters.some(saved => saved.id === id))
  assert.equal(await panel.locator('#ready-account').count(), 0)
  await consentDialog.waitFor()
  await consentDialog.getByRole('button', { name: '先等等', exact: true }).click()
  await assertAccountProfile()
  await cancelConsent()
  assert.equal(await tab.count(), 1)
  assert.equal(await iframe.count(), 1)

  console.log(JSON.stringify({ taskId: id, fixture: root, conversations: 3, coverage: 88.57, letter: letter.href,
    source: manual ? 'manual' : 'mocked-desktop-directory-picker',
    consentBeforePrepare: true, profileAfterPrepare: true, profileAfterRestart: true, avatar: 'intercepted-fixture',
    historyAfterStop: true, fileFallback: manual, reauthorizationAfterRestart: true,
    sidebar: true, panelReopen: true, draftPreserved: hasDraft, previewPreserved: true, taskRoute: taskPath,
    opened: process.argv.includes('--open'), openedInPlugin: true, automaticQuickWorkflow: true, handoffSessionId: task.sessionId }))
} finally {
  await browser.close()
}
