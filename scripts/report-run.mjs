// One-command local report. Put two keys in .env, then:
//   npm run report -- --check
//   npm run report -- 005930
//   npm run report -- NVDA --lang en
// Runs the same service as the Worker, with an in-memory ledger. No deployment.
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createReportEvidenceCollector } from '../server/p4/reportEvidence.js'
import { createReportService } from '../server/p4/reportService.js'
import {
  createTrialNarrator,
  FAST_REPORT_MODEL,
  modelReasoning,
  schemaFor
} from '../server/p4/trialNarrator.js'
import { streamCompletion } from '../server/p4/modelStream.js'
import {
  createOfficialCompanyLookup,
  createWebContextProvider,
  WEB_CALLS
} from '../server/p4/webContext.js'
import { buildTrialBody, normalizeTrialResult } from '../src/shared/trialClient.js'
import { trialReportHtml } from '../src/shared/trialLocal.js'
import { renderTrialPdf } from '../src/shared/trialPdf.js'
import { demoConfig, demoFetch, demoNow, demoOptions } from './report-demo.mjs'

const HELP = `사용법:
  npm run report -- --demo                  키 없이 가상 데이터로 견본 생성
  npm run report -- --check                 키와 연결만 확인 (AI 호출 없음)
  npm run report -- --check-ai              AI 호출이 어디서 막히는지 점검 (몇십 원)
  npm run report -- 005930       한국 종목
  npm run report -- --fast 005930   본문·검색 모두 Gemini Flash-Lite
  npm run report -- NVDA         미국 종목
옵션: --lang ko|en|ja|ar   --no-web (뉴스·비슷한 회사 제외)`
const LANGS = ['ko', 'en', 'ja', 'ar']
const run = promisify(execFile)
const out = (s) => process.stdout.write(s + '\n')

export function parseArgs(argv) {
  const opts = { check: false, web: true, locale: 'ko' },
    rest = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--demo') return demoOptions
    if (a === '--check') opts.check = true
    else if (a === '--check-ai') opts.checkAi = opts.check = true
    else if (a === '--fast') opts.fast = true
    else if (a === '--no-web') opts.web = false
    else if (a === '--lang') opts.locale = argv[++i]
    else if (a.startsWith('--')) throw new Error('ERR_USAGE')
    else rest.push(a)
  }
  if (!LANGS.includes(opts.locale) || rest.length > 1 || (!opts.check && !rest.length))
    throw new Error('ERR_USAGE')
  if (opts.check) return opts
  const symbol = rest[0].toUpperCase().replace(/^(?:KR|US):/, '')
  const market = /^KR:/i.test(rest[0])
    ? 'KR'
    : /^US:/i.test(rest[0])
      ? 'US'
      : /^\d[0-9A-Z]{5}$/.test(symbol)
        ? 'KR'
        : 'US'
  return { ...opts, stock: { market, symbol, key: market + ':' + symbol } }
}

// Only these official hosts and OpenRouter can be reached. Redirects are refused.
const OFFICIAL = ['data.sec.gov', 'www.sec.gov', 'opendart.fss.or.kr', 'dart.fss.or.kr']
const STEPS = {
  stock_peek_trial: '리포트',
  stock_peek_repair: '문장 교정',
  stock_peek_news: '뉴스',
  stock_peek_peers: '비슷한 회사'
}
function name(options) {
  try {
    return STEPS[JSON.parse(options.body).response_format.json_schema.name] || 'AI'
  } catch {
    return 'AI'
  }
}
const PHASES = { waiting: '시작을 기다리는 중', thinking: '생각하는 중', writing: '쓰는 중' }
export function createFetchers(fetchImpl, onModelError = () => {}, onProgress = () => {}) {
  const official = async (url, options = {}) => {
    const u = new URL(url)
    if (u.protocol !== 'https:' || !OFFICIAL.includes(u.hostname)) throw new Error('ERR_FETCH_HOST')
    return fetchImpl(u.href, {
      ...options,
      redirect: 'error',
      signal: options.signal || AbortSignal.timeout(30000)
    })
  }
  const fetchJson = async (url, options) => {
    const res = await official(url, options)
    if (!res.ok) throw new Error('ERR_SOURCE_HTTP')
    return res.json()
  }
  const model = async (url, options) => {
    if (new URL(url).origin !== 'https://openrouter.ai') throw new Error('ERR_FETCH_HOST')
    const started = Date.now()
    const report = (message) =>
      onModelError(
        `[${name(options)}, ${Math.round((Date.now() - started) / 1000)}초] ` +
          message.replace(/sk-or-\S+/g, '[key]').slice(0, 300)
      )
    let res
    try {
      if (options?.method === 'POST') {
        let shown = 0
        res = await streamCompletion(fetchImpl, url, options, {
          onProgress: (p) => {
            if (p.seconds < shown + 15) return
            shown = p.seconds
            onProgress(
              `  ${name(options)}: ${p.seconds}초째 ${PHASES[p.phase]}` +
                (p.chars ? ` (${p.chars.toLocaleString('en-US')}자)` : '')
            )
          }
        })
      } else res = await fetchImpl(url, { ...options, redirect: 'error' })
    } catch (error) {
      report(
        error?.name === 'TimeoutError'
          ? 'OpenRouter 응답이 제한 시간을 넘었습니다' +
              (error.detail
                ? ` (${PHASES[error.detail.phase]}, 생각 ${error.detail.thinking}자, 답변 ${error.detail.chars}자).`
                : '.')
          : 'OpenRouter 연결이 끊겼습니다: ' + (error?.cause?.code || error?.message || error)
      )
      throw error
    }
    let body
    try {
      body = await res.clone().json()
    } catch (error) {
      report(
        error?.name === 'TimeoutError'
          ? 'OpenRouter 응답이 제한 시간을 넘었습니다.'
          : `OpenRouter가 아닌 응답입니다 (HTTP ${res.status}, ${res.headers.get('content-type')}). 회사 보안 장비가 막았을 수 있습니다.`
      )
      return res
    }
    if (body?.usage) {
      const u = body.usage
      onProgress(
        '  ' +
          name(options) +
          ' ' +
          (Date.now() - started) +
          'ms | tokens ' +
          (u.prompt_tokens ?? '?') +
          '/' +
          (u.completion_tokens ?? '?') +
          ' | USD ' +
          (u.cost ?? '?')
      )
    }
    const choice = body?.choices?.[0]
    const problem = body?.error || choice?.error
    if (!res.ok || problem)
      report(
        `OpenRouter 오류 HTTP ${res.status}: ` +
          [problem?.message, problem?.metadata?.raw]
            .filter((v) => typeof v === 'string')
            .join(' / ')
      )
    else if (choice && choice.finish_reason !== 'stop')
      report(`AI 답변이 끝까지 나오지 않았습니다 (${choice.finish_reason}).`)
    return res
  }
  return { official, fetchJson, model }
}

export function createMemoryLedger(maxCallMicroUsd, reservedCalls) {
  const state = { costMicroUsd: 0 }
  return {
    maxCallMicroUsd,
    reservedCalls,
    state,
    claim: async () => ({ kind: 'new', payloadHash: 'local' }),
    finish: async (_subject, _id, _hash, entry) => {
      Object.assign(state, { costMicroUsd: entry.costMicroUsd, outcome: entry.state })
    }
  }
}

export function configFrom(env, options = {}) {
  const missing = ['OPENROUTER_API_KEY', 'DART_API_KEY'].filter((k) => !env[k]?.trim())
  if (missing.length) throw Object.assign(new Error('ERR_KEYS'), { missing })
  const maxCallUsd = Number(env.REPORT_LOCAL_MAX_CALL_USD || 0.5)
  if (!(maxCallUsd > 0 && maxCallUsd <= 10)) throw new Error('ERR_CONFIG')
  let dartCorpMap = {}
  if (env.DART_CORP_MAP_JSON) {
    try {
      dartCorpMap = JSON.parse(env.DART_CORP_MAP_JSON)
    } catch {
      throw new Error('ERR_CONFIG')
    }
    if (!dartCorpMap || Array.isArray(dartCorpMap) || typeof dartCorpMap !== 'object')
      throw new Error('ERR_CONFIG')
  }
  return {
    dartCorpMap,
    openrouter: env.OPENROUTER_API_KEY.trim(),
    dart: env.DART_API_KEY.trim(),
    webModel: options.fast ? FAST_REPORT_MODEL : env.REPORT_WEB_MODEL?.trim(),
    model: options.fast
      ? FAST_REPORT_MODEL
      : env.REPORT_MODEL?.trim() || 'anthropic/claude-sonnet-5.5',
    agent: env.SEC_USER_AGENT?.trim() || 'StockPeek/1.0 (sngmng6506@gmail.com)',
    maxCallMicroUsd: Math.ceil(maxCallUsd * 1_000_000)
  }
}

export async function checkKeys({ config, fetchImpl }) {
  const { official, model } = createFetchers(fetchImpl)
  const attempt = async (name, task) => {
    try {
      return { name, ...(await task()) }
    } catch {
      return { name, ok: false, detail: '연결 실패 (네트워크·방화벽 확인)' }
    }
  }
  return Promise.all([
    attempt('OpenDART', async () => {
      const u = new URL('https://opendart.fss.or.kr/api/company.json')
      u.searchParams.set('crtfc_key', config.dart)
      u.searchParams.set('corp_code', '00126380')
      const data = await (await official(u.href)).json()
      return data.status === '000'
        ? { ok: true, detail: '정상' }
        : { ok: false, detail: `오류 ${data.status}: ${data.message || ''}` }
    }),
    attempt('OpenRouter', async () => {
      const res = await model('https://openrouter.ai/api/v1/key', {
        headers: { Authorization: 'Bearer ' + config.openrouter },
        signal: AbortSignal.timeout(20000)
      })
      if (res.status === 401)
        return { ok: false, detail: '인증 실패(401). OPENROUTER_API_KEY를 확인하세요.' }
      if (!res.ok) return { ok: false, detail: 'HTTP ' + res.status }
      const left = (await res.json())?.data?.limit_remaining
      return {
        ok: true,
        detail:
          typeof left === 'number' ? `정상, 남은 한도 $${left.toFixed(2)}` : '정상, 키 한도 없음'
      }
    }),
    attempt('SEC EDGAR', async () => {
      const res = await official('https://data.sec.gov/submissions/CIK0000320193.json', {
        headers: { 'User-Agent': config.agent }
      })
      await res.body?.cancel()
      return { ok: res.ok, detail: res.ok ? '정상' : 'HTTP ' + res.status }
    })
  ])
}

// Separate "the AI is slow" from "the network holds the request" with small
// calls. The large request names a model that does not exist, so it is free.
export async function checkAi({ config, fetchImpl, timeoutMs = 60_000 }) {
  const call = async (name, body, stream = false) => {
    const started = Date.now()
    const seconds = () => Number(((Date.now() - started) / 1000).toFixed(1))
    let first = null
    try {
      const res = await fetchImpl('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          Authorization: 'Bearer ' + config.openrouter,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ stream, ...body })
      })
      let text = ''
      const decoder = new TextDecoder()
      for await (const part of res.body) {
        first ??= seconds()
        text += decoder.decode(part, { stream: true })
      }
      const type = res.headers.get('content-type') || ''
      const genuine = /json|event-stream/i.test(type)
      const failure = genuine && !stream ? JSON.parse(text).error?.message : null
      return { name, status: res.status, genuine, failure, first, seconds: seconds() }
    } catch (error) {
      return {
        name,
        status: null,
        timeout: error?.name === 'TimeoutError',
        failure: error?.cause?.code || error?.name,
        first,
        seconds: seconds()
      }
    }
  }
  const ask = {
    model: config.model,
    max_tokens: 1500,
    reasoning: modelReasoning(config.model),
    usage: { include: true },
    messages: [{ role: 'user', content: 'Reply with one word: OK' }]
  }
  const small = await call('짧은 질문', ask)
  const large = await call('긴 요청 보내기', {
    model: 'stock-peek/connection-test',
    max_tokens: 1,
    messages: [{ role: 'user', content: '연결 확인용 문장입니다. '.repeat(3500) }]
  })
  const stream = await call('조금씩 받기', ask, true)
  const format = await call('리포트 형식 지정', {
    ...ask,
    max_tokens: 4000,
    provider: { require_parameters: true },
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'stock_peek_trial', strict: true, schema: schemaFor('ko') }
    },
    messages: [{ role: 'user', content: 'Fill every field with the shortest possible value.' }]
  })
  const good = (r) => r.genuine && r.status === 200 && !r.failure
  const reached = (r) => r.genuine && r.status >= 400 && r.status < 500
  const rows = [
    { ...small, ok: good(small) },
    { ...large, ok: reached(large) },
    { ...stream, ok: good(stream) },
    { ...format, ok: good(format) }
  ]
  const verdict = !rows[0].ok
    ? small.status >= 400 && small.genuine
      ? 'OpenRouter가 요청을 거절했습니다. 위 문구를 확인하세요.'
      : '짧은 AI 질문도 안 됩니다. 이 네트워크가 AI 호출을 막고 있을 가능성이 큽니다. 다른 네트워크의 개인 PC에서 실행하세요.'
    : !rows[1].ok
      ? '짧은 요청은 되는데 긴 요청이 막힙니다. 이 네트워크의 전송 검사 때문일 가능성이 큽니다. 다른 네트워크의 개인 PC에서 실행하세요.'
      : !rows[3].ok
        ? '연결은 정상이고, 리포트 형식 지정에서 문제가 생깁니다. 코드를 고쳐야 합니다.'
        : !rows[2].ok
          ? '한 번에 받기는 되는데 조금씩 받기가 막힙니다. 코드에서 받는 방식을 바꿔야 합니다.'
          : '네 가지 모두 정상입니다. 실제 리포트의 긴 내용에서 걸리는 문제입니다.'
  return { rows, verdict }
}

export async function generateReport({
  options,
  config,
  fetchImpl,
  onModelError,
  onProgress,
  now
}) {
  const { official, fetchJson, model } = createFetchers(fetchImpl, onModelError, onProgress)
  const ledger = createMemoryLedger(config.maxCallMicroUsd, 2 + (options.web ? WEB_CALLS : 0))
  const collector = createReportEvidenceCollector({
    cache: config.publicCache,
    fetchJson,
    fetchImpl: official,
    dartApiKey: config.dart,
    dartCorpMap: config.dartCorpMap,
    secUserAgent: config.agent
  })
  const narrator = createTrialNarrator({
    fetchImpl: model,
    apiKey: config.openrouter,
    model: config.model
  })
  const narrate = async (input) => {
    if (input.feedback) onModelError?.('AI 결과를 고쳐 다시 요청합니다: ' + input.feedback)
    try {
      return await narrator(input)
    } catch (error) {
      if (/^ERR_[A-Z_]+$/.test(error?.message || '')) onModelError?.('AI 단계: ' + error.message)
      throw error
    }
  }
  const webContext = options.web
    ? createWebContextProvider({
        fetchImpl: model,
        apiKey: config.openrouter,
        cache: config.publicCache,
        model: config.webModel || config.model,
        snapshot: collector.snapshot,
        lookup: createOfficialCompanyLookup({
          fetchJson: collector.registryJson || fetchJson,
          cache: config.publicCache,
          resolveDartCorpCode: collector.resolveDartCorpCode,
          dartApiKey: config.dart,
          secUserAgent: config.agent
        })
      })
    : null
  const timed = async (label, task) => {
    const start = Date.now()
    try {
      return await task()
    } finally {
      onProgress?.(label + ' ' + (Date.now() - start) + 'ms')
    }
  }
  const service = createReportService({
    collector: { collect: (...args) => timed('공시·재무', () => collector.collect(...args)) },
    narrate,
    ledger,
    webContext: webContext && {
      ...webContext,
      collect: (args) => timed('웹·경쟁사', () => webContext.collect(args))
    },
    ...(now ? { now } : {})
  })
  const body = buildTrialBody({
    stock: options.stock,
    locale: options.locale,
    requestId: randomUUID()
  })
  try {
    const result = normalizeTrialResult(await service('local', body), body)
    return { result, costUsd: ledger.state.costMicroUsd / 1_000_000 }
  } catch (error) {
    error.costUsd = ledger.state.costMicroUsd / 1_000_000
    throw error
  }
}

function findBrowser(env) {
  const bases = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean)
  return [
    env.REPORT_BROWSER,
    ...bases.flatMap((b) => [
      join(b, 'Microsoft/Edge/Application/msedge.exe'),
      join(b, 'Google/Chrome/Application/chrome.exe')
    ]),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium'
  ].find((p) => p && existsSync(p))
}

async function printOnePage(report, browser, playwright) {
  const dir = await mkdtemp(join(tmpdir(), 'stock-peek-'))
  try {
    return await renderTrialPdf(report, async (content, level) => {
      const html = join(dir, level + '.html')
      const pdf = join(dir, level + '.pdf')
      await writeFile(html, content)
      if (playwright) {
        const script = fileURLToPath(new URL('./p4-trial-pdf.py', import.meta.url))
        const python = process.platform === 'win32' ? 'python' : 'python3'
        try {
          await run(python, [script, html, pdf, ...(browser ? ['--chromium', browser] : [])], {
            timeout: 60000
          })
        } catch (error) {
          if (/^ERR_PDF_PAGE_COUNT_(?:[2-9]|[1-9]\d+)$/.test(error.stderr?.trim()))
            throw new Error('ERR_TRIAL_PAGE_LIMIT')
          throw error
        }
      } else {
        await run(
          browser,
          [
            '--headless=new',
            '--disable-gpu',
            '--no-first-run',
            '--user-data-dir=' + join(dir, 'profile'),
            '--no-pdf-header-footer',
            '--print-to-pdf=' + pdf,
            pathToFileURL(html).href
          ],
          { timeout: 60000 }
        )
      }
      return readFile(pdf)
    })
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {})
  }
}

const MESSAGES = {
  ERR_USAGE: HELP,
  ERR_CONFIG: 'REPORT_LOCAL_MAX_CALL_USD는 0보다 크고 10 이하인 숫자여야 합니다.',
  ERR_REPORT_SOURCE_UNAVAILABLE:
    '공시를 불러오지 못했습니다. 종목 코드를 확인하고 --check로 연결을 확인하세요.',
  ERR_REPORT_GENERATION: 'AI 결과가 검증을 통과하지 못했습니다. 다시 실행해 보세요.',
  ERR_REPORT_COST_UNKNOWN: 'AI 호출에 실패했거나 비용을 확인하지 못했습니다.',
  ERR_REPORT_COST_EXCEEDED: 'AI 호출 한 번의 비용이 설정한 상한을 넘어 중단했습니다.',
  ERR_REPORT_ADVICE: '매수·매도 추천을 요청하는 관점은 분석하지 않습니다.'
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (!options.demo && existsSync('.env')) process.loadEnvFile('.env')
  const config = options.demo ? demoConfig : configFrom(process.env, options)
  if (options.checkAi) {
    out('AI 호출을 네 가지로 나눠 점검합니다. 길면 4분 걸립니다.')
    const { rows, verdict } = await checkAi({ config, fetchImpl: fetch })
    for (const r of rows)
      out(
        `${r.ok ? 'OK  ' : '실패'} ${r.name}: ${r.seconds}초` +
          (r.first != null ? `, 첫 응답 ${r.first}초` : ', 응답 없음') +
          (r.status ? `, HTTP ${r.status}` : '') +
          (r.genuine === false ? ', OpenRouter가 아닌 응답' : '') +
          (r.failure && !r.ok ? ', ' + r.failure.replace(/sk-or-\S+/g, '[key]').slice(0, 200) : '')
      )
    out('판단: ' + verdict)
    if (rows.some((r) => !r.ok)) process.exitCode = 1
    return
  }
  if (options.check) {
    const rows = await checkKeys({ config, fetchImpl: fetch })
    for (const r of rows) out(`${r.ok ? 'OK  ' : '실패'} ${r.name}: ${r.detail}`)
    if (rows.some((r) => !r.ok)) process.exitCode = 1
    return
  }
  out(
    options.demo
      ? '가상 데이터로 견본을 만듭니다. 실제 기업·기사·AI 호출이 아닙니다.'
      : `${options.stock.key} 리포트를 만드는 중입니다. 몇 분 걸릴 수 있습니다.`
  )
  const started = Date.now()
  const { result, costUsd } = await generateReport({
    options,
    config,
    fetchImpl: options.demo ? demoFetch : fetch,
    ...(options.demo ? { now: demoNow } : {}),
    onProgress: (message) => process.stderr.write(message + '\n'),
    onModelError: (message) => process.stderr.write(message + '\n')
  })
  if (!options.demo) out('생성 시간(PDF 제외) ' + ((Date.now() - started) / 1000).toFixed(2) + '초')
  if (result.status === 'no_new_filings') return out('최근 90일 동안 새 공시가 없습니다.')
  if (options.demo) result.localContext = { note: { text: demoOptions.memo, date: '2026-09-15' } }
  await mkdir('.private', { recursive: true })
  const stamp = result.asOf.slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
  const base = resolve(
    '.private',
    options.demo ? `demo-${Date.now()}` : `report-${options.stock.symbol}-${stamp}`
  )
  const playwright = process.env.REPORT_PDF_ENGINE === 'playwright'
  const browser = playwright ? process.env.REPORT_BROWSER : findBrowser(process.env)
  let printed = null
  if (browser || playwright)
    printed = await printOnePage(result, browser, playwright).catch((error) => {
      process.stderr.write(
        error.message === 'ERR_TRIAL_PAGE_LIMIT'
          ? 'A4 한 쪽을 초과해 원본 HTML만 저장합니다.\n'
          : 'PDF 변환에 실패해 HTML만 저장합니다.\n'
      )
      return null
    })
  await writeFile(base + '.html', printed?.content || trialReportHtml(result))
  out('저장: ' + base + '.html')
  if (printed) {
    await writeFile(base + '.pdf', printed.bytes)
    out(`저장: ${base}.pdf (${printed.pages ?? '?'}쪽)`)
  } else if (!browser && !playwright) out('Edge나 Chrome을 찾지 못해 PDF는 만들지 않았습니다.')
  if (result.coverage.status === 'partial')
    out('일부 자료를 불러오지 못했습니다: ' + result.coverage.issues.join(', '))
  if (result.webContext?.issues.length)
    out('웹 검색 일부 실패: ' + result.webContext.issues.join(', '))
  if (!options.demo) out(`AI 비용(추정) $${costUsd.toFixed(6)}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main().catch((error) => {
    const code = error?.message
    process.stderr.write(
      (code === 'ERR_KEYS'
        ? `.env 파일에 ${error.missing.join(', ')} 값을 넣어 주세요. (.env.example 참고)`
        : MESSAGES[code] || (/^ERR_[A-Z_]+$/.test(code) ? code : 'ERR_REPORT_RUN')) + '\n'
    )
    if (error?.costUsd)
      process.stderr.write(
        `AI 비용: 많아야 $${error.costUsd.toFixed(2)} (실제 청구액은 OpenRouter Activity에서 확인)\n`
      )
    process.exitCode = 1
  })
