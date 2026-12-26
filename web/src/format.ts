export const count = new Intl.NumberFormat('zh-CN')
export const kilobytes = new Intl.NumberFormat('zh-CN', { style: 'unit', unit: 'kilobyte', maximumFractionDigits: 1 })
export const percentage = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2, style: 'percent' })
export const beijingDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
})
export const dateTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short',
})

export function letterDateRanges(now = new Date()) {
  const today = beijingDay.format(now)
  const year = Number(today.slice(0, 4))
  const annual = today < year + '-04-01'
    ? { start: (year - 1) + '-01-01', end: (year - 1) + '-12-31' }
    : { start: year + '-01-01', end: today }
  const daysBeforeToday = 364
  const recentStart = new Date(Date.parse(today + 'T00:00:00+08:00') - daysBeforeToday * 86_400_000)
  return { annual, recent: { start: beijingDay.format(recentStart), end: today } }
}

export function errorText(error: unknown, fallback = '操作失败，请重试。') {
  return error instanceof Error && error.message ? error.message : fallback
}
