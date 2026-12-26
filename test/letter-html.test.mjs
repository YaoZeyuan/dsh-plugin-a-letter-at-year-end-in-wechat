import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderLetter } from '../dist/letter-html.js'

test('renders Markdown in the fixed letter template and escapes model text and metadata', () => {
  const markdown = '```markdown\n# 给这一年的你\n\n## 记得这件事\n\n你好，**辛苦了**。\n\n' +
    '> 一段旧话\n> 下半句\n\n- *去走走*\n- 再看看\n\n' +
    '<script>alert(1)</script>\n[链接](https://example.invalid/)\n```'
  const output = renderLetter(markdown, { dateRange: '2025 < 2026' })

  assert.match(output, /<h1>给这一年的你<\/h1>/u)
  assert.match(output, /<h2>记得这件事<\/h2>/u)
  assert.match(output, /<strong>辛苦了<\/strong>/u)
  assert.match(output, /<blockquote>一段旧话<br>\n下半句<\/blockquote>/u)
  assert.match(output, /<ul><li><em>去走走<\/em><\/li>\n<li>再看看<\/li><\/ul>/u)
  assert.match(output, /2025 &lt; 2026/u)
  assert.match(output, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/u)
  assert.doesNotMatch(output, /<script|\shref=/iu)
})

test('embeds vetted font faces for offline viewing and ignores extra CSS', () => {
  const fontHeader = Buffer.alloc(48)
  fontHeader.write('wOF2')
  fontHeader.writeUInt32BE(fontHeader.length, 8)
  const data = fontHeader.toString('base64')
  const fontCss = `@font-face { font-family: TsangerJinKai02; src: url('data:font/woff2;base64,${data}'); }\n` +
    '</style><script>alert(1)</script>@import url(https://example.invalid/theme.css);'
  const output = renderLetter('正文', { fontCss })

  assert.match(output, /font-src data:/u)
  assert.ok(output.includes(`data:font/woff2;base64,${data}`))
  assert.doesNotMatch(output, /<script|@import|example\.invalid/iu)
  assert.match(renderLetter('正文'), /local\('TsangerJinKai02 W04'\)/u)
})

test('rejects a letter containing only a title', () => {
  assert.throws(() => renderLetter('# 给这一年的你'), /没有生成来信正文/u)
})
