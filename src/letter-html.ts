function escapeHtml(text: string) {
  const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
  return text.replace(/[&<>"']/g, char => entities[char])
}

function inline(text: string) {
  return escapeHtml(text).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
}

function paragraph(lines: readonly string[]) {
  return '<p>' + lines.map(inline).join('<br>\n') + '</p>'
}

export function renderLetter(markdown: string) {
  if (typeof markdown !== 'string' || !markdown.trim()) throw new Error('DSH 没有生成来信内容')
  const sections: string[] = []
  let lines: string[] = []
  const flush = () => {
    if (lines.length) sections.push(paragraph(lines))
    lines = []
  }
  for (const raw of markdown.trim().split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) { flush(); continue }
    const heading = /^(#{1,4})\s+(.+)$/u.exec(line)
    if (heading) {
      flush()
      const tag = 'h' + Math.min(4, heading[1].length + 1)
      sections.push('<' + tag + '>' + inline(heading[2]) + '</' + tag + '>')
      continue
    }
    if (line.startsWith('> ')) {
      flush()
      sections.push('<blockquote>' + inline(line.slice(2)) + '</blockquote>')
      continue
    }
    lines.push(line)
  }
  flush()
  return '<!DOCTYPE html>\n<html lang="zh-CN">\n<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">\n' +
    '<title>岁末来信</title>\n<style>\n' +
    'html{background:#f2f0e9;color:#292924;font:17px/1.8 Georgia,"Songti SC","SimSun",serif}' +
    'body{margin:0}main{max-width:42rem;margin:3rem auto;background:#fffcf5;padding:clamp(1.3rem,5vw,4rem);' +
    'overflow-wrap:anywhere;border:1px solid #dbd7c9}h1,h2,h3,h4{line-height:1.35}h1{font-size:2rem;margin-top:0}' +
    'p{margin:0 0 1.15em}blockquote{margin:1em 0;padding-left:1em;border-left:2px solid #819469;color:#506047}' +
    '@media(max-width:48rem){main{margin:0;border:0}}@media print{html,main{background:white}main{margin:0;border:0}}\n' +
    '</style>\n<main>\n<h1>岁末来信</h1>\n' + sections.join('\n') + '\n</main>\n</html>\n'
}
