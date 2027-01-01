import { reuseOfficial, publicDigest } from './publicCache.js'
// Collect only official, verified text and period-specific financial facts.
// No portfolio information or user memo is sent to a filing provider.
import { createOfficialFilingProvider } from './filings.js'
import { createDartCorpCodeResolver, createFilingTextProvider } from './filingText.js'
import { createOfficialSeriesProvider } from './officialSources.js'
import { compareWording, selectPassages } from './filingInsight.js'
import { financialSnapshot } from './reportTrial.js'

const DAY = 86400000
const fail = (code = 'ERR_REPORT_SOURCE_UNAVAILABLE') => {
  throw new Error(code)
}
const normalize = (s) => s.normalize('NFKC').replace(/\s+/gu, ' ').trim()

// Keep the filing's most explanatory passages. Every passage is verbatim
// (normalized) text; quotes are matched against it downstream.
export function selectFilingWindow(raw, limit = 30000) {
  if (typeof raw !== 'string' || !Number.isSafeInteger(limit) || limit < 1000 || limit > 30000)
    return fail()
  const s = normalize(raw)
  if (
    s.length < 16 ||
    /request rate threshold exceeded|access denied|forbidden 403/i.test(s.slice(0, 300))
  )
    return fail()
  return selectPassages(s, limit)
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

// Compare like with like: annual with annual, interim with interim.
const isAnnual = (f) =>
  f.publisher === 'OpenDART' ? /사업보고서/u.test(f.title) : /^10-K/.test(f.form || '')
const periodOf = (f) =>
  f.reportDate || f.title.match(/\((\d{4}\.\d{2})\)/u)?.[1] || f.publishedAt.slice(0, 10)
export function selectPreviousFiling(current, records) {
  return (
    records
      .filter(
        (f) =>
          isPeriodic(f) &&
          isAnnual(f) === isAnnual(current) &&
          periodOf(f) < periodOf(current) &&
          f.publishedAt < current.publishedAt
      )
      .sort(
        (a, b) =>
          periodOf(b).localeCompare(periodOf(a)) || b.publishedAt.localeCompare(a.publishedAt)
      )[0] || null
  )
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

// Include the selected period, previous filing and correction IDs. UTC day
// matches the asOf cut-off used to validate the official quarterly facts.
async function evidenceFingerprint(stock, locale, asOf, chosen, history) {
  const metadata = (f) => [f.id, f.url, f.title, f.company, f.publishedAt, f.reportDate]
  return publicDigest([
    'evidence-v1',
    stock.key,
    locale,
    asOf.slice(0, 10),
    chosen.map(metadata),
    history.map(metadata)
  ])
}

// Bound a report's own network work, including the optional peer snapshots.
// Small JSON calls share four slots. At most two large filings are decoded at
// a time; a small notice need not wait for a whole batch of larger filings.
function limitTasks(size) {
  const queue = []
  return async (load) => {
    if (size > 0) size--
    else await new Promise((resolve) => queue.push(resolve))
    try {
      return await load()
    } finally {
      if (queue.length) queue.shift()()
      else size++
    }
  }
}

export function createReportEvidenceCollector({
  fetchJson,
  fetchImpl,
  dartApiKey,
  dartCorpMap = {},
  secUserAgent,
  cache = null,
  prepared = null,
  secCikMap = {}
}) {
  if (typeof fetchJson !== 'function' || typeof fetchImpl !== 'function') return fail()
  const jsonSlot = limitTasks(4)
  const fileSlot = limitTasks(2)
  // Never propagate raw fetch errors (DART URLs carry credentials).
  const boundedJson = async (url, options = {}) => {
    try {
      return await jsonSlot(() =>
        fetchJson(url, {
          ...options,
          redirect: 'error',
          signal: AbortSignal.timeout(20000)
        })
      )
    } catch {
      return fail()
    }
  }
  // A single report (including its peers) often asks for the same issuer
  // and SEC submissions more than once. Never retain failures across retries.
  const registry = new Map()
  let peerPeriod = null
  const registryJson = (url, options) => {
    const u = new URL(url)
    const key =
      u.origin === 'https://opendart.fss.or.kr' && u.pathname === '/api/company.json'
        ? 'company:' + u.searchParams.get('corp_code')
        : (u.origin === 'https://data.sec.gov' &&
              /^\/submissions\/CIK\d{10}\.json$/.test(u.pathname)) ||
            u.href === 'https://www.sec.gov/files/company_tickers_exchange.json'
          ? u.pathname
          : null
    if (!key) return boundedJson(url, options)
    if (!registry.has(key)) {
      const result = boundedJson(url, options).catch((err) => {
        registry.delete(key)
        throw err
      })
      registry.set(key, result)
    }
    return registry.get(key)
  }
  const resolveDartCorpCode = createDartCorpCodeResolver({
    cache,
    fetchImpl: (...args) => fileSlot(() => fetchImpl(...args)),
    fetchJson: registryJson,
    dartApiKey,
    dartCorpMap
  })
  const documents = createFilingTextProvider({ fetchImpl, dartApiKey, secUserAgent })
  // Always refresh the official filing list before reusing public data.
  // Separate text and financial entries so a failed period is never frozen.
  const reuse = (...args) => reuseOfficial(cache, ...args)
  const documentFor = (f) =>
    reuse(
      ['document', f.id, f.url, f.title, f.publishedAt],
      86400,
      () => fileSlot(() => documents.collect(f)),
      (d) => d?.id === f.id && d.url === f.url && typeof d.text === 'string' && d.text.length > 0
    )
  async function prepare(stock, since, asOf) {
    let resolvedMap = dartCorpMap
    let verified
    if (stock.market === 'KR') {
      // Query the public index alongside the issuer check for an operator
      // mapping. Never use the list, even an empty one, until both pass.
      const configured = dartCorpMap[stock.symbol]
      if (configured != null) {
        if (typeof configured !== 'string' || !/^\d{8}$/.test(configured)) return fail()
        verified = resolveDartCorpCode(stock.symbol).catch(() => null)
      } else {
        try {
          const code = await resolveDartCorpCode(stock.symbol)
          resolvedMap = { ...dartCorpMap, [stock.symbol]: code }
        } catch {
          return fail()
        }
      }
    }
    const filings = createOfficialFilingProvider({
      fetchJson: registryJson,
      dartApiKey,
      dartCorpMap: resolvedMap,
      secUserAgent
    })
    const provider = createOfficialSeriesProvider({
      fetchJson: registryJson,
      dartApiKey,
      dartCorpMap: resolvedMap,
      secUserAgent,
      secCikMap
    })
    const series = {
      collect: (ticker, filings, opts) =>
        reuse(
          [
            opts.snapshotOnly ? 'snapshot' : 'series',
            ticker.market,
            ticker.symbol,
            resolvedMap[ticker.symbol],
            secCikMap[ticker.symbol],
            opts.asOf.slice(0, 10),
            opts.locale,
            filings.map((f) => [f.id, f.title, f.url, f.publishedAt, f.reportDate])
          ],
          3600,
          () => provider.collect(ticker, filings, opts),
          (r) => Array.isArray(r?.facts) && r.facts.length > 0 && r.issues?.length === 0
        )
    }
    const offset = stock.market === 'KR' ? 9 * 3600000 : 0
    const asMs = Date.parse(asOf),
      sinceMs = Date.parse(since)
    const startDay = localDayStart(sinceMs, offset)
    const windowCache = new Map()
    const getWindow = async (start, end, periodicOnly = false) => {
      const key = [start, end, periodicOnly].join(':')
      if (!windowCache.has(key)) {
        const promise = filings.collect(stock, {
          since: stamp(start),
          asOf: stamp(end),
          periodicOnly
        })
        windowCache.set(key, promise)
      }
      const [rows, code] = await Promise.all([windowCache.get(key), verified])
      if (verified && code !== resolvedMap[stock.symbol]) return fail()
      if (!Array.isArray(rows)) return fail()
      return rows.filter(
        (f) =>
          f.stockKeys?.includes(stock.key) &&
          date(f.publishedAt) &&
          Date.parse(f.publishedAt) >= start &&
          Date.parse(f.publishedAt) <= end
      )
    }
    // With a verified corporation code OpenDART can answer the entire
    // 550-day periodic history in one paginated search. Start alongside the
    // general list. A failed filter request falls back to the bounded scan.
    const periodic =
      stock.market === 'KR'
        ? getWindow(localDayStart(asMs - 550 * DAY, offset), asMs, true)
            .then((rows) => rows.filter(isPeriodic))
            .catch(() => null)
        : null
    const prefetchPeer = async () => {
      const code = resolvedMap[stock.symbol]
      const verifiedCompany = await registry.get('company:' + code)
      if (verifiedCompany) provider.prefetchPeer(stock, peerPeriod, verifiedCompany)
    }
    return { asMs, sinceMs, offset, startDay, getWindow, series, periodic, prefetchPeer }
  }
  async function periodicHistory({ asMs, offset, getWindow, periodic }, known, narrativeIds) {
    const filtered = await periodic
    if (filtered) return { history: sortedUnique([...known, ...filtered]), failed: false }
    let history = [...known],
      cursor = asMs,
      failed = false
    const earliest = localDayStart(asMs - 550 * DAY, offset)
    for (let i = 0; i < 4; i++) {
      const start = Math.max(earliest, localDayStart(cursor - 179 * DAY, offset))
      try {
        history.push(...(await getWindow(start, cursor)).filter(isPeriodic))
      } catch {
        failed = true
        break
      }
      history = sortedUnique(history)
      if (selectFinancialFilings(history, narrativeIds).length >= 6 || start === earliest) break
      cursor = start - 1
    }
    return { history, failed }
  }
  return {
    resolveDartCorpCode,
    registryJson,
    // Verified growth and margin only, for comparing similar companies.
    async snapshot(stock, { asOf, locale = 'ko', freshSearch = false } = {}) {
      const ctx = await prepare(stock, stamp(Date.parse(asOf) - 90 * DAY), asOf)
      if (freshSearch && peerPeriod && stock.market === 'KR') await ctx.prefetchPeer()
      const { history } = await periodicHistory(ctx, [], new Set())
      const selected = selectFinancialFilings(history)
      if (!selected.length) return null
      const { facts } = await ctx.series.collect(stock, selected, {
        asOf,
        locale,
        snapshotOnly: true
      })
      return financialSnapshot(facts)
    },
    async collect(stock, { since, asOf, locale = 'ko', onSource } = {}) {
      if (
        !date(since) ||
        !date(asOf) ||
        Date.parse(since) >= Date.parse(asOf) ||
        !['KR', 'US'].includes(stock?.market)
      )
        return fail()
      registry.clear()
      peerPeriod = null
      const ctx = await prepare(stock, since, asOf)
      const { asMs, sinceMs, offset, startDay, getWindow, series } = ctx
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
          // For mapped Korean issuers split the first long date range into
          // disjoint calendar days. Both halves must return every page.
          if (
            i === 0 &&
            stock.market === 'KR' &&
            dartCorpMap[stock.symbol] &&
            cursor - start >= 60 * DAY
          ) {
            const mid = localDayStart((start + cursor) / 2, offset)
            const [recent, older] = await Promise.all([
              getWindow(mid, cursor),
              getWindow(start, mid - 1)
            ])
            records.push(...recent, ...older)
          } else records.push(...(await getWindow(start, cursor)))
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
        accepted = [],
        fullText = new Map()
      if (chosen.some((f) => Date.parse(f.publishedAt) < sinceMs))
        issues.push('ERR_REPORT_DATE_PRECISION')
      const fromHistory = (list) =>
        periodicHistory(ctx, records.filter(isPeriodic), new Set(list.map((f) => f.id)))
      // A prepared report contains only official evidence. Never bypass fresh
      // filing selection, correction checks or the service's evidence validator.
      const historyTask = fromHistory(chosen).catch(() => null)
      let fingerprint
      if (prepared?.accepts(stock.key, locale) && !issues.length) {
        const past = await historyTask
        if (!past) return fail()
        if (!past.failed) {
          fingerprint = await evidenceFingerprint(stock, locale, asOf, chosen, past.history)
          if (prepared.read) {
            const cached = await prepared.read(stock.key, fingerprint, asMs).catch(() => null)
            if (
              cached?.coverage?.status === 'ok' &&
              cached.sources?.length === chosen.length &&
              chosen.every(
                (f, i) => f.id === cached.sources[i]?.id && f.url === cached.sources[i].url
              )
            )
              return cached
          }
        }
      }
      peerPeriod = chosen.find(isPeriodic) || null
      const loadDocument = async (f) => {
        let document
        // Retry only the same selected official document, never extra filings.
        for (let attempt = 0; attempt < 2 && !document; attempt++) {
          try {
            const doc = await documentFor(f)
            if (doc.id !== f.id || doc.url !== f.url) return false
            document = { ...doc, precision: 'date', text: selectFilingWindow(doc.text) }
            fullText.set(f.id, doc.text)
          } catch {
            /* one retry */
          }
        }
        if (document && Date.parse(document.publishedAt) >= sinceMs) onSource?.(document, f.company)
        return document
      }
      const financials = (selected) =>
        series
          .collect(stock, selected, { asOf, locale })
          .catch((error) => ({ facts: [], issues: [safeIssue(error)] }))
      // Once the list is known, financial queries and the previous period do
      // not depend on the text of the current disclosures.
      const docsTask = Promise.all(chosen.map(loadDocument))
      const past = await historyTask
      if (!past) {
        await docsTask
        return fail()
      }
      const selection = (list) =>
        selectFinancialFilings(past.history, new Set(list.map((f) => f.id)))
      const planned = selection(chosen)
      const seriesTask = financials(planned)
      const latest = chosen.find(isPeriodic)
      const previous = latest && selectPreviousFiling(latest, past.history)
      const previousTask =
        previous && !chosen.some((f) => f.id === previous.id)
          ? documentFor(previous).catch(() => null)
          : null
      const [docs, initial, prior] = await Promise.all([docsTask, seriesTask, previousTask])
      for (const [i, f] of chosen.entries()) {
        const document = docs[i]
        if (document === false) return fail()
        if (!document) {
          issues.push('ERR_REPORT_FILING_TEXT')
          continue
        }
        sources.push(document)
        accepted.push(f)
      }
      if (!sources.length) return fail()
      if (past.failed) issues.push('ERR_REPORT_FINANCIAL_HISTORY')
      // A failed document can change the number of allowed financial-only
      // references. Reapply the original selection to the accepted set.
      const selected = selection(accepted)
      const result =
        planned.length === selected.length && planned.every((f, i) => f.id === selected[i].id)
          ? initial
          : await financials(selected)
      const company =
        accepted.find((f) => typeof f.company === 'string')?.company || result.company || null
      const facts = result.facts
      issues.push(...result.issues)
      let comparison = null
      const current = accepted.find(isPeriodic)
      const compareTo = current && selectPreviousFiling(current, past.history)
      if (compareTo) {
        const { id, title, url, publishedAt } = compareTo
        comparison = {
          status: 'unavailable',
          currentId: current.id,
          previous: { id, title, url, publishedAt },
          changes: []
        }
        try {
          const text =
            fullText.get(id) ||
            (id === previous?.id ? prior?.text : (await documentFor(compareTo)).text)
          if (text) {
            comparison.changes = compareWording(fullText.get(current.id), text)
            comparison.status = 'ok'
          }
        } catch {
          /* status stays unavailable */
        }
      }
      const used = new Set(facts.flatMap((f) => f.sourceIds || [f.sourceId]))
      const narrative = new Set(sources.map((f) => f.id))
      const financialSources = selected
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
      const evidence = {
        company,
        sources,
        financialSources,
        facts,
        ...(comparison ? { comparison } : {}),
        coverage: { status: issues.length ? 'partial' : 'ok', issues: unique(issues) }
      }
      if (prepared?.write && fingerprint && !issues.length && comparison?.status !== 'unavailable')
        await prepared.write(stock.key, fingerprint, asMs, evidence)
      return evidence
    }
  }
}
