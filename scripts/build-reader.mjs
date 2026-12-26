import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const typescript = createRequire(import.meta.url).resolve('typescript/package.json')
const compiler = join(dirname(typescript), 'bin', 'tsc')
const project = fileURLToPath(new URL('../reader/tsconfig.json', import.meta.url))
const result = spawnSync(process.execPath, [compiler, '--project', project], { stdio: 'inherit' })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
