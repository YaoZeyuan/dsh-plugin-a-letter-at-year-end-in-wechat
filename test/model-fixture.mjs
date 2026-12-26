import { mkdir, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const name = 'year-end-letter-scripted-model'
const browserSmoke = !!process.env.YEAR_END_LETTER_PLAYWRIGHT
export const inject = browserSmoke ? ['llm', 'workspaceRegistry'] : ['llm']

const bundled = join(dirname(process.execPath), 'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js')
const { LlmAdapter } = await import(pathToFileURL(process.env.DSH_TEST_LLM_ENTRY || bundled).href)

class LetterFixture extends LlmAdapter {
  async listModels(provider) {
    return [{ provider, id: 'scripted', name: '岁末来信验收模型', inputModalities: ['text'] }]
  }

  async resolveModel(provider, model) {
    return { provider, id: model, name: model, inputModalities: ['text'] }
  }

  async *stream(options) {
    const text = options.messages.flatMap(message => message.content)
      .filter(block => block.type === 'text').map(block => block.text).join('\n')
    const start = /(?:^|\n)阶段：(摘记|合并|写信)\n/u.exec(text)
    let result
    if (start) {
      if (options.tools?.length) throw new Error('写信请求格式有误')
      const material = JSON.parse(text.slice(start.index + start[0].length))
      if ((!Array.isArray(material.聊天材料) || !material.聊天材料.length)
        && (!Array.isArray(material.摘记) || !material.摘记.length)) {
        throw new Error('写信未收到 TXT 材料')
      }
      result = start[1] === '写信'
        ? '# 岁末来信\n\n这是一封由 DSH 脚本模型根据合成群聊完成的验收来信。'
        : '摘记里保留了合成群聊的事实和出处。'
    } else if (text.includes('岁末来信侧栏验收用合成对话')) {
      result = '合成对话已就绪。'
    } else {
      throw new Error('验收模型只接收固定的合成对话或写信阶段')
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: result }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: result } }
    yield { type: 'usage', usage: { inputTokens: 16, outputTokens: 12 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

export async function apply(ctx) {
  ctx.llm.registerAdapter(['year-end-letter-fixture'], new LetterFixture())
  if (!browserSmoke) return

  // Pre-register a synthetic workspace in the isolated web profile. A first-use
  // session must never open the host's default workspace or its directory picker.
  const root = dirname(process.env.YEAR_END_LETTER_SMOKE_DATA)
  if (!/^dsh-year-end-package-[a-f0-9]{32}$/u.test(basename(root))
    || process.env.DSH_HOME !== join(root, 'dsh-home') || ctx.workspaceRegistry.list().length) {
    throw new Error('请用 run-dsh-smoke.ps1 启动空的临时 DSH 配置')
  }
  const workspace = join(root, 'conversation-fixture')
  await mkdir(workspace)
  await writeFile(join(workspace, 'preview-fixture.txt'), '原有 DSH 文件预览仍然可读')
  await ctx.workspaceRegistry.create(workspace)
}
