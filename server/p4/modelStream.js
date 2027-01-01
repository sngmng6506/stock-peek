// Run an OpenRouter chat completion as a stream and return it in the ordinary
// non-streaming shape. A long answer then cannot look like a dead connection,
// progress is visible, and aborting stops the work instead of paying for it.
const late = (message, detail) =>
  Object.assign(new Error(message), { name: 'TimeoutError', detail })

export async function streamCompletion(
  fetchImpl,
  url,
  options,
  { idleMs = 90_000, totalMs = 480_000, onProgress = () => {} } = {}
) {
  const request = JSON.parse(options.body)
  request.stream = true
  // Thinking is received only to show progress; it is never stored or returned.
  if (request.reasoning) delete request.reasoning.exclude
  const controller = new AbortController()
  const started = Date.now()
  const state = { phase: 'waiting', thinking: 0, chars: 0 }
  const guard = async (promise) => {
    const left = Math.min(idleMs, started + totalMs - Date.now())
    let timer
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(late('ERR_MODEL_TIMEOUT', { ...state })),
            Math.max(0, left)
          )
        })
      ])
    } catch (error) {
      controller.abort()
      promise.catch(() => {})
      throw error
    } finally {
      clearTimeout(timer)
    }
  }
  const res = await guard(
    fetchImpl(url, {
      ...options,
      body: JSON.stringify(request),
      signal: controller.signal,
      redirect: 'error'
    })
  )
  // Errors before the first token arrive as ordinary JSON.
  if (!res.ok || !/text\/event-stream/i.test(res.headers.get('content-type') || '')) return res

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = '',
    content = '',
    finish = null,
    refusal = null,
    usage = null,
    problem = null,
    ended = false
  const annotations = []
  const take = (line) => {
    // Lines starting with ":" are keep-alive comments.
    if (!line.startsWith('data:')) return
    const data = line.slice(5).trim()
    if (data === '[DONE]') {
      ended = true
      return
    }
    const chunk = JSON.parse(data)
    if (chunk.error) problem = chunk.error
    if (chunk.usage) usage = chunk.usage
    const choice = chunk.choices?.[0]
    if (!choice) return
    if (choice.error) problem = choice.error
    if (choice.finish_reason) finish = choice.finish_reason
    // Some chunks carry a complete message instead of a delta.
    const part = choice.delta || choice.message || {}
    if (typeof part.reasoning === 'string' && part.reasoning) {
      state.thinking += part.reasoning.length
      if (!state.chars) state.phase = 'thinking'
    }
    if (typeof part.content === 'string' && part.content) {
      content += part.content
      state.chars = content.length
      state.phase = 'writing'
    }
    if (part.refusal) refusal = part.refusal
    if (Array.isArray(part.annotations)) annotations.push(...part.annotations)
  }
  while (!ended) {
    const { value, done } = await guard(reader.read())
    buffer += decoder.decode(value, { stream: !done })
    const lines = buffer.split(/\r?\n/)
    buffer = done ? '' : lines.pop()
    for (const line of lines) take(line)
    onProgress({ ...state, seconds: Math.round((Date.now() - started) / 1000) })
    if (done) break
  }
  reader.cancel().catch(() => {})
  return Response.json({
    ...(problem ? { error: problem } : {}),
    ...(usage ? { usage } : {}),
    choices: [
      {
        // A stream that stops without a reason is incomplete, never a success.
        finish_reason: problem ? 'error' : finish || 'disconnected',
        message: { content, ...(refusal ? { refusal } : {}), annotations }
      }
    ]
  })
}
