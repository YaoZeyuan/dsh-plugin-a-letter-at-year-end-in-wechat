import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createFixture } from './data-fixture.mjs'
import { letterDateRanges } from '../web/src/format.ts'

const playwrightEntry = process.env.YEAR_END_LETTER_PLAYWRIGHT
assert.ok(playwrightEntry, '请用 run-dsh-smoke.ps1 -PlaywrightEntry 指定本机 Playwright 的入口')
const { chromium } = await import(pathToFileURL(playwrightEntry).href)
const url = new URL(process.argv[2] || 'http://127.0.0.1:3097')
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
const pageUrl = new URL('/wechat-year-end-letter/', url)
const root = await mkdtemp(join(tmpdir(), 'dsh-year-end-browser-'))
const fixture = await createFixture(root)
const format = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
})
const browser = await chromium.launch({ headless: true, executablePath: process.env.YEAR_END_LETTER_CHROMIUM })

try {
  const page = await browser.newPage()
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
  const entry = page.getByRole('link', { name: '岁末来信', exact: true })
  const welcome = page.getByRole('dialog', { name: /^(预览版说明|Preview Notice)$/u })
  try {
    await entry.or(welcome).first().waitFor()
    if (await welcome.isVisible()) {
      await welcome.getByRole('button', { name: /^(继续|Continue)$/u }).click()
      await welcome.waitFor({ state: 'hidden' })
    }
    await entry.click()
    await page.waitForURL(address => address.pathname === pageUrl.pathname)
  } catch (error) {
    const buttons = (await page.getByRole('button').allTextContents()).map(label => label.trim()).filter(Boolean).slice(0, 25)
    const dialogs = (await page.getByRole('dialog').allTextContents()).map(label => label.trim().slice(0, 300)).slice(0, 3)
    throw new Error('DSH 首页侧栏入口验收失败：' + JSON.stringify({
      path: new URL(page.url()).pathname, buttons, dialogs, entryCount: await entry.count(), frontendErrors,
    }), { cause: error })
  }
  await page.getByText('本机服务未启动').waitFor()
  await page.getByRole('button', { name: '启动岁末来信' }).click()
  await page.getByText('添加本机资料', { exact: true }).click()
  await page.getByLabel('账号标识').fill(fixture.source.account)
  await page.getByLabel('微信数据库目录（绝对路径）').fill(fixture.source.databasePath)
  await page.getByRole('button', { name: '添加资料' }).click()
  await page.getByRole('button', { name: '验证读取' }).click()
  await page.getByText('验证通过', { exact: true }).waitFor()
  const ranges = letterDateRanges()
  assert.equal(await page.getByLabel('开始日期').inputValue(), ranges.annual.start)
  assert.equal(await page.getByLabel('结束日期').inputValue(), ranges.annual.end)
  await page.getByRole('button', { name: '最近 365 天' }).click()
  assert.equal(await page.getByLabel('开始日期').inputValue(), ranges.recent.start)
  assert.equal(await page.getByLabel('结束日期').inputValue(), ranges.recent.end)
  await page.getByRole('button', { name: '恢复默认日期' }).click()
  assert.equal(await page.getByLabel('开始日期').inputValue(), ranges.annual.start)
  await page.getByLabel('开始日期').fill(format.format(fixture.bounds.start))
  await page.getByLabel('结束日期').fill(format.format(fixture.bounds.end - 1))
  await page.getByRole('button', { name: '统计本人发言' }).click()
  await page.getByText('已选 3 个群聊 · 本人发言 98 / 100 条').waitFor({ timeout: 120_000 })
  assert.equal(await page.locator('#coverage').textContent(), '98%')
  await page.getByLabel('按本人发言数选择').selectOption('all')
  assert.equal(await page.locator('#coverage').textContent(), '100%')
  await page.getByLabel('输入群数').fill('2')
  await page.getByRole('button', { name: '应用' }).click()
  await page.getByText('已选 2 个群聊 · 本人发言 80 / 100 条').waitFor()
  await page.getByRole('checkbox', { name: '测试群 3' }).check()
  assert.equal(await page.locator('#coverage').textContent(), '98%')
  await page.getByRole('button', { name: '导出 TXT' }).click()
  await page.getByText('TXT 已就绪', { exact: true }).waitFor({ timeout: 120_000 })

  await page.getByRole('button', { name: '生成来信' }).click()
  await page.getByText('已成信', { exact: true }).waitFor({ timeout: 120_000 })
  const download = await page.getByRole('link', { name: '下载 HTML' }).getAttribute('href')
  const letter = new URL(download, url)
  letter.search = ''
  const id = letter.pathname.split('/').at(-1)
  const dataDir = process.env.YEAR_END_LETTER_SMOKE_DATA
  if (dataDir) {
    const directory = join(dataDir, 'tasks', id)
    const inputs = join(directory, '聊天记录')
    const texts = (await readdir(inputs)).filter(name => name.endsWith('.txt'))
    assert.equal(texts.length, 4, '三个会话 TXT 和一个索引')
    const index = await readFile(join(inputs, '导出索引.txt'), 'utf8')
    assert.match(index, /岁末来信/)
    const file = await readFile(join(directory, '来信.html'), 'utf8')
    assert.match(file, /根据合成群聊完成的验收来信/)
  }
  if (process.argv.includes('--open')) {
    const [response] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/' + id + '/open')),
      page.getByRole('button', { name: '打开来信' }).click(),
    ])
    assert.ok(response.ok(), '系统浏览器打开操作通过')
  }
  await page.goto(letter.href)
  await page.getByRole('heading', { name: '岁末来信', exact: true }).first().waitFor()
  await page.getByText('这是一封由 DSH 脚本模型根据合成群聊完成的验收来信。').waitFor()
  console.log(JSON.stringify({ taskId: id, fixture: root, groups: 3, coverage: 98, letter: letter.href, sidebar: true,
    opened: process.argv.includes('--open') }))
} finally {
  await browser.close()
}
