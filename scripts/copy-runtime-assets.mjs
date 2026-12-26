import { copyFile } from 'node:fs/promises'

await copyFile(
  new URL('../src/letter-prompt.md', import.meta.url),
  new URL('../dist/letter-prompt.md', import.meta.url),
)
