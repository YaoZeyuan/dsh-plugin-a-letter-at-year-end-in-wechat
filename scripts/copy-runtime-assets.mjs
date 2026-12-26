import { copyFile } from 'node:fs/promises'

await Promise.all(['letter-prompt.md', 'letter-handoff-prompt.md'].map(file => copyFile(
  new URL('../src/' + file, import.meta.url),
  new URL('../dist/' + file, import.meta.url),
)))
