import { existsSync } from 'node:fs'
import { mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const name = 'year-end-letter-scripted-model'
const modelOutputLimit = 256_000
const browserSmoke = !!process.env.YEAR_END_LETTER_PLAYWRIGHT
export const inject = browserSmoke ? ['llm', 'sessions', 'workspaceRegistry'] : ['llm', 'sessions']

const bundled = join(dirname(process.execPath), 'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js')
const { LlmAdapter } = await import(pathToFileURL(process.env.DSH_TEST_LLM_ENTRY || bundled).href)

function fixtureRoot() {
  const data = process.env.YEAR_END_LETTER_SMOKE_DATA
  const root = data ? dirname(data) : undefined
  if (!root || !/^dsh-year-end-package-[a-f0-9]{32}$/u.test(basename(root))
    || process.env.DSH_HOME !== join(root, 'dsh-home') || data !== join(root, 'letter-data')) {
    throw new Error('请用 run-dsh-smoke.ps1 启动空的临时 DSH 配置')
  }
  return root
}

class LetterFixture extends LlmAdapter {
  constructor(sessions) {
    super()
    this.sessions = sessions
    this.failNextDraft = browserSmoke
  }

  async listModels(provider) {
    return [{ provider, id: 'scripted', name: '岁末来信验收模型', inputModalities: ['text'] }]
  }

  async resolveModel(provider, model) {
    // The host uses resolveModel for both resolveModelInfo and adapter.prepareCall.
    // Keep the context window visible when the output limit is missing.
    const missing = existsSync(join(fixtureRoot(), 'letter-data', '.fixture-omit-output-cap'))
    return {
      provider, id: model, name: model, inputModalities: ['text'],
      context: { contextWindow: 1_048_576 },
      ...(missing ? {} : { defaultMaxTokens: modelOutputLimit }),
      reasoning: {
        efforts: [{ id: 'off', name: '关闭' }, { id: 'high', name: '高' }],
        defaultEffort: 'high',
      },
    }
  }

  async *stream(options) {
    const text = options.messages.flatMap(message => message.content)
      .filter(block => block.type === 'text').map(block => block.text).join('\n')
    const stage = /^阶段：(摘记|合并|写信)\r?\n/u.exec(text)?.[1]
    let result
    if (stage) {
      if (options.tools?.length || options.sessionId) throw new Error('快速模式应只调用模型文本接口')
      if (options.maxTokens !== undefined && options.maxTokens !== modelOutputLimit) {
        throw new Error('快速模式应沿用 DSH 模型的输出上限')
      }
      if (Array.from((options.system || '') + text).length > modelOutputLimit * 0.3) {
        throw new Error('完整输入超出模型输出上限的 30%')
      }
      const payload = JSON.parse(text.slice(text.indexOf('\n') + 1))
      switch (payload.步骤) {
        case 1:
        case 2:
          result = '合成聊天中的老朋友喜欢和大家讨论读过的书。'
          break
        case 3:
          result = JSON.stringify({ topics: [] })
          break
        case 4:
          result = '合成专题的阅读笔记。'
          break
        case 5:
          result = JSON.stringify({ selections: payload.候选.slice(0, payload.最多保留).map(({ candidateId }) => ({
            candidateIds: [candidateId], reason: '留下这份完整笔记。',
          })) })
          break
        case 6:
          result = '合成材料里可以从谈到好书的那一刻写起。'
          break
        case 7:
          // Only the browser retry scenario gets an incomplete first draft.
          result = this.failNextDraft ? '# 合成材料来信' : '你好，\n\n今年我们谈了许多好书。'
          this.failNextDraft = false
          break
        case 8:
        case 9:
          result = '保留一起读书的细节。'
          break
        case 10:
          result = '## 合成材料来信\n\n这是 **快速模式** 的 Markdown 验收成品。'
          break
        default:
          throw new Error('验收模型没有收到有效的写信步骤')
      }
    } else if (text.includes('收信人："合成账号"') && text.includes('聊天记录/导出索引.txt')) {
      if (options.purpose === undefined) await this.writeLetter(options.sessionId, text)
      result = '岁末来信已生成。'
    } else if (text.includes('岁末来信侧栏验收用合成对话')) {
      result = '合成对话已就绪。'
    } else {
      throw new Error('验收模型只接收固定的合成对话或写信提示词')
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: result }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: result } }
    yield { type: 'usage', usage: { inputTokens: 16, outputTokens: 12 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }

  async writeLetter(sessionId, text) {
    const root = fixtureRoot()
    const directory = this.sessions.get(sessionId)?.header.cwd
    const tasks = await realpath(join(root, 'letter-data', 'tasks'))
    const cwd = directory && await realpath(directory)
    if (!cwd || dirname(cwd) !== tasks || !/^[0-9a-f-]{36}$/u.test(basename(cwd))) {
      throw new Error('DSH 写信对话没有使用本次测试的任务目录')
    }
    const prompt = await readFile(join(cwd, '写信提示词.md'), 'utf8')
    const index = await readFile(join(cwd, '聊天记录', '导出索引.txt'), 'utf8')
    const font = await readFile(join(cwd, '来信字体.css'), 'utf8')
    if (!text.includes(prompt.trim()) || !index.includes('岁末来信') || !font.includes('TsangerJinKai02')) {
      throw new Error('DSH 写信对话缺少本次测试的提示词、聊天索引或字体')
    }
    const temporary = join(cwd, '.验收来信.html')
    await writeFile(temporary, `<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8"><title>岁末来信</title>
<style>${font}\nbody{font-family:'TsangerJinKai02',KaiTi,serif}</style>
<h1>岁末来信</h1><p>这是一封由 DSH 脚本模型根据合成群聊完成的验收来信。</p></html>`)
    await rename(temporary, join(cwd, '来信.html'))
  }
}

export async function apply(ctx) {
  const root = fixtureRoot()
  ctx.llm.registerAdapter(['year-end-letter-fixture'], new LetterFixture(ctx.sessions))
  if (!browserSmoke) return

  // Pre-register a synthetic workspace in the isolated web profile. A first-use
  // session must never open the host's default workspace or its directory picker.
  if (ctx.workspaceRegistry.list().length) {
    throw new Error('请用 run-dsh-smoke.ps1 启动空的临时 DSH 配置')
  }
  const workspace = join(root, 'conversation-fixture')
  await mkdir(workspace)
  await writeFile(join(workspace, 'preview-fixture.txt'), '原有 DSH 文件预览仍然可读')
  await ctx.workspaceRegistry.create(workspace)
}
