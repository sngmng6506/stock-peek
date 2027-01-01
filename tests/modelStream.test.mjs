import test from 'node:test'
import assert from 'node:assert/strict'
import { streamCompletion } from '../server/p4/modelStream.js'
import { checkAi, generateReport } from '../scripts/report-run.mjs'
import { demoConfig, demoFetch, demoNow, demoOptions } from '../scripts/report-demo.mjs'

const url = 'https://openrouter.ai/api/v1/chat/completions'
const options = {
  method: 'POST',
  body: JSON.stringify({ stream: false, reasoning: { effort: 'low', exclude: true } })
}
const sse = (text, size = 7, end = true) => {
  const bytes = new TextEncoder().encode(text)
  let at = 0
  return new Response(
    new ReadableStream({
      pull(controller) {
        if (at < bytes.length) controller.enqueue(bytes.slice(at, (at += size)))
        else if (end) controller.close()
        else return new Promise(() => {})
      }
    }),
    { headers: { 'content-type': 'text/event-stream' } }
  )
}
const data = (value) => 'data: ' + JSON.stringify(value) + '\n\n'
const delta = (d, extra = {}) => data({ choices: [{ delta: d, ...extra }] })

test('streamed chunks split anywhere are assembled into one ordinary response', async () => {
  let sent
  const phases = new Set()
  const res = await streamCompletion(
    async (_url, init) => {
      sent = JSON.parse(init.body)
      return sse(
        ': OPENROUTER PROCESSING\n\n' +
          delta({ reasoning: 'think' }) +
          delta({ content: '{"제목":' }) +
          delta({ content: '"가나다"}', annotations: [{ type: 'url_citation' }] }) +
          data({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { cost: 0.02 } }) +
          'data: [DONE]\n\n',
        5
      )
    },
    url,
    options,
    { onProgress: (p) => phases.add(p.phase) }
  )
  assert.equal(sent.stream, true)
  assert.deepEqual(sent.reasoning, { effort: 'low' })
  const body = await res.json()
  assert.deepEqual(JSON.parse(body.choices[0].message.content), { 제목: '가나다' })
  assert.equal(body.choices[0].finish_reason, 'stop')
  assert.equal(body.choices[0].message.annotations.length, 1)
  assert.equal(body.usage.cost, 0.02)
  assert.ok(!JSON.stringify(body).includes('think'))
  assert.ok(phases.has('thinking') && phases.has('writing'))
})

test('cut, failed and stalled streams are never mistaken for a finished answer', async () => {
  const run = (response, limits) => streamCompletion(async () => response, url, options, limits)
  const cut = await (await run(sse(delta({ content: '{}' })))).json()
  assert.equal(cut.choices[0].finish_reason, 'disconnected')
  const failed = await (
    await run(
      sse(
        data({ error: { message: 'overloaded' }, choices: [{ delta: {}, finish_reason: 'error' }] })
      )
    )
  ).json()
  assert.equal(failed.error.message, 'overloaded')
  await assert.rejects(
    run(sse(delta({ content: 'abc' }), 500, false), { idleMs: 30 }),
    (e) => e.name === 'TimeoutError' && e.detail.chars === 3
  )
  const plain = Response.json({ error: { message: 'no' } }, { status: 402 })
  assert.equal(await run(plain), plain)
})

test('a whole report is generated from streamed answers', async () => {
  const { result, costUsd } = await generateReport({
    options: demoOptions,
    config: demoConfig,
    now: demoNow,
    fetchImpl: async (target, init) => {
      const res = await demoFetch(target, init)
      if (!target.includes('openrouter')) return res
      const body = await res.json()
      const { content, annotations } = body.choices[0].message
      return sse(
        delta({ content: content.slice(0, 50) }) +
          delta({ content: content.slice(50), annotations }) +
          data({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: body.usage }) +
          'data: [DONE]\n\n',
        64
      )
    }
  })
  assert.equal(result.status, 'generated_unbilled')
  assert.equal(result.webContext.news.length, 2)
  assert.equal(costUsd.toFixed(2), '0.06')
})

test('AI check tells a blocked network from a format problem', async () => {
  const reply = () =>
    Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'OK' } }] })
  const check = (handler) =>
    checkAi({
      config: demoConfig,
      timeoutMs: 40,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body)
        const kind = body.response_format
          ? 'format'
          : body.stream
            ? 'stream'
            : body.model === demoConfig.model
              ? 'small'
              : 'large'
        const result = await handler(kind, init)
        if (result) return result
        return kind === 'large'
          ? Response.json({ error: { message: 'no such model' } }, { status: 400 })
          : kind === 'stream'
            ? sse(delta({ content: 'OK' }) + 'data: [DONE]\n\n', 500)
            : reply()
      }
    })
  // AbortSignal.timeout alone does not keep Node running; a real socket would.
  const hang = (init) =>
    new Promise((_, reject) => {
      const alive = setTimeout(() => {}, 1000)
      init.signal.addEventListener('abort', () => {
        clearTimeout(alive)
        reject(init.signal.reason)
      })
    })
  const all = await check(() => null)
  assert.ok(all.rows.every((r) => r.ok))
  assert.match(all.verdict, /모두 정상/)
  assert.match((await check((k, init) => k === 'small' && hang(init))).verdict, /막고 있을/)
  const page = new Response('<html>', { headers: { 'content-type': 'text/html' } })
  assert.match((await check((k) => k === 'large' && page.clone())).verdict, /긴 요청이 막힙니다/)
  assert.match((await check((k, init) => k === 'format' && hang(init))).verdict, /형식 지정/)
})
