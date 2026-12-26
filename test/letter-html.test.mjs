import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderLetter, withQuickSignature } from '../dist/letter-html.js'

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

const writtenAt = new Date('2026-12-25T16:01:00Z')

test('signs in Beijing time next to a season-neutral seal, independent of the selected year', () => {
  const html = renderLetter('给你的一封信。', { writtenAt, dateRange: '2024-01-01 至 2024-12-31' })
  assert.match(html, /<div class="author">我<\/div><time>二〇二六年十二月二十六日<\/time>/u)
  assert.match(html, /2024<\/text>/u)
  assert.match(html, /class="letter-chop"[^>]*><span>见字如面<\/span>/u)
  assert.doesNotMatch(html, /冬安/u)
  assert.equal(withQuickSignature(html, new Date()), html)
  const january = renderLetter('正文', { writtenAt: new Date('2026-12-31T16:00Z') })
  assert.match(january, /二〇二七年一月一日/u)
})

test('preserves existing closing lines once and fills only missing parts', () => {
  for (const suffix of ['**我**', '我\n二〇二六年十二月二十六日', '二〇二六年十二月二十六日']) {
    const html = renderLetter('见字如面\n' + suffix, { writtenAt })
    assert.equal(html.match(/我/gu)?.length, 1)
    assert.equal(html.match(/二〇二六年十二月二十六日/gu)?.length, 1)
    assert.match(html, /<p>见字如面<\/p>/u)
  }
  const custom = renderLetter('晚安。\n\n——你的老朋友\n\n2025年11月30日', { writtenAt })
  assert.match(custom, /<div class="author">——你的老朋友<\/div><time>2025年11月30日<\/time>/u)
  assert.doesNotMatch(custom, /二〇二六年/u)
  assert.match(renderLetter('正文\n\n> 我', { writtenAt }), /<blockquote>我<\/blockquote>/u)
})

test('only upgrades the old quick template and never modifies an unrelated letter', () => {
  const old = '<html><head><style></style></head><body><main><header><svg class="postmark"></svg></header>' +
    '<div class="letter-body">\n<p>原文 &lt;script&gt;</p>\n</div>\n' +
    '<footer class="seal" aria-hidden="true"><span>冬安</span></footer>\n</main></body></html>'
  const upgraded = withQuickSignature(old, writtenAt)
  assert.match(upgraded, /原文 &lt;script&gt;/u)
  assert.match(upgraded, /<div class="author">我<\/div><time>二〇二六年十二月二十六日<\/time>/u)
  assert.equal(withQuickSignature(upgraded, new Date()), upgraded)
  const signed = old.replace('</p>', '</p><p>我</p><p>2025年1月1日</p>')
  const formatted = withQuickSignature(signed, writtenAt)
  assert.match(formatted, /<div class="author">我<\/div><time>2025年1月1日<\/time>/u)
  assert.equal(formatted.match(/2025年1月1日/gu)?.length, 1)
  assert.doesNotMatch(formatted, /冬安/u)
  const other = old.replace('postmark', 'other')
  assert.equal(withQuickSignature(other, writtenAt), other)
  assert.equal(withQuickSignature('<html></html>', writtenAt), '<html></html>')
})

test('updates only the old quick seal without changing the existing signature, date or prose', () => {
  const old = '<html><head><style></style></head><body><main><header><svg class="postmark"></svg></header>' +
    '<div class="letter-body">\n<p>去年你说，冬安。</p>\n</div>\n<footer class="letter-signature">\n' +
    '<div><div class="author">你的老朋友</div><time>2025年4月6日</time></div>\n' +
    '<div class="seal" aria-hidden="true"><span>冬安</span></div>\n</footer>\n</main></body></html>'
  const updated = withQuickSignature(old, writtenAt)
  assert.match(updated, /<p>去年你说，冬安。<\/p>/u)
  assert.match(updated, /<div class="author">你的老朋友<\/div><time>2025年4月6日<\/time>/u)
  assert.match(updated, /<span>见字如面<\/span>/u)
  assert.equal(updated.match(/冬安/gu)?.length, 1)
  assert.equal(withQuickSignature(updated, new Date()), updated)
  const custom = old.replace('<span>冬安', '<span>自定')
  assert.equal(withQuickSignature(custom, writtenAt), custom)
})
