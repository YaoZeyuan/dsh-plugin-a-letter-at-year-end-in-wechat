import { readFile } from 'node:fs/promises'

// Both modes use the same invitation, including retries after a model limit.
export async function letterOpening(dateRange?: string, signal?: AbortSignal): Promise<string> {
  const template = await readFile(new URL('./letter-prompt.md', import.meta.url), { encoding: 'utf8', signal })
  const year = dateRange?.match(/\b\d{4}\b/gu)?.at(-1) ?? '这一'
  return template.trim().replace(/\r\n/gu, '\n').replace('{{year}}', year)
}
