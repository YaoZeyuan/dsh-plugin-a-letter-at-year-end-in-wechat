import { fallbackLetterFont, importLetterFont, letterFontFamily } from './letter-font.js'

const letterName = '岁末来信'
const entities: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, char => entities[char])
}

function inline(text: string) {
  return escapeHtml(text).replace(/`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g,
    (_token, code, strong, emphasis) => {
      if (code !== undefined) return '<code>' + code + '</code>'
      if (strong !== undefined) return '<strong>' + strong + '</strong>'
      return '<em>' + emphasis + '</em>'
    })
}

type Block = 'p' | 'blockquote' | 'ul' | 'ol'

function renderBlocks(source: string[]) {
  const sections: string[] = []
  let block: Block = 'p'
  let lines: string[] = []
  let start: number | undefined

  function flush() {
    if (!lines.length) return
    const list = block === 'ul' || block === 'ol'
    const contents = list ? lines.map(line => '<li>' + inline(line) + '</li>').join('\n') : lines.map(inline).join('<br>\n')
    const attributes = block === 'ol' && start !== undefined && start !== 1 ? ` start="${start}"` : ''
    sections.push(`<${block}${attributes}>${contents}</${block}>`)
    lines = []
    start = undefined
  }

  function append(kind: Block, content: string, number?: number) {
    if (kind !== block) flush()
    if (!lines.length) start = number
    block = kind
    lines.push(content)
  }

  for (const raw of source) {
    const line = raw.trim()
    if (!line) {
      flush()
      continue
    }
    const heading = /^(#{1,6})[ \t]+(.+)$/u.exec(line)
    if (heading) {
      flush()
      const tag = 'h' + Math.max(2, heading[1].length)
      sections.push(`<${tag}>${inline(heading[2])}</${tag}>`)
      continue
    }
    if (/^(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/u.test(line)) {
      flush()
      sections.push('<hr>')
      continue
    }
    const item = /^(?:[-+*]|(\d{1,9})[.)])[ \t]+(.+)$/u.exec(line)
    if (item) {
      append(item[1] === undefined ? 'ul' : 'ol', item[2], item[1] === undefined ? undefined : Number(item[1]))
      continue
    }
    const quote = /^>[ \t]*(.+)$/u.exec(line)
    if (quote) {
      append('blockquote', quote[1])
      continue
    }
    append('p', line)
  }
  flush()
  return sections.join('\n')
}

function embeddedFont(fontCss?: string): string {
  if (fontCss && fontCss !== fallbackLetterFont) {
    try { return importLetterFont(fontCss) }
    catch { /* Use the local font family if the saved font is unavailable or invalid. */ }
  }
  return fallbackLetterFont
}

const style = `
:root {
  color-scheme: light;
  background: #eee6d8;
  color: #3a2e20;
  font: 20px/2 '${letterFontFamily}', 'Kaiti SC', STKaiti, KaiTi, '楷体', 'Songti SC', SimSun, serif;
}
*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; padding: 4vh 3vw; }
main {
  max-width: 38rem;
  margin: 0 auto;
  padding: clamp(1.3rem, 7vw, 3.8rem);
  background: #fcf6e9;
  border: 1px solid #cab89888;
  outline: 1px solid #ceb89688;
  outline-offset: -10px;
  box-shadow: 0 .5rem 2rem #3d332314;
  overflow-wrap: anywhere;
}
header { position: relative; margin-bottom: 1.85rem; padding-right: 7rem; min-height: 4rem; }
h1, h2, h3, h4, h5, h6 { line-height: 1.45; }
h1 { margin: 0; font-size: clamp(1.4rem, 4vw, 1.8rem); font-weight: normal; }
h2 { font-size: 1.35rem; }
h3 { font-size: 1.18rem; }
.label, .date-range { color: #905d40; }
.label { margin-bottom: .4rem; font-size: .82rem; letter-spacing: .12em; }
.date-range { margin: .6rem 0 0; font-size: .86rem; }
.postmark { width: 6.4rem; position: absolute; top: -.35rem; right: 0; transform: rotate(-9deg); color: #995b3d; }
@media (max-width: 540px) {
  header { padding-right: 0; }
  .postmark { display: none; }
}
@media screen {
  :root { font-size: clamp(18px, 2.8vw, 21px); }
}
@media screen and (max-width: 860px) {
  :root { background: #fcf6e9; }
  body { padding: 0; }
  main { max-width: none; min-height: 100vh; box-shadow: none; border: 0; padding-block: 2.6rem; }
}
p, ul, ol { margin: 0 0 1.05em; }
ul, ol { padding-inline-start: 1.5em; }
blockquote { margin: 1.1em 0; padding-inline-start: .9em; border-inline-start: 2px solid #87957b; color: #4b5846; }
hr { margin: 1.65em auto; width: 3em; border: 0; border-top: 1px solid #b9a894; }
code { font-size: .88em; }
.letter-body > :last-child { margin-bottom: 0; }
@media print {
  :root, main { background: #fff; }
  body, main { margin: 0; padding: 0; }
  main { max-width: none; border: 0; outline: 0; box-shadow: none; }
  h1, h2, h3, h4, h5, h6 { break-after: avoid; }
}
`

const signatureStyle = `
.letter-signature {
  display: block; position: relative; isolation: isolate; margin-top: 2.25rem;
  padding: .08rem 0; text-align: right; break-inside: avoid;
}
.letter-signature .author {
  display: block; width: auto; height: auto; margin: 0; padding: 0 1.36rem 0 0;
  font-size: 1.5rem; line-height: 1.4; color: #32261d; letter-spacing: 0;
}
.letter-signature time {
  display: block; margin: .42rem 0 0; font-size: .83rem;
  line-height: 1.5; letter-spacing: .07em; color: #704b32;
}
/* The impression crosses both lines. It occupies no space of its own. */
.letter-signature .letter-chop {
  position: absolute; top: 50%; right: .08rem; z-index: 1;
  display: grid; grid-template: repeat(2, 1fr) / repeat(2, 1fr);
  place-items: center; place-content: normal; padding: .09rem; box-sizing: border-box;
  width: 4.15rem; height: 4.15rem; transform: translateY(-50%) rotate(-6deg);
  font-size: 1.8rem; line-height: 1; font-weight: 600; color: #fcf6e9;
  background: #ba351c; border: .11rem solid #ba351c; border-radius: 7% 5% 8% 4%;
  box-shadow: inset 0 0 0 .075rem #fcf6e9; opacity: .29; mix-blend-mode: multiply;
  pointer-events: none; user-select: none; print-color-adjust: exact;
}
.letter-signature .letter-chop span {
  display: block; width: auto; height: auto; line-height: 1; font-size: inherit;
  letter-spacing: 0; text-align: center;
}
@media print { .letter-body > :last-child { break-after: avoid; } }
`
const letterChop = '<div class="letter-chop" aria-hidden="true" data-impression>' +
  [...'见字如面'].map(word => '<span>' + word + '</span>').join('') + '</div>'
const beijingDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' })
const digits = '〇一二三四五六七八九'

function signatureDate(date: Date) {
  const [year, month, day] = beijingDay.format(date).split('-')
  function number(n: number): string {
    if (n < 10) return digits[n]
    return (n < 20 ? '' : digits[Math.floor(n / 10)]) + '十' + (n % 10 ? digits[n % 10] : '')
  }
  return year.replace(/\d/gu, n => digits[Number(n)]) + '年' + number(Number(month)) + '月' + number(Number(day)) + '日'
}

// Both arguments are already escaped text, including when upgrading a saved letter.
function signature(author: string, date: string) {
  return `<footer class="letter-signature">
<div class="author">${author}</div><time>${date}</time>
${letterChop}
</footer>`
}

// Only recognize standalone lines at the end of a rendered paragraph. Never
// transplant arbitrary HTML from an old letter into the signature.
function signedBody(body: string, writtenAt: Date) {
  let author = '', date = ''
  for (let i = 0; i < 2; i++) {
    const line = /(<p>|<br>\r?\n)((?:<(?:strong|em)>)?[^<\r\n]{1,60}(?:<\/(?:strong|em)>)?)<\/p>$/u.exec(body)
    if (!line) break
    const text = line[2].replace(/<\/?(?:strong|em)>/gu, '').trim()
    if (!date && /^(?:[\d〇零一二三四五六七八九]{4}年[\d一二三四五六七八九十]{1,3}月[\d一二三四五六七八九十]{1,3}日|\d{4}[-./]\d{1,2}[-./]\d{1,2})$/u.test(text)) date = text
    else if (!author && /^(?:[—-]{1,2}\s*)?(?:我|另一个你|未来的你|[\p{Script=Han}]{1,12}的我|你的(?:老)?朋友|岁末来信|ChatGPT|DeepSeek|DSH)$/iu.test(text)) author = text
    else break
    body = body.slice(0, line.index).trimEnd() + (line[1] === '<p>' ? '' : '</p>')
  }
  return `<div class="letter-body">
${body}
</div>
${signature(escapeHtml(author || '我'), escapeHtml(date || signatureDate(writtenAt)))}`
}

export function withQuickSignature(html: string, writtenAt: Date): string {
  const marker = '<div class="letter-body">'
  const start = html.lastIndexOf(marker)
  const cssEnd = html.lastIndexOf('</style>', start)
  if (start < 0 || cssEnd < 0 || !html.slice(cssEnd, start).includes('<svg class="postmark"')) return html
  const end = html.indexOf('</div>', start)
  if (end < 0) return html
  const tail = html.slice(end)
  // Restrict migration to known quick-template footers. Already updated or
  // custom signatures do not match. Keep the original (escaped) author/date.
  const aligned = tail
    .replace('<footer class="letter-signature" data-long>', '<footer class="letter-signature">')
    .replace('<span>见</span><span>字</span><span>如</span><span>面</span>', '<span>见字如面</span>')
    .replace(/(<footer class="letter-signature">\s*)<div>(<div class="author">[^<>]{1,80}<\/div><time>[^<>]{1,32}<\/time>)<\/div>/u, '$1$2')
  const previous = /^<\/div>\s*<footer class="letter-signature">\s*<div class="author">([^<>]{1,80})<\/div><time>([^<>]{1,32})<\/time>\s*(?:<div class="seal" aria-hidden="true"><span>冬安<\/span>|<div class="letter-chop" aria-hidden="true"><span>见字如面<\/span>)<\/div>\s*<\/footer>\s*<\/main>\s*<\/body>\s*<\/html>\s*$/u.exec(aligned)
  if (previous) {
    return html.slice(0, cssEnd) + signatureStyle + html.slice(cssEnd, end + '</div>'.length) + '\n' +
      signature(previous[1], previous[2]) + tail.slice(tail.indexOf('</footer>') + '</footer>'.length)
  }
  if (!/^<\/div>\s*<footer class="seal" aria-hidden="true"><span>冬安<\/span><\/footer>\s*<\/main>\s*<\/body>\s*<\/html>\s*$/u.test(tail)) return html
  const body = html.slice(start + marker.length, end).trim()
  return html.slice(0, cssEnd) + signatureStyle + html.slice(cssEnd, start) +
    signedBody(body, writtenAt) + html.slice(html.indexOf('</footer>', end) + '</footer>'.length)
}

export function renderLetter(markdown: string, options: { fontCss?: string; dateRange?: string; writtenAt?: Date } = {}): string {
  if (typeof markdown !== 'string') throw new Error('DSH 没有生成来信正文')
  const source = markdown.trim()
  const fenced = /^```(?:markdown|md)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/iu.exec(source)
  const lines = (fenced?.[1] ?? source).trim().split(/\r?\n/u)
  const heading = /^#[ \t]+(.+)$/u.exec(lines[0] ?? '')
  if (heading) lines.shift()
  const title = heading?.[1] ?? letterName
  const year = options.dateRange?.match(/\b\d{4}\b/gu)?.at(-1)
  const body = renderBlocks(lines)
  if (!body) throw new Error('DSH 没有生成来信正文')

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'">
<title>${escapeHtml(title)}</title>
<style>
${embeddedFont(options.fontCss)}${style}${signatureStyle}
</style>
</head>
<body>
<main>
<header>
<svg class="postmark" viewBox="0 0 120 76" aria-hidden="true" stroke="currentColor" fill="none">
  <path d="M1 30q10-6 22 0t23 0M1 36q10-6 22 0t23 0M1 42q10-6 22 0t23 0"/>
  <circle cx="81" cy="37" r="34"/><circle cx="81" cy="37" r="31" stroke-dasharray="1 2"/>
  <path d="M53 27h56M53 47h56M72 21l9-6 9 6M68 54q13 7 26 0"/>
  <text x="81" y="42" font-size="14" text-anchor="middle" stroke="none" fill="currentColor">${year ?? '岁末'}</text>
</svg>
${heading ? `<p class="label">${letterName}</p>\n` : ''}<h1>${inline(title)}</h1>
${options.dateRange ? `<p class="date-range">${escapeHtml(options.dateRange)}</p>\n` : ''}</header>
${signedBody(body, options.writtenAt ?? new Date())}
</main>
</body>
</html>
`
}
