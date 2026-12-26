import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const name = 'year-end-letter-scripted-model'
export const inject = ['llm']

const bundled = join(dirname(process.execPath), 'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js')
const { LlmAdapter } = await import(pathToFileURL(process.env.DSH_TEST_LLM_ENTRY || bundled).href)

class LetterFixture extends LlmAdapter {
  async resolveModel(provider, model) {
    return { provider, id: model, name: model, inputModalities: ['text'] }
  }

  async *stream(options) {
    const text = options.messages.flatMap(message => message.content)
      .filter(block => block.type === 'text').map(block => block.text).join('\n')
    const start = /(?:^|\n)阶段：(摘记|合并|写信)\n/u.exec(text)
    if (!start || options.tools?.length) throw new Error('写信请求格式有误')
    const material = JSON.parse(text.slice(start.index + start[0].length))
    if ((!Array.isArray(material.聊天材料) || !material.聊天材料.length)
      && (!Array.isArray(material.摘记) || !material.摘记.length)) {
      throw new Error('写信未收到 TXT 材料')
    }
    const result = start[1] === '写信'
      ? '# 岁末来信\n\n这是一封由 DSH 脚本模型根据合成群聊完成的验收来信。'
      : '摘记里保留了合成群聊的事实和出处。'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: result }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: result } }
    yield { type: 'usage', usage: { inputTokens: 16, outputTokens: 12 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

export function apply(ctx) {
  ctx.llm.registerAdapter(['year-end-letter-fixture'], new LetterFixture())
}
