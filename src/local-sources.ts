import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { realpath as resolveRealPath } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import type { StoredSource } from './contracts.js'

const dataNames = ['xwechat_files', 'WeChat Files']
const appNames = ['Weixin', 'WeChat', '微信']
const windowsExecutables = ['Weixin.exe', 'WeChat.exe']
const macBundleIds = ['com.tencent.xinWeChat', 'com.tencent.WeChat']
const run = promisify(execFile)
const realpath = promisify(resolveRealPath)

interface LocatedSource {
  source: StoredSource
  actualPath: string
}

interface DiscoveryOptions {
  home?: string
  platform?: NodeJS.Platform
  appData?: string
  installationRoots?: string[]
}

function sourceId(account: string, path: string) {
  const hex = createHash('sha256').update(account + '\0' + path.toLowerCase()).digest('hex')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-')
}

function localAbsolute(path: string) {
  return isAbsolute(path) && !/^(?:\\\\|\/\/)/u.test(path)
}

async function directory(path: string) {
  return (await lstat(path).catch(() => undefined))?.isDirectory() ?? false
}

async function file(path: string) {
  return (await lstat(path).catch(() => undefined))?.isFile() ?? false
}

async function entries(path: string) {
  return readdir(path, { withFileTypes: true }).catch(() => [])
}

function dataDirectories(path: string) {
  return dataNames.map(name => join(path, name))
}

function contains(root: string, path: string) {
  const child = relative(root, path)
  return child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child)
}

async function atRoot(root: string): Promise<LocatedSource[]> {
  if (!localAbsolute(root)) return []
  const actual = await realpath(root).catch(() => undefined)
  if (!actual || !localAbsolute(actual) || !(await directory(actual))) return []

  const name = basename(root).toLowerCase()
  let direct: string | undefined
  if (name === 'message' && basename(dirname(root)).toLowerCase() === 'db_storage') direct = dirname(root)
  else if (name === 'db_storage') direct = root
  else if (await directory(join(root, 'db_storage'))) direct = join(root, 'db_storage')
  const boundary = name === 'message' && direct ? dirname(actual) : actual
  const candidates = direct
    ? [direct]
    : (await entries(root))
      .filter(item => item.isDirectory() && /^[\w.-]{1,128}$/u.test(item.name))
      .map(item => join(root, item.name, 'db_storage'))

  const results = await Promise.all(candidates.map(async databasePath => {
    const account = basename(dirname(databasePath))
    if (!/^[\w.-]{1,128}$/u.test(account) || !(await directory(databasePath))) return
    const actualPath = await realpath(databasePath).catch(() => undefined)
    if (!actualPath || !(contains(boundary, actualPath))) return
    const messagePath = join(databasePath, 'message')
    if (!(await directory(messagePath))) return
    const messages = await entries(messagePath)
    if (!messages.some(item => item.isFile() && /^(?:biz_)?message_\d+\.db$/iu.test(item.name))) return
    return { source: { id: sourceId(account, databasePath), account, databasePath, label: account }, actualPath }
  }))
  return results.filter(item => item !== undefined)
}

async function collect(roots: string[], platform: NodeJS.Platform) {
  const sources = (await Promise.all([...new Set(roots)].map(atRoot))).flat()
  const seen = new Set<string>()
  const result: StoredSource[] = []
  for (const { source, actualPath } of sources) {
    const key = platform === 'win32' ? actualPath.toLowerCase() : actualPath
    if (seen.has(key)) continue
    seen.add(key)
    result.push(source)
  }
  return result
}

async function powershell(script: string) {
  const systemRoot = process.env.SystemRoot
  if (!systemRoot || !localAbsolute(systemRoot)) return []
  const executable = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const command = '[Console]::OutputEncoding = [Text.Encoding]::UTF8' + '\n' + script
  const { stdout } = await run(executable, [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64'),
  ], { windowsHide: true, timeout: 4_000, maxBuffer: 64 * 1024 }).catch(() => ({ stdout: '' }))
  return stdout.split(/\r?\n/u).map(line => line.trim()).filter(localAbsolute)
}

async function shortcutTargets() {
  return powershell(String.raw`
    $shortcutReader = New-Object -ComObject WScript.Shell
    foreach ($kind in @('DesktopDirectory','CommonDesktopDirectory','Programs','CommonPrograms')) {
      $folder = [Environment]::GetFolderPath($kind)
      if (-not $folder -or $folder.StartsWith('\\')) { continue }
      $shortcutFolders = @($folder)
      foreach ($product in @('Tencent','WeChat','Weixin','微信')) {
        $shortcutFolders += Join-Path $folder $product
      }
      foreach ($shortcutFolder in $shortcutFolders) {
        foreach ($name in @('WeChat','Weixin','微信')) {
          $shortcutPath = Join-Path $shortcutFolder ($name + '.lnk')
          if (Test-Path -LiteralPath $shortcutPath -PathType Leaf) {
            try { $shortcutReader.CreateShortcut($shortcutPath).TargetPath } catch {}
          }
        }
      }
    }
  `)
}

async function configuredWindowsDirectories(appData: string | undefined) {
  if (!appData || !localAbsolute(appData)) return []
  const folder = join(appData, 'Tencent', 'xwechat', 'config')
  const configs = (await entries(folder)).filter(item => item.isFile() && /\.ini$/iu.test(item.name)).slice(0, 128)
  const paths = await Promise.all(configs.map(async item => {
    const handle = await open(join(folder, item.name), 'r').catch(() => undefined)
    if (!handle) return
    try {
      const buffer = Buffer.alloc(2048)
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
      const prefix = buffer.subarray(0, bytesRead).toString('utf8')
      if (bytesRead === buffer.length && !prefix.includes('\n')) return
      const [line] = prefix.replace(/^\uFEFF/u, '').split(/\r?\n/u, 1)
      const path = line.trim().replace(/^"|"$/gu, '')
      if (localAbsolute(path)) return path
    } catch {
      return
    } finally {
      await handle.close().catch(() => undefined)
    }
  }))
  return paths.filter(path => path !== undefined).flatMap(path => [path, ...dataDirectories(path)])
}

function macDirectories(home: string, ids: string[]) {
  const support = join(home, 'Library', 'Application Support')
  return [
    ...ids.flatMap(id => {
      const data = join(home, 'Library', 'Containers', id, 'Data')
      const containerSupport = join(data, 'Library', 'Application Support')
      return [join(data, 'Documents'), join(containerSupport, id), join(support, id)]
    }),
    join(support, 'WeChat'),
    join(support, 'Weixin'),
  ].flatMap(root => [...dataDirectories(root), root])
}

async function installedWindowsDirectories(roots: string[], targets: string[], selected: string[]) {
  const known = roots.filter(localAbsolute).flatMap(root => appNames.flatMap(app => [
    join(root, 'Tencent', app), join(root, 'Programs', app), join(root, app),
  ]))
  const fromShortcuts = targets.filter(path => windowsExecutables.some(name => name.toLowerCase() === basename(path).toLowerCase()))
    .map(dirname)
  const installations = await Promise.all([...new Set([...selected, ...known, ...fromShortcuts])].map(async root => {
    const executables = await Promise.all(windowsExecutables.map(name => file(join(root, name))))
    if (executables.some(Boolean)) return [...dataDirectories(root), ...dataDirectories(dirname(root))]
    return []
  }))
  return installations.flat()
}

async function macInstallations(roots: string[], selected: string[], native: boolean) {
  const known = roots.filter(localAbsolute).flatMap(root => appNames.map(name => join(root, name + '.app')))
  const candidates = selected.flatMap(path => [path, ...appNames.map(name => join(path, name + '.app'))])
  const installations = await Promise.all([...new Set([...candidates, ...known])].map(async bundle => {
    if (!/\.app$/iu.test(bundle)) return
    const plist = join(bundle, 'Contents', 'Info.plist')
    if (!(await file(plist))) return
    const { stdout } = native
      ? await run('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', plist], { timeout: 1_500, maxBuffer: 8192 })
        .catch(() => ({ stdout: '' }))
      : { stdout: '' }
    const id = stdout.trim()
    const knownProduct = appNames.some(name => basename(bundle).toLowerCase() === (name + '.app').toLowerCase())
    if (/^com\.tencent\.(?:xin)?wechat(?:[.-][\w-]+)*$/iu.test(id)) {
      return { bundle, id }
    }
    if (!id && knownProduct) return { bundle }
  }))
  return installations.filter(item => item !== undefined)
}

export async function discoverSources({
  home, platform = process.platform, appData, installationRoots,
}: DiscoveryOptions = {}): Promise<StoredSource[]> {
  const native = home === undefined && platform === process.platform
  const userHome = home ?? homedir()
  const documents = join(userHome, 'Documents')
  const defaults = dataDirectories(documents)
  if (platform === 'darwin') defaults.push(...macDirectories(userHome, macBundleIds))
  const direct = await collect(defaults, platform)
  if (direct.length && (platform !== 'win32' || !native)) return direct

  if (platform === 'win32') {
    if (native) {
      const knownDocuments = await powershell("[Environment]::GetFolderPath('MyDocuments')")
      const moved = knownDocuments.filter(path => path.toLowerCase() !== documents.toLowerCase())
      defaults.push(...moved.flatMap(dataDirectories))
    }
    // A historical account at the default location can coexist with today's configured folder.
    const configured = await collect([...defaults, ...await configuredWindowsDirectories(
      appData ?? (native ? process.env.APPDATA : undefined))], platform)
    if (configured.length) return configured

    const standard = installationRoots ?? (native
      ? [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramW6432, process.env.LOCALAPPDATA]
        .filter(root => root !== undefined)
      : [])
    const shortcuts = native ? await shortcutTargets() : []
    return collect(await installedWindowsDirectories(standard, shortcuts, []), platform)
  }
  if (platform === 'darwin') {
    const standard = installationRoots ?? [join(userHome, 'Applications'), ...(native ? ['/Applications'] : [])]
    const installations = await macInstallations(standard, [], native)
    const roots = installations.flatMap(({ bundle, id }) => [
      ...dataDirectories(dirname(bundle)), ...(id ? macDirectories(userHome, [id]) : []),
    ])
    return collect(roots, platform)
  }
  return []
}

export async function discoverSourcesAt(location: string, options: DiscoveryOptions = {}): Promise<StoredSource[]> {
  if (!localAbsolute(location)) return []
  const path = await realpath(location).catch(() => undefined)
  if (!path || !localAbsolute(path) || !(await directory(path))) return []
  const platform = options.platform ?? process.platform
  const direct = platform === 'darwin' && /\.app$/iu.test(path) ? [] : await collect([path, ...dataDirectories(path)], platform)
  if (direct.length) return direct

  if (platform === 'win32') {
    const nearby = await installedWindowsDirectories([path], [], [path])
    if (!nearby.length) return []
    const local = await collect(nearby, platform)
    return local.length ? local : discoverSources(options)
  }
  if (platform === 'darwin') {
    const native = options.home === undefined && platform === process.platform
    const installations = await macInstallations([], [path], native)
    if (!installations.length) return []
    const near = await collect(installations.flatMap(({ bundle }) => dataDirectories(dirname(bundle))), platform)
    if (near.length) return near
    const ids = installations.flatMap(({ id }) => id ? [id] : [])
    const container = ids.length ? await collect(macDirectories(options.home ?? homedir(), ids), platform) : []
    return container.length ? container : discoverSources(options)
  }
  return []
}
