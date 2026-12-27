type LetterDates = { title: string; createdAt: string }

const yearInBeijing = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', timeZone: 'Asia/Shanghai' })

export function filenameText(value: string) {
  return value
    .replace(/[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, '')
    .replace(/[<>:"/\\|?*]/gu, ch => String.fromCharCode(ch.charCodeAt(0) + 0xfee0))
    .trim()
}

export function letterFilename(task: LetterDates, nickname?: string): string {
  // A rolling year can span two calendar years. Match the year on the stamp.
  const endYear = task.title.match(/\b\d{4}(?=-\d{2}-\d{2})/gu)?.at(-1)
  const created = new Date(task.createdAt)
  const year = endYear ?? (Number.isFinite(created.valueOf()) ? yearInBeijing.format(created).slice(0, 4) : '')
  const safe = filenameText(nickname ?? '')
  const prefix = year + '岁末来信-', suffix = '亲启.html'
  // Do not split a multi-byte character or truncate the extension.
  let name = ''
  let remaining = 255 - Buffer.byteLength(prefix + suffix)
  for (const ch of safe) {
    remaining -= Buffer.byteLength(ch)
    if (remaining < 0) break
    name += ch
  }
  return prefix + (name.trimEnd() || '自己') + suffix
}

// RFC 8187 requires escaping these additional characters inside filename*.
export function attachmentHeader(filename: string): string {
  const encoded = encodeURIComponent(filename).replace(/['()*]/gu, ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase())
  return "attachment; filename*=UTF-8''" + encoded
}
