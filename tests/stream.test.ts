import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readResponsesStream } from '../server/responses.ts'

function stream(lines: string[]) {
  const body = new TextEncoder().encode(lines.join('\r\n\r\n'))
  return new Response(
    new ReadableStream({
      start(q) {
        for (const n of body) q.enqueue(new Uint8Array([n]))
        q.close()
      },
    }),
    { headers: { 'content-type': 'text/event-stream; charset=utf-8' } },
  )
}
const delta = 'data: {"type":"response.output_text.delta","delta":"月"}'
const complete =
  'data: {"type":"response.completed","response":{"status":"completed","usage":{"total_tokens":27}}}'
test('SSE byte splits, UTF-8, comments, final usage and no duplicated done output', async () => {
  let first = 0
  const { payload, count } = await readResponsesStream(
    stream([
      ': keep alive',
      delta,
      'data: {"type":"response.output_text.delta","delta":"下"}',
      'data: {"type":"response.output_text.done","text":"月下"}',
      complete,
      'data: [DONE]',
    ]),
    () => first++,
  )
  assert.equal(first, 1)
  assert.equal(count, 4)
  assert.equal(payload.usage?.total_tokens, 27)
  assert.equal(payload.output?.[0].content?.[0].text, '月下')
})
test('delta only survives when completion is confirmed', async () => {
  const { payload } = await readResponsesStream(stream([delta, complete]))
  assert.equal(payload.output?.[0].content?.[0].text, '月')
  await assert.rejects(readResponsesStream(stream([delta, 'data: [DONE]'])), /提前结束/)
})
test('error, refusal and incomplete events stop partial output without propagating service text', async () => {
  for (const type of [
    'response.incomplete',
    'response.failed',
    'error',
    'response.refusal.delta',
  ]) {
    await assert.rejects(
      readResponsesStream(
        stream([delta, 'data: ' + JSON.stringify({ type, message: 'private-error' }), complete]),
      ),
      (e) =>
        e instanceof Error &&
        /失败|未完成|拒绝/.test(e.message) &&
        !e.message.includes('private-error'),
    )
  }
})
