export class ModelProtocolError extends Error {}

type TextPart = { type: string; text?: string }
export type Payload = {
  status?: string
  output?: { type: string; content?: TextPart[] }[]
  choices?: { message?: { content?: string } }[]
  usage?: {
    total_tokens?: number
    input_tokens?: number
    output_tokens?: number
    prompt_tokens?: number
    completion_tokens?: number
  }
}
type ServerEvent = { type?: string; delta?: unknown; text?: unknown; response?: Payload }

export async function readResponsesStream(response: Response, firstText?: () => void) {
  if (!response.body) throw new ModelProtocolError('模型返回空数据流')
  let buffer = '',
    delta = '',
    done = '',
    size = 0,
    count = 0,
    announced = false
  const decoder = new TextDecoder('utf-8', { fatal: true })
  function handle(block: string) {
    const fields = block.split(/\r?\n/)
    const value = fields
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n')
    if (!value || value.trim() === '[DONE]') return
    const item: ServerEvent = JSON.parse(value)
    const type =
      item?.type ||
      fields
        .find((line) => line.startsWith('event:'))
        ?.slice(6)
        .trim()
    count++
    switch (type) {
      case 'response.failed':
      case 'error':
        throw new ModelProtocolError('模型服务报告生成失败')
      case 'response.incomplete':
        throw new ModelProtocolError('模型响应未完成')
      case 'response.refusal.delta':
      case 'response.refusal.done':
        throw new ModelProtocolError('模型拒绝生成，请调整创意')
      case 'response.output_text.delta':
        if (typeof item.delta === 'string') {
          delta += item.delta
          if (!announced && delta) {
            announced = true
            firstText?.()
          }
        }
        break
      case 'response.output_text.done':
        if (typeof item.text === 'string') done += item.text
        break
      case 'response.completed': {
        const payload = item.response
        if (!payload || (payload.status && payload.status !== 'completed'))
          throw new ModelProtocolError('模型响应未完成')
        // The final response is authoritative. Some compatible services only return the usage in it.
        if (!payload.output?.length && (done || delta))
          payload.output = [
            { type: 'message', content: [{ type: 'output_text', text: done || delta }] },
          ]
        return { payload, count }
      }
    }
  }
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > 2 * 1024 * 1024) throw new ModelProtocolError('模型响应超过限制')
    buffer += decoder.decode(chunk, { stream: true })
    const blocks = buffer.split(/\r?\n\r?\n/)
    buffer = blocks.pop()!
    for (const block of blocks) {
      const result = handle(block)
      if (result) return result
    }
  }
  const last = handle(buffer + decoder.decode())
  if (last) return last
  throw new ModelProtocolError('模型连接提前结束，未收到完成事件')
}
