// Collect only official, verified text and period-specific financial facts.
// No portfolio information or user memo is sent to a filing provider.
import { createOfficialFilingProvider } from './filings.js'
import { createDartCorpCodeResolver, createFilingTextProvider } from './filingText.js'
import { createOfficialSeriesProvider } from './officialSources.js'

const DAY = 86400000
const fail = (code = 'ERR_REPORT_SOURCE_UNAVAILABLE') => {
  throw new Error(code)
}
const normalize = (s) => s.normalize('NFKC').replace(/\s+/gu, ' ').trim()

// One contiguous, verbatim-normalized window is retained. Select a window with
// financial/business language instead of always taking the cover page. Quotes
// are matched against this exact text downstream.
export function selectFilingWindow(raw, limit = 30000) {
  if (typeof raw !== 'string' || !Number.isSafeInteger(limit) || limit < 1000 || limit > 30000)
    return fail()
  const s = normalize(raw)
  if (
    s.length < 16 ||
    /request rate threshold exceeded|access denied|forbidden 403/i.test(s.slice(0, 300))
  )
    return fail()
  if (s.length <= limit) return s
  const terms = [
    '매출',
    '영업이익',
    '사업부문',
    '위험',
    '수요',
    '공급',
    'revenue',
    'operating income',
    'risk factors',
    'demand',
    'segment'
  ]
  const lower = s.toLowerCase()
  // Score overlapping windows by term coverage, not repeated keywords.
  let bestStart = 0,
    bestScore = -1
  for (let start = 0; start < s.length; start += Math.floor(limit / 2)) {
    const window = lower.slice(start, start + limit)
    const score = terms.reduce((n, term) => n + Number(window.includes(term)), 0)
    if (score > bestScore) {
      bestStart = start
      bestScore = score
    }
    if (start + limit >= s.length) break
  }
  return s.slice(bestStart, bestStart + limit).trim()
}
const date = (s) => typeof s === 'string' && Number.isFinite(Date.parse(s))
const isPeriodic = (f) =>
  f.publisher === 'OpenDART'
    ? /(?:분기|반기|사업)보고서\s*\(\d{4}\.\d{2}\)/u.test(f.title)
    : /^10-[QK](?:\/A)?$/.test(f.form || '')
const unique = (a) => [...new Set(a)]
const safeIssue = (e) =>
  /^ERR_[A-Z_]+$/.test(e?.message || '') ? e.message : 'ERR_REPORT_SOURCE_UNAVAILABLE'

// Always include the newest filing, then the newest periodic report if it
// differs, then fill by recency. Selecting <=3 is not a complete review.
export function selectReportFilings(records) {
  const sorted = [...records].sort(
    (a, b) => b.publishedAt.localeCompare(a.publishedAt) || b.id.localeCompare(a.id)
  )
  const seen = new Set(),
    ordered = []
  for (const f of [sorted[0], sorted.find(isPeriodic), ...sorted]) {
    if (!f || seen.has(f.id)) continue
    seen.add(f.id)
    ordered.push(f)
    if (ordered.length === 3) break
  }
  return ordered
}

// At most six periodic filings, of which at most five may be additional
// metadata-only references. Their bodies are not fetched or sent as narrative
// evidence. Keep the latest amendment for each reporting period when known.
export function selectFinancialFilings(records, narrativeIds = new Set()) {
  const sorted = [...records]
    .filter(isPeriodic)
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || b.id.localeCompare(a.id))
  const seen = new Set(),
    selected = []
  let extra = 0
  for (const f of sorted) {
    const period =
      f.reportDate ||
      (f.publisher === 'OpenDART' &&
        f.title.match(/(?:분기|반기|사업)보고서\s*\((\d{4}\.\d{2})\)/u)?.[1]) ||
      f.id
    if (seen.has(period)) continue
    if (!narrativeIds.has(f.id) && extra === 5) continue
    seen.add(period)
    selected.push(f)
    if (!narrativeIds.has(f.id)) extra++
    if (selected.length === 6) break
  }
  return selected
}

const localDayStart = (ms, offset) => Math.floor((ms + offset) / DAY) * DAY - offset
const stamp = (ms) => new Date(ms).toISOString()
const sortedUnique = (records) => {
  const map = new Map()
  for (const f of records) {
    if (map.has(f.id) && map.get(f.id).url !== f.url) return fail()
    map.set(f.id, f)
  }
  return [...map.values()]
}

export function createReportEvidenceCollector({
  fetchJson,
  fetchImpl,
  dartApiKey,
  dartCorpMap = {},
  secUserAgent,
  secCikMap = {}
}) {
  if (typeof fetchJson !== 'function' || typeof fetchImpl !== 'function') return fail()
  // Never propagate raw fetch errors (DART URLs carry credentials).
  const boundedJson = async (url, options = {}) => {
    try {
      return await fetchJson(url, {
        ...options,
        redirect: 'error',
        signal: AbortSignal.timeout(20000)
      })
    } catch {
      return fail()
    }
  }
  const resolveDartCorpCode = createDartCorpCodeResolver({
    fetchImpl,
    fetchJson: boundedJson,
    dartApiKey,
    dartCorpMap
  })
  const documents = createFilingTextProvider({ fetchImpl, dartApiKey, secUserAgent })
  return {
    async collect(stock, { since, asOf, locale = 'ko' } = {}) {
      if (
        !date(since) ||
        !date(asOf) ||
        Date.parse(since) >= Date.parse(asOf) ||
        !['KR', 'US'].includes(stock?.market)
      )
        return fail()
      let resolvedMap = dartCorpMap
      if (stock.market === 'KR') {
        try {
          const code = await resolveDartCorpCode(stock.symbol)
          resolvedMap = { ...dartCorpMap, [stock.symbol]: code }
        } catch {
          return fail()
        }
      }
      const filings = createOfficialFilingProvider({
        fetchJson: boundedJson,
        dartApiKey,
        dartCorpMap: resolvedMap,
        secUserAgent
      })
      const series = createOfficialSeriesProvider({
        fetchJson: boundedJson,
        dartApiKey,
        dartCorpMap: resolvedMap,
        secUserAgent,
        secCikMap
      })
      const offset = stock.market === 'KR' ? 9 * 3600000 : 0
      const asMs = Date.parse(asOf),
        sinceMs = Date.parse(since)
      const startDay = localDayStart(sinceMs, offset)
      const windowCache = new Map()
      const getWindow = async (start, end) => {
        const key = start + ':' + end
        if (!windowCache.has(key)) {
          const promise = filings.collect(stock, { since: stamp(start), asOf: stamp(end) })
          windowCache.set(key, promise)
        }
        const rows = await windowCache.get(key)
        if (!Array.isArray(rows)) return fail()
        return rows.filter(
          (f) =>
            f.stockKeys?.includes(stock.key) &&
            date(f.publishedAt) &&
            Date.parse(f.publishedAt) >= start &&
            Date.parse(f.publishedAt) <= end
        )
      }
      // Scan backwards in bounded 180-day windows. Stop early only when the
      // latest three filings and the latest periodic filing are all known.
      // If no filing was found, the entire requested interval must be checked
      // before claiming "no new filings".
      let cursor = asMs,
        records = [],
        issues = [],
        reachedStart = false
      for (let i = 0; i < 12; i++) {
        const start = Math.max(startDay, localDayStart(cursor - 179 * DAY, offset))
        try {
          records.push(...(await getWindow(start, cursor)))
        } catch {
          if (!records.length) return fail()
          issues.push('ERR_REPORT_HISTORY_UNAVAILABLE')
          break
        }
        records = sortedUnique(records)
        if (start === startDay) {
          reachedStart = true
          break
        }
        if (records.length >= 3 && records.some(isPeriodic)) break
        cursor = start - 1
      }
      if (!reachedStart && !(records.length >= 3 && records.some(isPeriodic)) && !issues.length) {
        if (!records.length) return fail('ERR_REPORT_HISTORY_LIMIT')
        issues.push('ERR_REPORT_HISTORY_LIMIT')
      }
      if (!records.length)
        return {
          company: null,
          sources: [],
          financialSources: [],
          facts: [],
          coverage: { status: 'no_new_filings', issues: [] }
        }
      const chosen = selectReportFilings(records),
        sources = [],
        accepted = []
      if (chosen.some((f) => Date.parse(f.publishedAt) < sinceMs))
        issues.push('ERR_REPORT_DATE_PRECISION')
      for (const f of chosen) {
        let document
        // Retry only the same selected official document, never extra filings.
        for (let attempt = 0; attempt < 2 && !document; attempt++) {
          try {
            const doc = await documents.collect(f)
            if (doc.id !== f.id || doc.url !== f.url) return fail()
            document = { ...doc, precision: 'date', text: selectFilingWindow(doc.text) }
          } catch {
            /* one retry */
          }
        }
        if (!document) {
          issues.push('ERR_REPORT_FILING_TEXT')
          continue
        }
        sources.push(document)
        accepted.push(f)
      }
      if (!sources.length) return fail()
      let company = accepted.find((f) => typeof f.company === 'string')?.company || null
      let facts = [],
        financialSources = []
      // Historical financial-only references are metadata, not extra document
      // bodies. A failure never turns into a claim that no figures exist.
      let history = [...records.filter(isPeriodic)]
      cursor = asMs
      const earliest = localDayStart(asMs - 550 * DAY, offset)
      for (let i = 0; i < 4; i++) {
        const start = Math.max(earliest, localDayStart(cursor - 179 * DAY, offset))
        try {
          history.push(...(await getWindow(start, cursor)).filter(isPeriodic))
        } catch {
          issues.push('ERR_REPORT_FINANCIAL_HISTORY')
          break
        }
        history = sortedUnique(history)
        if (
          selectFinancialFilings(history, new Set(accepted.map((f) => f.id))).length >= 6 ||
          start === earliest
        )
          break
        cursor = start - 1
      }
      const selected = selectFinancialFilings(history, new Set(accepted.map((f) => f.id)))
      try {
        const result = await series.collect(stock, selected, { asOf, locale })
        facts = result.facts
        company ||= result.company || null
        issues.push(...result.issues)
      } catch (e) {
        issues.push(safeIssue(e))
      }
      const used = new Set(facts.flatMap((f) => f.sourceIds || [f.sourceId]))
      const narrative = new Set(sources.map((f) => f.id))
      financialSources = selected
        .filter((f) => used.has(f.id) && !narrative.has(f.id))
        .map(({ id, title, url, publishedAt }) => ({
          id,
          title,
          url,
          publishedAt,
          precision: 'date',
          role: 'financial'
        }))
      if (!facts.length) issues.push('ERR_REPORT_FINANCIALS_UNAVAILABLE')
      return {
        company,
        sources,
        financialSources,
        facts,
        coverage: { status: issues.length ? 'partial' : 'ok', issues: unique(issues) }
      }
    }
  }
}
