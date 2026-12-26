export const letterFontFile = '来信字体.css'
export const letterFontFamily = 'TsangerJinKai02'
export const maxLetterFontImportBytes = 12 * 1024 * 1024

export const fallbackLetterFont = `@font-face {
  font-family: '${letterFontFamily}';
  src: local('TsangerJinKai02 W04'), local('TsangerJinKai02-W04'), local('仓耳今楷02-W04');
  font-weight: 400;
  font-style: normal;
  font-display: swap;
}\n`

function descriptors(face: string): Map<string, string> | undefined {
  const values = new Map<string, string>()
  // The semicolon in data:font/woff2;base64,... is part of the URL.
  for (const declaration of face.split(/;\s*(?=[a-z-]+\s*:|$)/i)) {
    if (!declaration.trim()) continue
    const colon = declaration.indexOf(':')
    if (colon < 1) return
    const name = declaration.slice(0, colon).trim().toLowerCase()
    if (values.has(name)) return
    values.set(name, declaration.slice(colon + 1).trim())
  }
  return values
}

function validRange(range: string): boolean {
  const bounds = /^U\+([0-9A-F]{1,6})(?:-([0-9A-F]{1,6}))?$/.exec(range)
  if (bounds) {
    const start = parseInt(bounds[1]!, 16)
    const end = parseInt(bounds[2] ?? bounds[1]!, 16)
    return start <= end && end <= 0x10ffff
  }

  const wildcard = /^U\+([0-9A-F]{0,5})(\?{1,6})$/.exec(range)
  if (!wildcard || wildcard[1]!.length + wildcard[2]!.length > 6) return false
  return parseInt(wildcard[1]! + 'F'.repeat(wildcard[2]!.length), 16) <= 0x10ffff
}

function normalizedFace(face: string): string | undefined {
  const values = descriptors(face)
  if (!values || !/^(['"]?)TsangerJinKai02\1$/i.test(values.get('font-family') ?? '')) return
  const inline = /^url\(\s*(['"]?)data:font\/woff2;base64,([A-Za-z0-9+/]+={0,2})\1\s*\)\s*(?:format\(\s*(['"]?)woff2\3\s*\))?$/i
    .exec(values.get('src') ?? '')
  if (!inline) return
  const bytes = Buffer.from(inline[2]!, 'base64')
  if (bytes.length < 48 || bytes.toString('latin1', 0, 4) !== 'wOF2' || bytes.readUInt32BE(8) !== bytes.length) return

  const style = (values.get('font-style') ?? 'normal').toLowerCase()
  const weight = (values.get('font-weight') ?? '400').toLowerCase()
  if (!['normal', 'italic'].includes(style) || !/^(?:[1-9][0-9]{0,2}|1000|normal|bold)$/.test(weight)) return
  const range = values.get('unicode-range')
  const unicode = range?.toUpperCase().split(',').map(item => item.trim())
  if (unicode && !unicode.every(validRange)) return

  return `@font-face {
  font-family: '${letterFontFamily}';
  src: url('data:font/woff2;base64,${bytes.toString('base64')}') format('woff2');
  font-weight: ${weight};
  font-style: ${style};
  font-display: swap;
${unicode ? '  unicode-range: ' + unicode.join(', ') + ';\n' : ''}}\n`
}

export function importLetterFont(source: string): string {
  if (Buffer.byteLength(source, 'utf8') > maxLetterFontImportBytes) throw new Error('字体文件不能超过 12 MB')
  const faces = new Set<string>()
  for (const match of source.matchAll(/@font-face\s*\{([^{}]*)\}/gi)) {
    const face = normalizedFace(match[1]!)
    if (face) faces.add(face)
  }
  if (!faces.size) throw new Error('未找到内嵌仓耳今楷 02 W04 字体，请选择带字体的 HTML 或 CSS 文件')
  return [...faces].join('\n')
}
