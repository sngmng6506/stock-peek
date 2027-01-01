// One-stock, consented report service. The caller authenticates and reserves
// quota/cost first. Only validated public evidence and the selected memo reach
// the narrator; holdings, previous memos and activity are never accepted.
import {
  bridgeStatement,
  normalizeComparison,
  profitBridge,
  validateTrialNarrative
} from './reportTrial.js'

const DAY = 86_400_000
const fail = (code) => {
  throw new Error(code)
}
const only = (object, keys) =>
  object &&
  typeof object === 'object' &&
  !Array.isArray(object) &&
  Object.keys(object).every((k) => keys.includes(k))
const safeText = (s, max, allowEmpty = false) =>
  typeof s === 'string' && Array.from(s).length <= max && (allowEmpty || s.trim().length > 0)
const iso = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString() === s
// This is not a general investment-text classifier. Reject explicit requests
// for advice, without claiming that arbitrary advice is detected.
const adviceRequest =
  /(?:매수\s*(?:해|추천|할까)|매도\s*(?:해|추천|할까)|(?:사야|팔아야)\s*(?:할|하나)|(?:종목|주식)\s*추천|목표\s*주가\s*(?:제시|알려)|(?:buy|sell)\s+(?:this|the)\s+(?:stock|shares)|recommend\s+(?:a\s+)?(?:stock|trade)|買い推奨|売り推奨)/iu

export function validateReportRequest(raw, now = new Date()) {
  if (
    !only(raw, ['schemaVersion', 'stock', 'memo', 'locale', 'periodStart', 'requestId']) ||
    raw.schemaVersion !== 3 ||
    !only(raw.stock, ['market', 'symbol', 'key']) ||
    !['KR', 'US'].includes(raw.stock.market) ||
    typeof raw.stock.symbol !== 'string' ||
    !(raw.stock.market === 'KR' ? /^[0-9A-Z]{6}$/ : /^[A-Z0-9.&-]{1,20}$/).test(raw.stock.symbol) ||
    raw.stock.key !== raw.stock.market + ':' + raw.stock.symbol ||
    !only(raw.memo, ['text']) ||
    !safeText(raw.memo.text, 150, true) ||
    !['ko', 'en', 'ja', 'ar'].includes(raw.locale) ||
    typeof raw.requestId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(raw.requestId)
  )
    fail('ERR_REPORT_REQUEST')
  if (adviceRequest.test(raw.memo.text)) fail('ERR_REPORT_ADVICE')
  const periodStart =
    raw.periodStart == null ? new Date(now.getTime() - 90 * DAY).toISOString() : raw.periodStart
  // Bound provider queries; do not silently truncate an older last report.
  if (!iso(periodStart) || Date.parse(periodStart) >= now.getTime()) fail('ERR_REPORT_PERIOD')
  if (now.getTime() - Date.parse(periodStart) > 2160 * DAY) fail('ERR_REPORT_HISTORY_LIMIT')
  return {
    schemaVersion: 3,
    stock: { market: raw.stock.market, symbol: raw.stock.symbol, key: raw.stock.key },
    memo: { text: raw.memo.text.normalize('NFKC').replace(/\s+/gu, ' ').trim() },
    locale: raw.locale,
    ...(raw.periodStart != null ? { periodStart } : {}),
    requestId: raw.requestId.toLowerCase()
  }
}

function checkEvidence(evidence, stock, asOf, since) {
  if (
    !evidence ||
    !Array.isArray(evidence.sources) ||
    evidence.sources.length > 3 ||
    (evidence.financialSources != null &&
      (!Array.isArray(evidence.financialSources) || evidence.financialSources.length > 8)) ||
    !Array.isArray(evidence.facts) ||
    evidence.facts.length > 250 ||
    !['ok', 'partial', 'no_new_filings'].includes(evidence.coverage?.status) ||
    !Array.isArray(evidence.coverage.issues)
  )
    fail('ERR_REPORT_SOURCE')
  const ids = new Set()
  const ambiguous = new Set()
  const issues = evidence.coverage.issues
    .filter((v) => typeof v === 'string' && /^ERR_[A-Z_]{1,60}$/.test(v))
    .slice(0, 10)
  const day = (value) =>
    new Date(Date.parse(value) + (stock.market === 'KR' ? 9 * 3600000 : 0))
      .toISOString()
      .slice(0, 10)
  const officialUrl = (value) => {
    let u
    try {
      u = new URL(value)
    } catch {
      fail('ERR_REPORT_SOURCE')
    }
    if (
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      u.port ||
      u.hash ||
      (stock.market === 'US'
        ? u.hostname !== 'www.sec.gov' ||
          !/^\/Archives\/edgar\/data\/\d+\/\d+\/[A-Za-z0-9._-]+$/i.test(u.pathname) ||
          Boolean(u.search)
        : u.hostname !== 'dart.fss.or.kr' ||
          u.pathname !== '/dsaf001/main.do' ||
          !/^\?rcpNo=\d{14}$/.test(u.search))
    )
      fail('ERR_REPORT_SOURCE')
    return u.href
  }
  const sources = evidence.sources
    .map((s) => {
      const url = officialUrl(s.url)
      if (
        !safeText(s.id, 100) ||
        ids.has(s.id) ||
        !safeText(s.title, 250) ||
        !safeText(s.text, 30000) ||
        !Number.isFinite(Date.parse(s.publishedAt)) ||
        Date.parse(s.publishedAt) > Date.parse(asOf) ||
        (Date.parse(s.publishedAt) < Date.parse(since) &&
          (!issues.includes('ERR_REPORT_DATE_PRECISION') || day(s.publishedAt) !== day(since)))
      )
        fail('ERR_REPORT_SOURCE')
      ids.add(s.id)
      if (Date.parse(s.publishedAt) < Date.parse(since)) ambiguous.add(s.id)
      return { id: s.id, title: s.title, url, publishedAt: s.publishedAt, text: s.text }
    })
    .filter((s) => !ambiguous.has(s.id))
  // A date-only filing on the same day as the previous report cannot be
  // proven newer. Never bill/claim a new report if this is the only evidence.
  if (ambiguous.size && !sources.length) fail('ERR_REPORT_DATE_PRECISION')
  for (const id of ambiguous) ids.delete(id)
  const financialSources = []
  for (const s of evidence.financialSources || []) {
    const url = officialUrl(s.url)
    if (
      !safeText(s.id, 100) ||
      !safeText(s.title, 250) ||
      !Number.isFinite(Date.parse(s.publishedAt)) ||
      Date.parse(s.publishedAt) > Date.parse(asOf) ||
      Date.parse(asOf) - Date.parse(s.publishedAt) > 3 * 366 * 86400000 ||
      s.precision !== 'date' ||
      s.role !== 'financial' ||
      ambiguous.has(s.id)
    )
      fail('ERR_REPORT_SOURCE')
    if (ids.has(s.id)) {
      const existing = sources.find((x) => x.id === s.id)
      if (!existing || existing.url !== url || existing.publishedAt !== s.publishedAt)
        fail('ERR_REPORT_SOURCE')
      continue
    }
    ids.add(s.id)
    financialSources.push({
      id: s.id,
      title: s.title,
      url,
      publishedAt: s.publishedAt,
      precision: 'date',
      role: 'financial'
    })
  }
  const factIds = new Set()
  const facts = evidence.facts
    .filter(
      (f) =>
        !ambiguous.has(f?.sourceId) &&
        !(Array.isArray(f?.sourceIds) && f.sourceIds.some((id) => ambiguous.has(id)))
    )
    .map((f) => {
      const sourceIds = f?.sourceIds || [f?.sourceId]
      if (
        !safeText(f.id, 100) ||
        factIds.has(f.id) ||
        !safeText(f.label, 60) ||
        !safeText(f.period, 30) ||
        !Number.isSafeInteger(f.value) ||
        !/^[A-Z]{3}$/.test(f.unit || '') ||
        !ids.has(f.sourceId) ||
        !Array.isArray(sourceIds) ||
        sourceIds.length < 1 ||
        sourceIds.length > 2 ||
        new Set(sourceIds).size !== sourceIds.length ||
        !sourceIds.includes(f.sourceId) ||
        sourceIds.some((id) => !ids.has(id)) ||
        !['CFS', 'OFS', 'consolidated'].includes(f.scope) ||
        !['revenue', 'operatingIncome'].includes(f.metric) ||
        f.basis !== 'quarter' ||
        !/^\d{4}-\d\d-\d\d$/.test(f.start || '') ||
        !/^\d{4}-\d\d-\d\d$/.test(f.end || '')
      )
        fail('ERR_REPORT_SOURCE')
      factIds.add(f.id)
      return {
        id: f.id,
        label: f.label,
        period: f.period,
        value: f.value,
        unit: f.unit,
        sourceId: f.sourceId,
        sourceIds,
        scope: f.scope,
        basis: f.basis,
        start: f.start,
        end: f.end,
        metric: f.metric
      }
    })
  if (new Set(facts.map((f) => f.label)).size > 2) fail('ERR_REPORT_SOURCE')
  // The compared filing must be official too, and its counterpart must be used.
  let comparison = null
  if (evidence.comparison && ids.has(evidence.comparison.currentId)) {
    comparison = normalizeComparison(evidence.comparison)
    officialUrl(comparison.previous.url)
  }
  return {
    sources,
    financialSources,
    facts,
    ...(comparison ? { comparison } : {}),
    coverage: { status: ambiguous.size ? 'partial' : evidence.coverage.status, issues }
  }
}

function costOf(usage) {
  if (
    !usage ||
    typeof usage.costUsd !== 'number' ||
    !Number.isFinite(usage.costUsd) ||
    usage.costUsd < 0
  )
    return null
  const micros = Math.ceil(usage.costUsd * 1_000_000)
  // Preserve an overrun as a circuit breaker even if the provider reports an
  // implausibly large amount; never turn a known overrun into an ordinary
  // unknown reservation.
  return Number.isSafeInteger(micros) ? Math.min(micros, 1_000_000_001) : null
}

/**
 * collector.collect(stock, {asOf,since,locale}) retrieves official content;
 * narrate receives only an allowlist. ledger.claim/finish provides distributed
 * idempotency and quotas. Nothing here bills a customer or logs private text.
 */
export function createReportService({
  collector,
  narrate,
  ledger,
  webContext = null,
  now = () => new Date()
}) {
  if (
    !collector?.collect ||
    typeof narrate !== 'function' ||
    !ledger?.claim ||
    !ledger?.finish ||
    !Number.isSafeInteger(ledger.maxCallMicroUsd) ||
    (webContext && typeof webContext.collect !== 'function')
  )
    fail('ERR_REPORT_CONFIG')
  const reservedCalls = ledger.reservedCalls || 2
  return async function generate(subject, raw) {
    const clock = now()
    const request = validateReportRequest(raw, clock)
    const claim = await ledger.claim(subject, request.requestId, request)
    if (claim.kind === 'replay') return claim.result
    const asOf = clock.toISOString()
    const periodStart = request.periodStart || new Date(clock.getTime() - 90 * DAY).toISOString()
    let pendingPeers = null
    let cost = 0,
      uncertain = false,
      attempted = false,
      exceeded = false
    const recordSearch = (usd) => {
      const charged = costOf({ costUsd: usd })
      cost += charged ?? ledger.maxCallMicroUsd
      if (charged > ledger.maxCallMicroUsd) {
        uncertain = true
        exceeded = true
      }
    }
    const onSource = (source, company) => {
      if (!webContext?.collectPeers || pendingPeers || !safeText(company, 100)) return
      // Do not spend on a title, a date-only boundary, or an unverified URL.
      try {
        checkEvidence(
          { sources: [source], facts: [], coverage: { status: 'ok', issues: [] } },
          request.stock,
          asOf,
          periodStart
        )
      } catch {
        return
      }
      pendingPeers = Promise.resolve()
        .then(() =>
          webContext.collectPeers({
            stock: request.stock,
            company,
            locale: request.locale,
            asOf
          })
        )
        .catch(() => ({ items: [], issues: ['peers'], charge: null }))
    }
    try {
      const collected = await collector.collect(request.stock, {
        asOf,
        since: periodStart,
        locale: request.locale,
        onSource
      })
      const evidence = checkEvidence(collected, request.stock, asOf, periodStart)
      const company = safeText(collected.company, 100) ? collected.company : request.stock.symbol
      const base = { schemaVersion: 3, asOf, periodStart, company, ...evidence }
      if (!evidence.sources.length) {
        if (pendingPeers) fail('ERR_REPORT_SOURCE')
        if (!['ok', 'no_new_filings'].includes(evidence.coverage.status))
          fail('ERR_REPORT_SOURCE_UNAVAILABLE')
        const result = { ...base, status: 'no_new_filings' }
        await ledger.finish(subject, request.requestId, claim.payloadHash, {
          state: 'done',
          generated: false,
          costMicroUsd: 0,
          result
        })
        return result
      }
      if (evidence.coverage.status === 'no_new_filings') fail('ERR_REPORT_SOURCE')
      let narrative
      let settle = async () => {}
      let web = null
      if (webContext) {
        const pending = Promise.resolve()
          .then(() =>
            webContext.collect({
              stock: request.stock,
              company,
              locale: request.locale,
              asOf,
              pendingPeers,
              finding: bridgeStatement(profitBridge(evidence.facts), request.locale)
            })
          )
          .catch(() => null)
        settle = async () => {
          const found = await pending
          web = found?.context || { news: [], peers: [], issues: ['news', 'peers'] }
          // A news/normalization failure must not discard a completed
          // peer charge or let a late search outlive settlement.
          const early = await pendingPeers
          pendingPeers = null
          const charges = found?.charges || Array(webContext.calls || 2).fill(null)
          if (!found?.charges && early) charges[1] = early.charge
          for (const usd of charges) recordSearch(usd)
          if (exceeded) fail('ERR_REPORT_COST_EXCEEDED')
        }
      }
      try {
        let feedback = null,
          previousDraft = null

        for (let i = 0; i < 2; i++) {
          attempted = true
          let response
          try {
            response = await narrate({
              company,
              locale: request.locale,
              memo: request.memo.text,
              sources: evidence.sources,
              financialSources: evidence.financialSources,
              facts: evidence.facts,
              comparison: evidence.comparison,
              feedback,
              previousDraft
            })
          } catch (error) {
            const charged = costOf(error?.usage)
            if (charged == null) uncertain = true
            else {
              cost += charged
              if (charged > ledger.maxCallMicroUsd) {
                uncertain = true
                exceeded = true
              }
            }
            // Resolving short citation IDs is also validation. Only a
            // completed, priced answer can consume the one retry.
            if (
              i === 0 &&
              charged != null &&
              !exceeded &&
              error?.message === 'ERR_REPORT_CITATION'
            ) {
              feedback = error.message
              continue
            }
            throw error
          }
          const charged = costOf(response?.usage)
          if (charged == null) {
            uncertain = true
            fail('ERR_REPORT_COST_UNKNOWN')
          }
          cost += charged
          if (charged > ledger.maxCallMicroUsd) {
            uncertain = true
            exceeded = true
            fail('ERR_REPORT_COST_EXCEEDED')
          }
          try {
            narrative = validateTrialNarrative(response.draft, {
              memo: request.memo.text,
              sources: evidence.sources,
              financialSources: evidence.financialSources,
              facts: evidence.facts,
              comparison: evidence.comparison
            })
            break
          } catch (error) {
            if (i === 1 || !/^ERR_REPORT_[A-Z_]+$/.test(error?.message || '')) throw error
            feedback = error.message
            if (['ERR_REPORT_ADVICE', 'ERR_REPORT_NUMBER'].includes(feedback))
              previousDraft = response.draft
          }
        }
        if (!narrative) fail('ERR_REPORT_OUTPUT')
      } finally {
        await settle()
      }
      const result = {
        ...base,
        status: 'generated_unbilled',
        narrative,
        ...(web ? { webContext: web } : {})
      }
      await ledger.finish(subject, request.requestId, claim.payloadHash, {
        state: 'done',
        generated: true,
        costMicroUsd: cost,
        result
      })
      return result
    } catch (error) {
      // Collection can still fail after a valid first document. Await and
      // settle that search exactly once, even if narration never started.
      if (pendingPeers) recordSearch((await pendingPeers)?.charge)
      // Unknown upstream charges retain the full reservation. A failed
      // final write also leaves the reservation in place; never make a second call.
      const reserved = ledger.maxCallMicroUsd * reservedCalls
      const held = exceeded
        ? Math.max(reserved + 1, cost)
        : uncertain
          ? Math.max(reserved, cost)
          : cost
      try {
        await ledger.finish(subject, request.requestId, claim.payloadHash, {
          state: uncertain ? 'unknown' : 'failed',
          generated: false,
          costMicroUsd: held
        })
      } catch {
        /* preserve the original error; running reservation remains */
      }
      if (exceeded) fail('ERR_REPORT_COST_EXCEEDED')
      if (!attempted && /^ERR_REPORT_[A-Z_]+$/.test(error?.message || '')) throw error
      if (uncertain) fail('ERR_REPORT_COST_UNKNOWN')
      fail('ERR_REPORT_GENERATION')
    }
  }
}
