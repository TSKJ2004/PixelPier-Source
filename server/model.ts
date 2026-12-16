// Budget for 2 stages with up to 3 attempts each, plus storage and scheduling.
export const modelTimeoutMs = 90000
export const modelLeaseMs = 6 * modelTimeoutMs + 60000

// Never include upstream response bodies in task logs.
export function modelConfig() {
  const key = process.env.MODEL_API_KEY?.trim()
  const model = process.env.MODEL_NAME?.trim()
  if (!key || !model) throw Error('缺少 MODEL_NAME 或 MODEL_API_KEY，请检查 Worker 配置')
  let url: URL
  try {
    url = new URL(process.env.MODEL_ENDPOINT?.trim() || '')
  } catch {
    throw Error('MODEL_ENDPOINT 需为完整的模型接口地址')
  }
  if (url.username || url.password || url.hash || url.search)
    throw Error('模型接口地址不能包含凭据、查询参数或片段')
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
    throw Error('模型请求需要 HTTPS，只有本机测试允许使用 HTTP')
  const responses = /\/responses\/?$/.test(url.pathname)
  if (/\/v1\/?$/.test(url.pathname))
    throw Error('请将模型地址补全至 /responses 或 /chat/completions')
  return { key, model, url, responses }
}

type Part = { type: string; text?: string }
type Item = { type: string; content?: Part[] }
type Payload = {
  status?: string
  output?: Item[]
  choices?: { message?: { content?: string } }[]
  usage?: { total_tokens?: number }
}

export function askModel(instruction: string, data: object) {
  return sendRequest(modelConfig(), instruction, data)
}

async function sendRequest(
  config: ReturnType<typeof modelConfig>,
  instruction: string,
  data: object,
) {
  const { key, model, url, responses } = config
  const user = { role: 'user', content: JSON.stringify(data) }
  const body = responses
    ? { model, store: false, input: [{ role: 'developer', content: instruction }, user] }
    : { model, messages: [{ role: 'system', content: instruction }, user] }
  const start = Date.now()
  let payload: Payload
  try {
    const response = await fetch(url, {
      method: 'POST',
      signal: AbortSignal.timeout(modelTimeoutMs),
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify(body),
    })
    if (!response.ok) {
      await response.body?.cancel()
      const hint = (
        {
          401: '请核对密钥及有效期',
          403: '请核对模型访问权限',
          404: '请核对完整接口路径和模型名',
          429: '请检查额度或稍后重试',
        } as Record<number, string>
      )[response.status]
      throw Error('模型服务返回 HTTP ' + response.status + (hint ? '，' + hint : ''))
    }
    payload = await response.json()
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('模型服务返回 HTTP ')) throw e
    if (e instanceof SyntaxError) throw Error('模型未返回 JSON，请核对协议和接口路径')
    if (e instanceof Error && e.name === 'TimeoutError') throw Error('模型请求超时')
    throw Error('模型服务连接失败，请检查网络和接口地址')
  }
  if (responses && payload?.status && payload.status !== 'completed') throw Error('模型响应未完成')
  let raw = payload?.choices?.[0]?.message?.content
  if (responses) {
    if (!Array.isArray(payload?.output)) throw Error('缺少 Responses 输出，请检查模型接口')
    const parts = payload.output.flatMap((item) =>
      item?.type === 'message' && Array.isArray(item.content) ? item.content : [],
    )
    if (parts.some((part) => part?.type === 'refusal')) throw Error('模型拒绝生成，请调整创意')
    raw = parts
      .filter((part) => part?.type === 'output_text')
      .map((part) => part.text)
      .join('')
  }
  if (typeof raw !== 'string' || !raw.trim()) throw Error('模型未返回文本，请核对模型协议')
  const total = payload.usage?.total_tokens
  const stats =
    (responses ? 'Responses' : 'Chat Completions') +
    ' · ' +
    (Date.now() - start) +
    ' ms' +
    (Number.isSafeInteger(total) ? ' · ' + total + ' tokens' : '')
  let result: unknown
  try {
    result = JSON.parse(raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1'))
  } catch {
    result = null // The planner can repair invalid JSON within its existing attempt budget.
  }
  return { result, stats }
}
