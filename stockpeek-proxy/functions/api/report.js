import { preparedReader, prepareScheduledEvidence } from '../../lib/reportPrepared.js'
import { authenticate, readLimitedBody } from './analyze.js'
import { createD1ReportLedger } from '../../lib/reportLedger.js'
import { createReportService } from '../../../server/p4/reportService.js'
import { createReportEvidenceCollector } from '../../../server/p4/reportEvidence.js'
import { createTrialNarrator, MODEL_MAX_TOKENS } from '../../../server/p4/trialNarrator.js'
import {
  createOfficialCompanyLookup,
  createWebContextProvider,
  WEB_CALLS,
  WEB_MAX_TOKENS,
  WEB_PLUGIN
} from '../../../server/p4/webContext.js'

// Search fee (USD 0.007 per Exa request, checked 2026-11) and an allowance for
// result text that OpenRouter adds to the prompt after this request is sent.
const WEB_FEE_MICROUSD = 7_000
const WEB_RESULT_TOKENS = 40_000

const headers = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff'
}
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers })
const error = (status, code) => reply(status, { ok: false, error: code })
const configuredNumber = (value, min, max, integer = false) => {
  if (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value)) throw Error('ERR_REPORT_CONFIG')
  const n = Number(value)
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isSafeInteger(n)))
    throw Error('ERR_REPORT_CONFIG')
  return n
}

function configuredCorporations(env) {
  let dartCorpMap = {}
  if (env.DART_CORP_MAP_JSON) {
    try {
      dartCorpMap = JSON.parse(env.DART_CORP_MAP_JSON)
    } catch {
      throw Error('ERR_REPORT_CONFIG')
    }
    if (!dartCorpMap || Array.isArray(dartCorpMap) || typeof dartCorpMap !== 'object')
      throw Error('ERR_REPORT_CONFIG')
  }
  return dartCorpMap
}

function configuration(env) {
  const webEnabled = env.REPORT_WEB_ENABLED === '1'
  const reservedCalls = 2 + (webEnabled ? WEB_CALLS : 0)
  const maxCallMicroUsd = configuredNumber(env.REPORT_MAX_CALL_MICROUSD, 1, 10_000_000, true)
  const monthlyMicroUsd = configuredNumber(
    env.REPORT_MONTHLY_LIMIT_MICROUSD,
    maxCallMicroUsd * reservedCalls,
    1_000_000_000,
    true
  )
  const promptPrice = configuredNumber(env.REPORT_MAX_INPUT_USD_PER_MILLION, 0, 1000)
  const completionPrice = configuredNumber(env.REPORT_MAX_OUTPUT_USD_PER_MILLION, 0, 1000)
  const monthlyReports = configuredNumber(env.REPORT_MONTHLY_REPORTS_PER_TOKEN || '3', 1, 100, true)
  if (
    !env.ANALYSIS_DB?.prepare ||
    !/^[a-f0-9]{64}$/i.test(env.REPORT_CACHE_KEY || '') ||
    typeof env.OPENROUTER_API_KEY !== 'string' ||
    !env.OPENROUTER_API_KEY.trim() ||
    typeof env.DART_API_KEY !== 'string' ||
    !env.DART_API_KEY.trim() ||
    typeof env.SEC_USER_AGENT !== 'string' ||
    !env.SEC_USER_AGENT.includes('@') ||
    (env.REPORT_WEB_MODEL !== undefined &&
      (typeof env.REPORT_WEB_MODEL !== 'string' ||
        !/^[a-zA-Z0-9_.:-]+\/[a-zA-Z0-9_.:-]+$/.test(env.REPORT_WEB_MODEL))) ||
    typeof env.REPORT_MODEL !== 'string' ||
    !/^[a-zA-Z0-9_.:-]+\/[a-zA-Z0-9_.:-]+$/.test(env.REPORT_MODEL)
  )
    throw Error('ERR_REPORT_CONFIG')
  const dartCorpMap = configuredCorporations(env)
  return {
    webEnabled,
    reservedCalls,
    maxCallMicroUsd,
    monthlyMicroUsd,
    monthlyReports,
    promptPrice,
    completionPrice,
    dartCorpMap
  }
}

// Official document URLs are built by the adapters, but enforce an independent
// egress boundary here too. No redirects, including to other trusted hosts.
function officialFetch(fetchImpl) {
  return async (url, options = {}) => {
    let u
    try {
      u = new URL(url)
    } catch {
      throw Error('ERR_REPORT_SOURCE_UNAVAILABLE')
    }
    if (
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      u.port ||
      !['data.sec.gov', 'www.sec.gov', 'opendart.fss.or.kr', 'dart.fss.or.kr'].includes(
        u.hostname
      ) ||
      (options.method && options.method !== 'GET')
    )
      throw Error('ERR_REPORT_SOURCE_UNAVAILABLE')
    try {
      return await fetchImpl(u.href, {
        ...options,
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(20000)
      })
    } catch {
      throw Error('ERR_REPORT_SOURCE_UNAVAILABLE')
    }
  }
}

async function readBoundedJson(fetchOfficial, url, options) {
  const res = await fetchOfficial(url, options)
  if (!res.ok || !res.body) throw Error('ERR_REPORT_SOURCE_UNAVAILABLE')
  const limit = 10_000_000
  if (Number(res.headers.get('content-length') || 0) > limit)
    throw Error('ERR_REPORT_SOURCE_UNAVAILABLE')
  const reader = res.body.getReader(),
    chunks = []
  let size = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        await reader.cancel()
        throw Error('ERR_REPORT_SOURCE_UNAVAILABLE')
      }
      chunks.push(value)
    }
    const all = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      all.set(chunk, offset)
      offset += chunk.length
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(all))
  } catch {
    throw Error('ERR_REPORT_SOURCE_UNAVAILABLE')
  } finally {
    reader.releaseLock()
  }
}

// OpenRouter enforces unit-price ceilings. Also bound the serialized prompt
// and completion before each paid call. The byte-based input-token allowance
// plus headroom is deliberately conservative, not a universal tokenizer proof;
// observed costs are reconciled and unknown charges retain the reservation.
export function cappedModelFetch(fetchImpl, config, model) {
  return async (url, options) => {
    const deny = () => {
      const err = Error('ERR_REPORT_COST_CONFIG')
      err.usage = { costUsd: 0 }
      throw err
    }
    if (url !== 'https://openrouter.ai/api/v1/chat/completions' || options?.method !== 'POST')
      return deny()
    let data
    try {
      data = JSON.parse(options.body)
    } catch {
      return deny()
    }
    const web = data.plugins !== undefined
    const maxTokens = web ? WEB_MAX_TOKENS : MODEL_MAX_TOKENS
    if (
      data.model !== model ||
      data.max_tokens !== maxTokens ||
      data.stream !== false ||
      data.tools ||
      (web && (!config.webEnabled || JSON.stringify(data.plugins) !== JSON.stringify([WEB_PLUGIN])))
    )
      return deny()
    data.provider = {
      require_parameters: true,
      zdr: true,
      max_price: { prompt: config.promptPrice, completion: config.completionPrice, request: 0 }
    }
    data.usage = { include: true }
    const body = JSON.stringify(data)
    const bytes = new TextEncoder().encode(body).byteLength
    const maxCost = Math.ceil(
      (bytes + 4096 + (web ? WEB_RESULT_TOKENS : 0)) * config.promptPrice +
        maxTokens * config.completionPrice +
        (web ? WEB_FEE_MICROUSD : 0)
    )
    if (bytes > 260_000 || maxCost > config.maxCallMicroUsd) return deny()
    return fetchImpl(url, { ...options, body, redirect: 'error' })
  }
}

async function jsonBody(request) {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))
    throw Error('ERR_REPORT_CONTENT_TYPE')
  if (Number(request.headers.get('content-length') || 0) > 12_000)
    throw Error('ERR_REPORT_TOO_LARGE')
  try {
    return JSON.parse(await readLimitedBody(request))
  } catch (e) {
    if (e.message === 'ERR_REQUEST_TOO_LARGE') throw Error('ERR_REPORT_TOO_LARGE')
    throw Error('ERR_REPORT_REQUEST')
  }
}
function responseError(e) {
  if (e?.message?.includes('ERR_CREDITS_INSUFFICIENT'))
    return error(402, 'ERR_CREDITS_INSUFFICIENT')
  const code = e?.message
  const codes = {
    ERR_REPORT_CONTENT_TYPE: 415,
    ERR_REPORT_TOO_LARGE: 413,
    ERR_REPORT_REQUEST: 400,
    ERR_REPORT_PERIOD: 400,
    ERR_REPORT_HISTORY_LIMIT: 400,
    ERR_REPORT_ADVICE: 400,
    ERR_REPORT_INVITE: 401,
    ERR_REPORT_DATE_PRECISION: 409,
    ERR_REPORT_RATE: 429,
    ERR_REPORT_LIMIT: 429,
    ERR_REPORT_CONFLICT: 409,
    ERR_REPORT_RUNNING: 409,
    ERR_REPORT_ALREADY_PROCESSED: 409,
    ERR_REPORT_SOURCE_UNAVAILABLE: 503,
    ERR_REPORT_COST_UNKNOWN: 503,
    ERR_REPORT_COST_EXCEEDED: 503,
    ERR_REPORT_GENERATION: 502
  }
  return error(codes[code] || 503, Object.hasOwn(codes, code) ? code : 'ERR_REPORT_FAILED')
}

export function createReportApi({
  fetchImpl = (...args) => fetch(...args),
  collectorFactory = createReportEvidenceCollector,
  narratorFactory = createTrialNarrator,
  webFactory = createWebContextProvider,
  ledgerFactory = createD1ReportLedger,
  proUserId = null,
  dailyRequests,
  globalRequests,
  now = () => new Date()
} = {}) {
  return async function handle({ request, env }, session = false) {
    if (request.method !== 'POST')
      return new Response('Method Not Allowed', {
        status: 405,
        headers: { allow: 'POST', 'cache-control': 'no-store' }
      })
    if (env.REPORTS_ENABLED !== '1' || (session && env.REPORT_BETA_ENABLED !== '1'))
      return error(503, 'ERR_REPORT_DISABLED')
    // Browser-origin requests are not part of this desktop-only API contract.
    if (request.headers.has('origin')) return error(403, 'ERR_REPORT_BROWSER_DISABLED')
    let config, ledger
    try {
      config = configuration(env)
      ledger = ledgerFactory({
        db: env.ANALYSIS_DB,
        cacheKey: env.REPORT_CACHE_KEY,
        maxCallMicroUsd: config.maxCallMicroUsd,
        monthlyMicroUsd: config.monthlyMicroUsd,
        monthlyReports: proUserId ? 100 : config.monthlyReports,
        ...(proUserId ? { dailyRequests, globalRequests } : {}),
        reservedCalls: config.reservedCalls,
        now
      })
    } catch {
      return error(503, 'ERR_REPORT_CONFIG')
    }
    try {
      if (session) {
        const body = await jsonBody(request)
        if (
          !body ||
          Object.keys(body).some((k) => !['schemaVersion', 'invite', 'deviceToken'].includes(k)) ||
          body.schemaVersion !== 1
        )
          throw Error('ERR_REPORT_REQUEST')
        const redeemed = await ledger.redeem(
          body.invite,
          body.deviceToken,
          request.headers.get('cf-connecting-ip')
        )
        return reply(200, { ok: true, expiresAt: redeemed.expiresAt })
      }
      const auth = /^Bearer ([A-Za-z0-9_\-.]{32,256})$/.exec(
        request.headers.get('authorization') || ''
      )
      if (!auth) return error(401, 'ERR_REPORT_UNAUTHORIZED')
      let subject = proUserId ? 'pro:' + proUserId : null
      if (!subject && env.REPORT_BETA_ENABLED === '1') subject = await ledger.betaSubject(auth[1])
      if (!subject && env.REPORT_OPERATOR_ENABLED === '1') {
        const op = await authenticate(request, env)
        if (op) subject = 'operator:' + op
      }
      if (!subject) return error(401, 'ERR_REPORT_UNAUTHORIZED')
      const body = await jsonBody(request)
      if (
        proUserId &&
        (!body?.requestId || request.headers.get('idempotency-key') !== body.requestId)
      )
        return error(400, 'ERR_REPORT_REQUEST')
      const official = officialFetch(fetchImpl)
      const fetchJson = (url, opts) => readBoundedJson(official, url, opts)
      let cache = null
      if (env.REPORT_PUBLIC_CACHE !== '0' && globalThis.caches?.open) {
        try {
          cache = await globalThis.caches.open('stock-peek-public-v1')
        } catch {
          /* unavailable */
        }
      }
      const collector = collectorFactory({
        prepared: preparedReader(env),
        cache,
        fetchJson,
        fetchImpl: official,
        dartApiKey: env.DART_API_KEY,
        dartCorpMap: config.dartCorpMap,
        secUserAgent: env.SEC_USER_AGENT
      })
      const modelFetch = cappedModelFetch(fetchImpl, config, env.REPORT_MODEL)
      const narrate = narratorFactory({
        fetchImpl: modelFetch,
        apiKey: env.OPENROUTER_API_KEY,
        model: env.REPORT_MODEL
      })
      const webModel = env.REPORT_WEB_MODEL || env.REPORT_MODEL
      const webContext = config.webEnabled
        ? webFactory({
            cache,
            fetchImpl: cappedModelFetch(fetchImpl, config, webModel),
            apiKey: env.OPENROUTER_API_KEY,
            model: webModel,
            snapshot: collector.snapshot,
            lookup: createOfficialCompanyLookup({
              fetchJson: collector.registryJson || fetchJson,
              cache,
              resolveDartCorpCode: collector.resolveDartCorpCode,
              dartApiKey: env.DART_API_KEY,
              secUserAgent: env.SEC_USER_AGENT
            })
          })
        : null
      const generate = createReportService({
        collector,
        narrate,
        ledger,
        webContext,
        now,
        narrativeCache: cache,
        narrativeModel: env.REPORT_MODEL
      })
      const result = await generate(subject, body)
      return reply(200, {
        ok: true,
        result,
        ...(proUserId ? { creditsUsed: result.status === 'generated_unbilled' ? 1 : 0 } : {})
      })
    } catch (e) {
      return responseError(e)
    }
  }
}

// No HTTP entry point, authentication token or paid model for preparation.
export async function onReportSchedule(event, env, fetchImpl = fetch) {
  const official = officialFetch(fetchImpl)
  return prepareScheduledEvidence(event, env, (prepared) =>
    createReportEvidenceCollector({
      prepared,
      fetchImpl: official,
      fetchJson: (url, opts) => readBoundedJson(official, url, opts),
      dartApiKey: env.DART_API_KEY,
      dartCorpMap: configuredCorporations(env),
      secUserAgent: env.SEC_USER_AGENT
    })
  )
}

const handle = createReportApi()
export const onRequestPost = (context) => handle(context)
export const onSessionPost = (context) => handle(context, true)
export const onRequest = () =>
  new Response('Method Not Allowed', { status: 405, headers: { allow: 'POST' } })
