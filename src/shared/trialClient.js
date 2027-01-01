// Explicit v3 wire contract. Build an allowlist instead of spreading any local
// object. Holdings, previous versions, activity and credentials never enter it.
import { getMarket } from './markets.js'
import { isSupportedLanguage } from './languages.js'
import {
  ANALYSIS_MARKETS,
  analysisConfigFromEnv,
  DEFAULT_ANALYSIS_ENDPOINT
} from './reportClient.js'
import {
  normalizeComparison,
  normalizeWebContext,
  renderTrialReport,
  validateTrialNarrative
} from './trialReport.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const INVITE = /^[A-Za-z0-9_-]{32,256}$/
const DEVICE_TOKEN = /^[A-Za-z0-9_-]{43}$/
const MAX_RESPONSE_CHARS = 8_000_000
const SAFE_ERRORS = new Set([
  'ERR_ANALYSIS_DISABLED',
  'ERR_UNAUTHORIZED',
  'ERR_ANALYSIS_DAILY_LIMIT',
  'ERR_ANALYSIS_NO_COVERAGE',
  'ERR_ANALYSIS_REQUEST',
  'ERR_CREDITS_INSUFFICIENT',
  'ERR_SESSION_INVALID',
  'ERR_TRIAL_DISABLED',
  'ERR_TRIAL_INVITE',
  'ERR_TRIAL_PENDING',
  'ERR_TRIAL_BUDGET',
  'ERR_TRIAL_COVERAGE'
])
const REPORT_ERRORS = {
  ERR_REPORT_DISABLED: 'ERR_TRIAL_UNAVAILABLE',
  ERR_REPORT_CONFIG: 'ERR_TRIAL_UNAVAILABLE',
  ERR_REPORT_BROWSER_DISABLED: 'ERR_TRIAL_UNAVAILABLE',
  ERR_REPORT_INVITE: 'ERR_TRIAL_INVITE',
  ERR_REPORT_UNAUTHORIZED: 'ERR_TRIAL_AUTH',
  ERR_REPORT_LIMIT: 'ERR_TRIAL_LIMIT',
  ERR_REPORT_RATE: 'ERR_TRIAL_LIMIT',
  ERR_REPORT_RUNNING: 'ERR_TRIAL_PENDING',
  ERR_REPORT_CONFLICT: 'ERR_TRIAL_PENDING_OTHER',
  ERR_REPORT_ALREADY_PROCESSED: 'ERR_TRIAL_PENDING_OTHER',
  ERR_REPORT_SOURCE_UNAVAILABLE: 'ERR_TRIAL_COVERAGE',
  ERR_REPORT_COST_UNKNOWN: 'ERR_TRIAL_PENDING',
  ERR_REPORT_COST_EXCEEDED: 'ERR_TRIAL_UNAVAILABLE',
  ERR_REPORT_GENERATION: 'ERR_TRIAL_GENERATION',
  ERR_REPORT_PERIOD: 'ERR_TRIAL_PERIOD',
  ERR_REPORT_HISTORY_LIMIT: 'ERR_TRIAL_PERIOD',
  ERR_REPORT_ADVICE: 'ERR_TRIAL_ADVICE',
  ERR_REPORT_DATE_PRECISION: 'ERR_TRIAL_COVERAGE',
  ERR_REPORT_REQUEST: 'ERR_TRIAL_REQUEST'
}
const fail = (code) => {
  throw new Error(code)
}
const validDate = (v) => typeof v === 'string' && Number.isFinite(Date.parse(v))
const iso = (v) => (validDate(v) ? new Date(v).toISOString() : null)

// Server URL can be overridden for local worker development. The existing
// operator token remains optional; normal users activate an individual session.
export function trialConfigFromEnv(env = {}) {
  const operator = analysisConfigFromEnv(env)
  let base
  try {
    base = new URL(
      env.STOCKPEEK_REPORT_URL ||
        operator?.endpoint ||
        env.STOCKPEEK_ANALYSIS_URL ||
        DEFAULT_ANALYSIS_ENDPOINT
    )
  } catch {
    return null
  }
  const local =
    base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)
  if ((base.protocol !== 'https:' && !local) || base.username || base.password) return null
  const endpoint = new URL('/api/report', base).href
  return {
    endpoint,
    sessionEndpoint: new URL('/api/report/session', base).href,
    token: operator?.token || null
  }
}

export function buildTrialBody({ stock, memo, locale, periodStart, requestId } = {}) {
  const market = getMarket(stock?.market)
  if (
    !market ||
    !ANALYSIS_MARKETS.includes(market.id) ||
    typeof stock?.symbol !== 'string' ||
    !market.symbolPattern.test(stock.symbol) ||
    stock.key !== market.id + ':' + stock.symbol ||
    typeof memo?.text !== 'string' ||
    Array.from(memo.text).length > 150 ||
    !isSupportedLanguage(locale) ||
    !UUID.test(requestId) ||
    (periodStart != null && !validDate(periodStart))
  )
    fail('ERR_TRIAL_REQUEST')
  return {
    schemaVersion: 3,
    stock: { market: market.id, symbol: stock.symbol, key: stock.key },
    memo: { text: memo.text },
    locale,
    ...(periodStart ? { periodStart: iso(periodStart) } : {}),
    requestId
  }
}

function sourceUrl(raw, market) {
  try {
    const u = new URL(raw)
    const host = market === 'KR' ? 'dart.fss.or.kr' : 'www.sec.gov'
    const pathOk =
      market === 'KR'
        ? u.pathname === '/dsaf001/main.do' && /^\?rcpNo=\d{14}$/.test(u.search)
        : /^\/Archives\/edgar\/data\/\d+\/\d+\/[A-Za-z0-9._-]+$/i.test(u.pathname) && !u.search
    if (
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      u.port ||
      u.hostname !== host ||
      u.hash ||
      !pathOk
    )
      fail('ERR_TRIAL_RESPONSE')
    return u.href
  } catch {
    fail('ERR_TRIAL_RESPONSE')
  }
}

// Revalidate server output, including quoted text and URL hosts. This is a
// provenance check, not a guarantee that every interpretation follows the quote.
export function normalizeTrialResult(result, request) {
  if (
    !result ||
    result.schemaVersion !== 3 ||
    !['generated_unbilled', 'no_new_filings'].includes(result.status) ||
    !['ok', 'partial', 'no_new_filings'].includes(result.coverage?.status)
  )
    fail('ERR_TRIAL_RESPONSE')
  const asOf = iso(result.asOf)
  const periodStart = iso(result.periodStart)
  if (
    !asOf ||
    !periodStart ||
    periodStart > asOf ||
    (request.periodStart && periodStart !== iso(request.periodStart))
  )
    fail('ERR_TRIAL_RESPONSE')
  const issues = Array.isArray(result.coverage.issues)
    ? result.coverage.issues
        .filter((v) => typeof v === 'string' && /^ERR_[A-Z_]{1,60}$/.test(v))
        .slice(0, 10)
    : []
  const coverage = { status: result.coverage.status, issues }
  if (result.status === 'no_new_filings') {
    if (
      !['ok', 'no_new_filings'].includes(coverage.status) ||
      !Array.isArray(result.sources) ||
      result.sources.length ||
      (result.financialSources != null &&
        (!Array.isArray(result.financialSources) || result.financialSources.length)) ||
      !Array.isArray(result.facts) ||
      result.facts.length ||
      result.narrative != null ||
      issues.length
    )
      fail('ERR_TRIAL_COVERAGE')
    return { schemaVersion: 3, status: 'no_new_filings', asOf, periodStart, coverage }
  }
  if (!['ok', 'partial'].includes(coverage.status)) fail('ERR_TRIAL_RESPONSE')
  if (
    typeof result.company !== 'string' ||
    !result.company.trim() ||
    result.company.length > 100 ||
    !Array.isArray(result.sources) ||
    result.sources.length < 1 ||
    result.sources.length > 8 ||
    !Array.isArray(result.facts) ||
    result.facts.length > 250
  )
    fail('ERR_TRIAL_RESPONSE')
  const sources = result.sources.map((s) => {
    if (
      !s ||
      typeof s.id !== 'string' ||
      !s.id ||
      s.id.length > 100 ||
      typeof s.title !== 'string' ||
      !s.title.trim() ||
      s.title.length > 250 ||
      typeof s.text !== 'string' ||
      !s.text.trim() ||
      s.text.length > 30000 ||
      !validDate(s.publishedAt) ||
      iso(s.publishedAt) > asOf ||
      iso(s.publishedAt) < periodStart
    )
      fail('ERR_TRIAL_RESPONSE')
    return {
      id: s.id,
      title: s.title,
      url: sourceUrl(s.url, request.stock.market),
      publishedAt: iso(s.publishedAt),
      text: s.text
    }
  })
  const financialSources = result.financialSources ?? []
  if (!Array.isArray(financialSources) || financialSources.length > 8) fail('ERR_TRIAL_RESPONSE')
  const checkedFinancialSources = financialSources.map((s) => {
    if (
      !s ||
      typeof s.id !== 'string' ||
      !s.id ||
      s.id.length > 100 ||
      typeof s.title !== 'string' ||
      !s.title.trim() ||
      s.title.length > 250 ||
      s.role !== 'financial' ||
      s.precision !== 'date' ||
      !validDate(s.publishedAt) ||
      iso(s.publishedAt) > asOf ||
      Date.parse(asOf) - Date.parse(s.publishedAt) > 1100 * 86400000
    )
      fail('ERR_TRIAL_RESPONSE')
    return {
      id: s.id,
      title: s.title,
      url: sourceUrl(s.url, request.stock.market),
      publishedAt: iso(s.publishedAt),
      precision: 'date',
      role: 'financial'
    }
  })
  const ids = new Set([...sources, ...checkedFinancialSources].map((s) => s.id))
  if (ids.size !== sources.length + checkedFinancialSources.length) fail('ERR_TRIAL_RESPONSE')
  const factIds = new Set()
  const facts = result.facts.map((f) => {
    const day = (s) =>
      typeof s === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(s) &&
      validDate(s) &&
      new Date(s).toISOString().slice(0, 10) === s
    if (
      !f ||
      typeof f.id !== 'string' ||
      !f.id ||
      f.id.length > 100 ||
      factIds.has(f.id) ||
      typeof f.label !== 'string' ||
      !f.label.trim() ||
      f.label.length > 60 ||
      !day(f.period) ||
      !day(f.start) ||
      !day(f.end) ||
      f.period !== f.end ||
      f.start > f.end ||
      !Number.isSafeInteger(f.value) ||
      !/^[A-Z]{3}$/.test(f.unit || '') ||
      !ids.has(f.sourceId) ||
      f.basis !== 'quarter' ||
      !['revenue', 'operatingIncome'].includes(f.metric) ||
      !['CFS', 'OFS', 'consolidated'].includes(f.scope)
    )
      fail('ERR_TRIAL_RESPONSE')
    factIds.add(f.id)
    const sourceIds = f.sourceIds ?? [f.sourceId]
    if (
      !Array.isArray(sourceIds) ||
      !sourceIds.length ||
      sourceIds.length > 3 ||
      new Set(sourceIds).size !== sourceIds.length ||
      !sourceIds.includes(f.sourceId) ||
      sourceIds.some((id) => !ids.has(id))
    )
      fail('ERR_TRIAL_RESPONSE')
    return {
      id: f.id,
      label: f.label,
      period: f.period,
      value: f.value,
      unit: f.unit,
      sourceId: f.sourceId,
      basis: f.basis,
      start: f.start,
      end: f.end,
      ...(f.sourceIds ? { sourceIds: [...sourceIds] } : {}),
      metric: f.metric,
      scope: f.scope
    }
  })
  if (new Set(facts.map((f) => f.label)).size > 2) fail('ERR_TRIAL_RESPONSE')
  let narrative, webContext, comparison
  try {
    comparison = normalizeComparison(result.comparison)
    if (comparison) {
      if (!ids.has(comparison.currentId)) fail('ERR_TRIAL_RESPONSE')
      sourceUrl(comparison.previous.url, request.stock.market)
    }
    webContext = normalizeWebContext(result.webContext)
    narrative = validateTrialNarrative(result.narrative, {
      memo: request.memo.text,
      facts,
      sources,
      financialSources: checkedFinancialSources,
      comparison
    })
    // Also exercise the renderer's series constraints before archiving.
    renderTrialReport({
      company: result.company,
      asOf,
      locale: request.locale,
      memo: request.memo.text,
      facts,
      sources,
      financialSources: checkedFinancialSources,
      coverage,
      narrative,
      webContext,
      comparison
    })
  } catch {
    fail('ERR_TRIAL_RESPONSE')
  }
  return {
    schemaVersion: 3,
    status: 'generated_unbilled',
    asOf,
    periodStart,
    company: result.company.trim(),
    stock: { ...request.stock },
    memo: { ...request.memo },
    locale: request.locale,
    narrative,
    facts,
    sources,
    financialSources: checkedFinancialSources,
    coverage,
    ...(webContext ? { webContext } : {}),
    ...(comparison ? { comparison } : {})
  }
}

async function readJson(res) {
  const advertised = Number(res.headers?.get?.('content-length'))
  if (Number.isFinite(advertised) && advertised > MAX_RESPONSE_CHARS * 4) fail('ERR_TRIAL_RESPONSE')
  if (typeof res.body?.getReader === 'function') {
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let value = ''
    try {
      for (;;) {
        const { done, value: bytes } = await reader.read()
        if (done) break
        value += decoder.decode(bytes, { stream: true })
        if (value.length > MAX_RESPONSE_CHARS) {
          await reader.cancel()
          fail('ERR_TRIAL_RESPONSE')
        }
      }
      value += decoder.decode()
    } finally {
      reader.releaseLock()
    }
    return JSON.parse(value)
  }
  const value = await res.text()
  if (value.length > MAX_RESPONSE_CHARS) fail('ERR_TRIAL_RESPONSE')
  return JSON.parse(value)
}

async function post({ fetchImpl, url, body, token, timeoutMs, pro }) {
  if (typeof fetchImpl !== 'function' || !url) fail('ERR_TRIAL_UNAVAILABLE')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    let res, data
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          'content-type': 'application/json',
          ...(pro ? { 'idempotency-key': body.requestId } : {}),
          ...(token ? { authorization: 'Bearer ' + token } : {})
        },
        body: JSON.stringify(body)
      })
      data = await readJson(res)
    } catch {
      fail(controller.signal.aborted ? 'ERR_TRIAL_TIMEOUT' : 'ERR_TRIAL_NETWORK')
    }
    if (!res.ok || data?.ok !== true) {
      if (typeof data?.error === 'string' && Object.hasOwn(REPORT_ERRORS, data.error))
        fail(REPORT_ERRORS[data.error])
      if (SAFE_ERRORS.has(data?.error)) fail(data.error)
      if (res.status === 401 || res.status === 403) fail('ERR_UNAUTHORIZED')
      if (res.status === 429) fail('ERR_ANALYSIS_DAILY_LIMIT')
      fail('ERR_TRIAL_FAILED')
    }
    return data
  } finally {
    clearTimeout(timer)
  }
}

export async function requestTrial({ fetchImpl, config, request, timeoutMs = 420_000 }) {
  if (
    !config?.token ||
    (!DEVICE_TOKEN.test(config.token) && !/^[A-Za-z0-9_.-]{32,256}$/.test(config.token))
  )
    fail('ERR_TRIAL_ACTIVATION')
  const body = buildTrialBody(request)
  const data = await post({
    fetchImpl,
    url: config.endpoint,
    token: config.token,
    body,
    timeoutMs,
    pro: config.pro
  })
  if (config.pro && data.creditsUsed !== (data.result?.status === 'no_new_filings' ? 0 : 1))
    fail('ERR_TRIAL_RESPONSE')
  return normalizeTrialResult(data.result, body)
}

export async function activateTrialSession({
  fetchImpl,
  endpoint,
  invite,
  deviceToken,
  timeoutMs = 30_000
}) {
  if (!INVITE.test(invite) || !DEVICE_TOKEN.test(deviceToken)) fail('ERR_TRIAL_INVITE')
  await post({
    fetchImpl,
    url: endpoint,
    body: { schemaVersion: 1, invite, deviceToken },
    timeoutMs
  })
  return true
}
