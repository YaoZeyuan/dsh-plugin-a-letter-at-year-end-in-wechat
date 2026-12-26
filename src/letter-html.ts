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
  background: #efebe2;
  color: #292720;
  font: 18px/1.85 '${letterFontFamily}', 'Kaiti SC', KaiTi, '楷体', 'Songti SC', SimSun, serif;
}
*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; padding: clamp(.65rem, 5vw, 4rem) clamp(.65rem, 4vw, 2rem); }
main {
  max-width: 45rem;
  margin: 0 auto;
  padding: clamp(1.3rem, 7vw, 4.2rem);
  background: #fdfaf1;
  border: 1px solid #ddd5c5;
  box-shadow: 0 .5rem 2rem #3d332314;
  overflow-wrap: anywhere;
}
header { margin-bottom: 1.85rem; padding-bottom: 1.4rem; border-bottom: 1px solid #d8ccbc; }
h1, h2, h3, h4, h5, h6 { line-height: 1.32; }
h1 { margin: 0; font-size: clamp(1.75rem, 5vw, 2.8rem); font-weight: 600; }
h2 { font-size: 1.45rem; }
h3 { font-size: 1.25rem; }
.label, .date-range { color: #655a4b; }
.label { margin-bottom: .4rem; font-size: .82rem; letter-spacing: .12em; }
.date-range { margin: .6rem 0 0; font-size: .88rem; }
p, ul, ol { margin: 0 0 1.05em; }
ul, ol { padding-inline-start: 1.5em; }
blockquote { margin: 1.1em 0; padding-inline-start: .9em; border-inline-start: 2px solid #87957b; color: #4b5846; }
hr { margin: 1.65em auto; width: 3em; border: 0; border-top: 1px solid #b9a894; }
code { font-size: .88em; }
.letter-body > :last-child { margin-bottom: 0; }
@media print {
  :root, main { background: #fff; }
  body, main { margin: 0; padding: 0; }
  main { max-width: none; border: 0; box-shadow: none; }
  h1, h2, h3, h4, h5, h6 { break-after: avoid; }
}
`

export function renderLetter(markdown: string, options: { fontCss?: string; dateRange?: string } = {}): string {
  if (typeof markdown !== 'string') throw new Error('DSH 没有生成来信正文')
  const source = markdown.trim()
  const fenced = /^```(?:markdown|md)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/iu.exec(source)
  const lines = (fenced?.[1] ?? source).trim().split(/\r?\n/u)
  const heading = /^#[ \t]+(.+)$/u.exec(lines[0] ?? '')
  if (heading) lines.shift()
  const title = heading?.[1] ?? letterName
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
${embeddedFont(options.fontCss)}${style}
</style>
</head>
<body>
<main>
<header>
${heading ? `<p class="label">${letterName}</p>\n` : ''}<h1>${inline(title)}</h1>
${options.dateRange ? `<p class="date-range">${escapeHtml(options.dateRange)}</p>\n` : ''}</header>
<div class="letter-body">
${body}
</div>
</main>
</body>
</html>
`
}
