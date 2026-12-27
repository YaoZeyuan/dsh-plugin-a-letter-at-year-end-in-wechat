// The human-readable step is a label, not part of cache identity. Identical
// prompts can be reused in another batch, another round or an older task.
const noteKey = /^[a-f0-9]{64}$/u
const approvedBatch = /^(?:c[1-9]\d*|r[1-9]\d*(?:\.[12])*|t[1-9]\d*(?:\.[12])*|q[1-9]\d*|m[1-9]\d*\.[1-9]\d*|select|letter|editor|friend|final)$/u
const labels = ['01-对话细读', '02-群聊细读', '03-发现主题', '04-专题阅读', '05-整段取舍',
  '06-年度选材', '07-写初稿', '08-文学审稿', '09-朋友试读', '10-修订定稿']
const batchPattern = /^(?:r[1-9]\d*|q[1-9]\d*|m[1-9]\d*\.[1-9]\d*(?:\.pick)?|select|letter)(?:\.[1-9]\d*)*$/u
type Format = 'md' | 'refused'

export function noteName(batch: string, key: string, format: Format, annual = false, approvedStep?: number) {
  if (approvedStep !== undefined) {
    const label = approvedStep === 6 && batch.startsWith('c') ? '06-会话回望' : labels[approvedStep - 1]
    if (!label || !noteKey.test(key) || !approvedBatch.test(batch) || batch.length > 80) throw new Error('笔记标识无效')
    return label + (format === 'refused' ? '-拒答' : '') + '-' + batch + '-' + key + '.' + format
  }
  if (!noteKey.test(key) || !batchPattern.test(batch) || batch.length > 80) throw new Error('笔记标识无效')
  let step: string
  if (format === 'refused') step = '02-细读-拒答'
  else if (batch.startsWith('r')) step = '02-细读-摘记'
  else if (batch.startsWith('q')) step = annual ? '03-回查-跨月对读' : '03-回查-查找线索'
  else if (batch === 'select') step = '04-选材-确定材料'
  else if (batch.endsWith('.pick')) step = '04-选材-整段提名'
  else if (/^m\d+\.\d+$/u.test(batch)) step = '04-选材-分组取舍'
  else step = '04-选材-分段整理'
  return step + '-' + batch + '-' + key + '.' + format
}

// Only names from the directory with our fixed format are eligible, never a
// path supplied in a log. Old hash-only files remain usable without conversion.
export function noteFiles(names: string[]) {
  const files = new Map<string, string>()
  for (const name of names) {
    // A legacy refusal had no recorded step number. Do not guess one.
    const legacy = /^02-细读-拒答-旧记录-([a-f0-9]{64}\.refused)$/u.exec(name)
    if (legacy) {
      files.set(legacy[1], name)
      continue
    }
    const match = /^(?:(.+)-([a-z0-9.]{1,80})-)?([a-f0-9]{64})\.(md|refused)$/u.exec(name)
    if (!match) continue
    const [, label, batch, key, format] = match
    const phase = label?.replace(/-拒答$/u, '')
    const approvedStep = phase === '06-会话回望' ? 6 : labels.indexOf(phase) + 1
    if (batch && approvedStep && (!approvedBatch.test(batch) ||
      name !== noteName(batch, key, format as Format, false, approvedStep))) continue
    if (batch && !approvedStep && (!batchPattern.test(batch) ||
      name !== noteName(batch, key, format as Format, label === '03-回查-跨月对读'))) continue
    const suffix = key + '.' + format
    if (batch || !files.has(suffix)) files.set(suffix, name)
  }
  return files
}
