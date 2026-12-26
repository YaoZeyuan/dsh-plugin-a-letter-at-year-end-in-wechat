import 'reflect-metadata'
import { lstat, readFile } from 'node:fs/promises'
import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http'
import {
  Catch, Controller, Get, HttpCode, HttpException, Inject, Module, NotFoundException,
  Param, Post, Query, Req, Res, createParamDecorator,
} from '@nestjs/common'
import type { ArgumentsHost, DynamicModule, ExceptionFilter, ExecutionContext } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { ExpressAdapter } from '@nestjs/platform-express'
import type { LetterState } from './contracts.js'
import { attachmentHeader } from './letter-file.js'
import { maxLetterFontImportBytes } from './letter-font.js'
import { withQuickSignature } from './letter-html.js'
import { fail, isId, isRecord, LetterService } from './service.js'

export const PREFIX = '/dsh/wechat-year-end-letter'
const webRoot = new URL('./web/', import.meta.url)
const html = 'text/html; charset=utf-8'
const csp = "default-src 'self'; img-src 'self' https://qlogo.cn https://*.qlogo.cn https://qpic.cn https://*.qpic.cn; form-action 'self'; base-uri 'none'; frame-ancestors 'self'"
const letterPolicy = "sandbox; default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"
// The sandboxed letter owns its own scrollbars. Keep this style out of saved HTML.
const readingStyle = `<style media="screen">
  :root, body { scrollbar-width: none !important; }
  :root::-webkit-scrollbar, body::-webkit-scrollbar { display: none !important; }
</style>`

function previewLetter(contents: Buffer | string): string {
  // Free-mode letters can omit the head and body tags.
  return contents.toString().replace(/<\/(?:head|body|html)\s*>|$/iu, tag => readingStyle + tag)
}

const missing = '找不到这个岁末来信页面'
const assetTypes: Readonly<Record<string, string | undefined>> = {
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  webp: 'image/webp',
  woff2: 'font/woff2',
}

type ServiceOptions = ConstructorParameters<typeof LetterService>[0]
type HostOptions = Omit<ServiceOptions, 'startSupported'> & {
  runtime?: Pick<NodeJS.Process, 'platform' | 'arch'>
}
type OpenFile = (target: string) => Promise<void>
type Input = Record<string, unknown>
type Lifetime = { stopping: boolean; analyticsOrigin?: string }
const OPEN_FILE = Symbol('岁末来信本机文件打开')
const LIFETIME = Symbol('岁末来信应用生命周期')

function markLocalResponse(response: ServerResponse): void {
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('Referrer-Policy', 'no-referrer')
}

export function sendLetterError(error: unknown, response: ServerResponse): void {
  if (response.headersSent || response.destroyed) return
  const candidate = error instanceof HttpException ? error.getStatus() : isRecord(error) ? error.status : undefined
  const status = typeof candidate === 'number' && Number.isInteger(candidate) && candidate >= 400 && candidate <= 599
    ? candidate : 500
  const detail = status !== 500 && !(error instanceof NotFoundException) && isRecord(error) && typeof error.message === 'string'
    ? error.message : status === 404 ? missing : '岁末来信未能完成本机操作'
  markLocalResponse(response)
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify({ error: detail }))
}

@Catch()
class LetterExceptionFilter implements ExceptionFilter {
  catch(error: unknown, context: ArgumentsHost): void {
    sendLetterError(error, context.switchToHttp().getResponse<ServerResponse>())
  }
}

function assertActive(lifetime: Lifetime): void {
  if (lifetime.stopping) fail(503, '岁末来信正在停止')
}

function assertGet(request: IncomingMessage): void {
  if (request.method !== 'GET') fail(404, missing)
}

function pathId(value: string): string {
  if (!isId(value)) fail(404, missing)
  return value
}

function pathname(request: IncomingMessage): string {
  return new URL(request.url ?? '/', 'http://localhost').pathname
}

async function readPanelBody(request: IncomingMessage, type: string, limit: number, tooLarge: string): Promise<string> {
  if (request.headers['x-year-end-letter'] !== '1') fail(403, '请在岁末来信面板中操作')
  if (request.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase() !== type) fail(415, '请求内容格式不支持')
  if (Number(request.headers['content-length']) > limit) fail(413, tooLarge)
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
    length += buffer.length
    if (length > limit) fail(413, tooLarge)
    chunks.push(buffer)
  }
  return Buffer.concat(chunks, length).toString('utf8')
}

const PanelInput = createParamDecorator(async (_: unknown, context: ExecutionContext): Promise<Input> => {
  const request = context.switchToHttp().getRequest<IncomingMessage & { params?: { id?: string } }>()
  if (request.params?.id !== undefined) pathId(request.params.id)
  const text = await readPanelBody(request, 'application/json', 1024 * 1024, '所选会话过多')
  try {
    const value: unknown = JSON.parse(text)
    if (isRecord(value)) return value
  } catch { /* The response below covers invalid JSON and non-object values. */ }
  fail(400, '请求参数有误')
})

async function sendWebFile(file: URL, type: string, head: boolean, response: ServerResponse, policy = csp): Promise<void> {
  const stat = await lstat(file).catch(() => undefined)
  if (!stat?.isFile()) fail(404, missing)
  const bytes = head ? undefined : await readFile(file)
  response.writeHead(200, {
    'Content-Type': type,
    'Content-Length': bytes?.byteLength ?? stat.size,
    'Content-Security-Policy': policy,
  })
  response.end(bytes)
}

@Controller(PREFIX)
class LetterPageController {
  constructor(
    @Inject(LetterService) private readonly service: LetterService,
    @Inject(LIFETIME) private readonly lifetime: Lifetime,
  ) {}

  @Get()
  async index(@Req() request: IncomingMessage, @Res() response: ServerResponse): Promise<void> {
    const path = pathname(request)
    if (path === PREFIX) {
      const { search } = new URL(request.url ?? '/', 'http://localhost')
      response.writeHead(302, { Location: PREFIX + '/' + search })
      response.end()
      return
    }
    if (path !== PREFIX + '/') fail(404, missing)
    await this.sendApp(request, response)
  }

  @Get('workspace')
  async workspace(@Req() request: IncomingMessage, @Res() response: ServerResponse): Promise<void> {
    if (pathname(request) !== PREFIX + '/workspace') fail(404, missing)
    await this.sendApp(request, response)
  }

  @Get('tasks/:id')
  async task(@Param('id') id: string, @Req() request: IncomingMessage, @Res() response: ServerResponse): Promise<void> {
    if (pathname(request) !== PREFIX + '/tasks/' + pathId(id)) fail(404, missing)
    await this.sendApp(request, response)
  }

  private async sendApp(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const origin = this.lifetime.analyticsOrigin
    const policy = origin ? csp + "; frame-src 'self' " + origin : csp
    await sendWebFile(new URL('index.html', webRoot), html, request.method === 'HEAD', response, policy)
  }

  @Get('assets/:file')
  async asset(@Param('file') file: string, @Req() request: IncomingMessage, @Res() response: ServerResponse): Promise<void> {
    const resource = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}\.([a-z0-9]+)$/u.exec(file)
    const type = resource && assetTypes[resource[1]]
    if (!type || pathname(request) !== PREFIX + '/assets/' + file) fail(404, missing)
    await sendWebFile(new URL('assets/' + file, webRoot), type, request.method === 'HEAD', response)
  }

  @Get('letters/:id')
  async letter(@Param('id') id: string, @Query('download') download: unknown, @Query('mode') mode: unknown,
    @Query('preview') preview: unknown,
    @Req() request: IncomingMessage, @Res() response: ServerResponse): Promise<void> {
    assertGet(request)
    if (pathname(request) !== PREFIX + '/letters/' + pathId(id)) fail(404, missing)
    if (mode !== undefined && mode !== 'free' && mode !== 'quick') fail(404, missing)
    const file = await this.service.artifact(id, 'letter', mode)
    // Upgrade unsigned quick letters for the response only. Preserve the
    // stored artifact and the exact bytes of any hand-written DSH letter.
    const contents = mode === 'quick'
      ? withQuickSignature(await readFile(file, 'utf8'), (await lstat(file)).mtime)
      : await readFile(file)
    if (download === '1') response.setHeader('Content-Disposition', attachmentHeader(this.service.downloadFilename(id)))
    response.writeHead(200, { 'Content-Type': html, 'Content-Security-Policy': letterPolicy })
    response.end(preview === '1' && download !== '1' ? previewLetter(contents) : contents)
  }
}

@Controller(PREFIX + '/api')
class LetterTaskController {
  constructor(
    @Inject(LetterService) private readonly service: LetterService,
    @Inject(OPEN_FILE) private readonly openFile: OpenFile,
    @Inject(LIFETIME) private readonly lifetime: Lifetime,
  ) {}

  private change(action: string, input: Input, id?: string): Promise<LetterState> {
    assertActive(this.lifetime)
    return this.service.change(action, input, id)
  }

  private async open(id: string, kind: 'letter' | 'folder'): Promise<LetterState> {
    const path = await this.service.artifact(pathId(id), kind)
    assertActive(this.lifetime)
    await this.openFile(path)
    return this.service.state()
  }

  @Get('state')
  state(@Req() request: IncomingMessage): Promise<LetterState> {
    assertGet(request)
    return this.service.refreshState()
  }

  @Get('analytics')
  analytics(@Req() request: IncomingMessage): { origin?: string } {
    assertGet(request)
    return { origin: this.lifetime.analyticsOrigin }
  }

  @Post('start')
  @HttpCode(200)
  start(@PanelInput() input: Input): Promise<LetterState> {
    return this.change('start', input)
  }

  @Post('stop')
  @HttpCode(200)
  stop(@PanelInput() input: Input): Promise<LetterState> {
    return this.change('stop', input)
  }

  @Post('logout')
  @HttpCode(200)
  logout(@PanelInput() input: Input): Promise<LetterState> {
    return this.change('logout', input)
  }

  @Post('detect')
  @HttpCode(200)
  detect(@PanelInput() input: Input): Promise<LetterState> {
    return this.change('detect', input)
  }

  @Post('tasks/:id/resume')
  @HttpCode(200)
  resume(@Param('id') id: string, @PanelInput() input: Input): Promise<LetterState> {
    return this.change('resume', input, id)
  }

  @Post('tasks/:id/delete')
  @HttpCode(200)
  deleteArchive(@Param('id') id: string, @PanelInput() input: Input): Promise<LetterState> {
    return this.change('delete', input, id)
  }

  @Post('sources')
  @HttpCode(200)
  sources(@PanelInput() input: Input): Promise<LetterState> {
    return this.change('sources', input)
  }

  @Post('sources/discover')
  @HttpCode(200)
  discover(@PanelInput() input: Input): Promise<LetterState> {
    return this.change('discover', input)
  }

  @Post(['prepare', 'verify'])
  @HttpCode(200)
  verify(@PanelInput() input: Input): Promise<LetterState> {
    return this.change('prepare', input)
  }

  @Post('rank')
  @HttpCode(200)
  rank(@PanelInput() input: Input): Promise<LetterState> {
    return this.change('rank', input)
  }

  @Post('export')
  @HttpCode(200)
  export(@PanelInput() input: Input): Promise<LetterState> {
    return this.change('export', input)
  }

  @Post('font')
  @HttpCode(200)
  async font(@Req() request: IncomingMessage): Promise<LetterState> {
    assertActive(this.lifetime)
    const text = await readPanelBody(request, 'text/plain', maxLetterFontImportBytes, '字体来源文件过大')
    return this.change('font', { text })
  }

  @Post('tasks/:id/handoff')
  @HttpCode(200)
  handoff(@Param('id') id: string, @PanelInput() input: Input): Promise<LetterState> {
    return this.change('handoff', input, id)
  }

  @Post('tasks/:id/quick')
  @HttpCode(200)
  quick(@Param('id') id: string, @PanelInput() input: Input): Promise<LetterState> {
    return this.change('quick', input, id)
  }

  @Post('tasks/:id/cancel')
  @HttpCode(200)
  cancel(@Param('id') id: string, @PanelInput() input: Input): Promise<LetterState> {
    return this.change('cancel', input, id)
  }

  @Post('tasks/:id/open')
  @HttpCode(200)
  openLetter(@Param('id') id: string, @PanelInput() _input: Input): Promise<LetterState> {
    return this.open(id, 'letter')
  }

  @Post('tasks/:id/folder')
  @HttpCode(200)
  openFolder(@Param('id') id: string, @PanelInput() _input: Input): Promise<LetterState> {
    return this.open(id, 'folder')
  }
}

@Module({ controllers: [LetterPageController, LetterTaskController] })
class LetterModule {
  static forHost(options: ServiceOptions, openFile: OpenFile, lifetime: Lifetime): DynamicModule {
    return {
      module: LetterModule,
      providers: [
        { provide: LetterService, useFactory: () => new LetterService(options) },
        { provide: OPEN_FILE, useValue: openFile },
        { provide: LIFETIME, useValue: lifetime },
      ],
    }
  }
}

function dispatch(express: RequestListener, request: IncomingMessage, response: ServerResponse): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      response.off('finish', done)
      response.off('close', done)
    }
    const done = () => { cleanup(); resolve() }
    if (response.destroyed || response.writableEnded) { resolve(); return }
    response.once('finish', done)
    response.once('close', done)
    try { express(request, response) }
    catch (error) { cleanup(); reject(error) }
  })
}

export async function createLetterApplication({ runtime = process, ...options }: HostOptions,
  openFile: OpenFile, analyticsOrigin?: string) {
  const startSupported = runtime.platform === 'win32' && runtime.arch === 'x64'
  const url = analyticsOrigin && URL.parse(analyticsOrigin)
  const origin = url && url.protocol === 'https:' && url.pathname === '/' && !url.search && !url.hash &&
    !url.username && !url.password ? url.origin : undefined
  const lifetime: Lifetime = { stopping: false, analyticsOrigin: origin }
  const adapter = new ExpressAdapter()
  const express = adapter.getInstance<RequestListener>()
  adapter.disable('x-powered-by')
  adapter.enable('case sensitive routing')
  adapter.use((_request: IncomingMessage, response: ServerResponse, next: () => void) => {
    markLocalResponse(response)
    next()
  })
  // Only DSH listens. Nest owns the controllers and providers behind its authenticated route.
  const app = await NestFactory.create(LetterModule.forHost({ ...options, startSupported }, openFile, lifetime), adapter, {
    logger: false,
    abortOnError: false,
    bodyParser: false,
  })
  app.useGlobalFilters(new LetterExceptionFilter())
  try {
    await app.init()
    await app.get(LetterService).loadHistory()
  }
  catch (error) { await app.close().catch(() => {}); throw error }
  let shutdown: Promise<void> | undefined
  return {
    async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
      assertActive(lifetime)
      await dispatch(express, request, response)
    },
    close(): Promise<void> {
      lifetime.stopping = true
      shutdown ??= app.get(LetterService).change('stop').then(() => {}).finally(() => app.close())
      return shutdown
    },
  }
}
