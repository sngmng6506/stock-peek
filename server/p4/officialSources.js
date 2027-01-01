// Read-only financial facts from official filing APIs. Callers must pass an
// explicit period and a cutoff; no current-period or currency conversion guesses.
const DART = 'https://opendart.fss.or.kr/api/fnlttSinglAcntAll.json'
const SEC = 'https://data.sec.gov/api/xbrl/companyfacts/CIK'

const DART_TAGS = Object.freeze({
  revenue: ['ifrs-full_Revenue', 'ifrs-full_RevenueFromContractsWithCustomers'],
  operatingIncome: ['dart_OperatingIncomeLoss'],
  netIncome: ['ifrs-full_ProfitLoss'],
  assets: ['ifrs-full_Assets'],
  liabilities: ['ifrs-full_Liabilities'],
  equity: ['ifrs-full_Equity'],
  operatingCashFlow: ['ifrs-full_CashFlowsFromUsedInOperatingActivities']
})
const SEC_TAGS = Object.freeze({
  revenue: ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'SalesRevenueNet'],
  operatingIncome: ['OperatingIncomeLoss'],
  netIncome: ['NetIncomeLoss'],
  assets: ['Assets'],
  liabilities: ['Liabilities'],
  equity: ['StockholdersEquity'],
  operatingCashFlow: ['NetCashProvidedByUsedInOperatingActivities']
})
const BALANCE = new Set(['assets', 'liabilities', 'equity'])
const REPORT_CODES = new Set(['11011', '11012', '11013', '11014'])
const fail = (code) => {
  throw new Error(code)
}
const dateValid = (s) => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(s + 'T00:00:00Z')
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s
}
function cutoffCheck(s) {
  if (!dateValid(s)) fail('ERR_FACTS_CUTOFF')
}
function stockCheck(stock, market) {
  if (
    !stock ||
    stock.market !== market ||
    typeof stock.symbol !== 'string' ||
    !/^[A-Z0-9.&-]{1,20}$/.test(stock.symbol) ||
    stock.key !== market + ':' + stock.symbol
  )
    fail('ERR_FACTS_STOCK')
}
function amount(raw) {
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw)) return null
    return raw
  }
  if (typeof raw !== 'string') return null
  const s = raw.trim()
  // Reject ambiguous grouping, decimals and values outside safe integer precision.
  if (!/^(?:-?\d+|-?\d{1,3}(?:,\d{3})+|\(\d{1,3}(?:,\d{3})+\))$/.test(s)) return null
  const n = Number(s.replaceAll(',', '').replace(/^\((.*)\)$/, '-$1'))
  return Number.isSafeInteger(n) ? n : null
}
function oneFact(rows, metric) {
  if (!rows.length) return null
  // Duplicate account variants are not assumed equivalent if values differ.
  const values = new Set(rows.map((r) => r.value))
  if (values.size !== 1) return null
  return { metric, ...rows[0] }
}
function sortFacts(facts) {
  return facts.filter(Boolean).sort((a, b) => a.metric.localeCompare(b.metric))
}

// availableBefore is an EXCLUSIVE calendar date. This intentionally excludes
// same-day filings when the official API supplies dates but no reliable times.
export function parseDartFinancials(payload, options) {
  const { stock, corpCode, year, reportCode, statement, availableBefore } = options || {}
  stockCheck(stock, 'KR')
  cutoffCheck(availableBefore)
  if (
    typeof corpCode !== 'string' ||
    !/^\d{8}$/.test(corpCode) ||
    !/^\d{4}$/.test(String(year)) ||
    Number(year) < 2015 ||
    !REPORT_CODES.has(reportCode) ||
    !['CFS', 'OFS'].includes(statement)
  )
    fail('ERR_DART_FACTS_OPTIONS')
  if (payload?.status === '013') return []
  if (payload?.status !== '000' || !Array.isArray(payload.list)) fail('ERR_DART_FACTS_RESPONSE')
  const grouped = new Map()
  for (const row of payload.list) {
    const receipt = row?.rcept_no
    if (
      row?.corp_code !== corpCode ||
      String(row.bsns_year) !== String(year) ||
      row.reprt_code !== reportCode ||
      (row.fs_div && row.fs_div !== statement) ||
      typeof receipt !== 'string' ||
      !/^\d{14}$/.test(receipt)
    )
      continue
    const filed = receipt.slice(0, 4) + '-' + receipt.slice(4, 6) + '-' + receipt.slice(6, 8)
    if (!dateValid(filed) || filed >= availableBefore) continue
    const value = amount(row.thstrm_amount)
    const currency = row.currency
    if (value === null || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) continue
    for (const [metric, tags] of Object.entries(DART_TAGS)) {
      const expected = BALANCE.has(metric)
        ? ['BS']
        : metric === 'operatingCashFlow'
          ? ['CF']
          : ['IS', 'CIS']
      if (!tags.includes(row.account_id) || !expected.includes(row.sj_div)) continue
      const fact = {
        value,
        currency,
        year: String(year),
        reportCode,
        statement,
        periodKind: BALANCE.has(metric) ? 'instant' : 'reported-current-term',
        filed,
        accession: receipt,
        tag: row.account_id,
        sourceUrl: 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=' + receipt,
        source: 'OpenDART',
        stockKey: stock.key
      }
      if (!grouped.has(metric)) grouped.set(metric, [])
      grouped.get(metric).push(fact)
    }
  }
  const facts = []
  for (const [metric, rows] of grouped) {
    // Different receipts or currencies may be amendments or mixed units. Do
    // not silently pick a value from a response that is internally ambiguous.
    if (new Set(rows.map((r) => r.accession + ':' + r.currency)).size !== 1) continue
    facts.push(oneFact(rows, metric))
  }
  return sortFacts(facts)
}

export function parseSecFinancials(payload, options) {
  const { stock, cik, periodEnd, periodStart, availableBefore, currency = 'USD' } = options || {}
  stockCheck(stock, 'US')
  cutoffCheck(availableBefore)
  if (
    typeof cik !== 'string' ||
    !/^\d{10}$/.test(cik) ||
    Number(cik) === 0 ||
    !dateValid(periodEnd) ||
    !dateValid(periodStart) ||
    periodStart > periodEnd ||
    !/^[A-Z]{3}$/.test(currency)
  )
    fail('ERR_SEC_FACTS_OPTIONS')
  if (!payload || Number(payload.cik) !== Number(cik) || !payload.facts)
    fail('ERR_SEC_FACTS_RESPONSE')
  const facts = []
  for (const [metric, tags] of Object.entries(SEC_TAGS)) {
    const candidates = []
    for (const taxonomy of ['us-gaap', 'ifrs-full']) {
      // SEC_TAGS are US GAAP labels; IFRS mappings must be explicit, not guessed.
      if (taxonomy !== 'us-gaap') continue
      for (const tag of tags) {
        const entries = payload.facts?.[taxonomy]?.[tag]?.units?.[currency]
        if (!Array.isArray(entries)) continue
        for (const entry of entries) {
          if (
            !entry ||
            entry.end !== periodEnd ||
            !dateValid(entry.filed) ||
            entry.filed >= availableBefore ||
            !['10-K', '10-Q', '10-K/A', '10-Q/A'].includes(entry.form) ||
            typeof entry.accn !== 'string' ||
            !/^\d{10}-\d{2}-\d{6}$/.test(entry.accn) ||
            (BALANCE.has(metric) ? entry.start != null : entry.start !== periodStart)
          )
            continue
          const value = amount(entry.val)
          if (value === null) continue
          candidates.push({
            value,
            currency,
            periodEnd,
            periodStart: BALANCE.has(metric) ? null : periodStart,
            periodKind: BALANCE.has(metric) ? 'instant' : 'duration',
            filed: entry.filed,
            accession: entry.accn,
            tag,
            taxonomy,
            source: 'SEC EDGAR',
            stockKey: stock.key,
            sourceUrl: SEC + cik + '.json'
          })
        }
      }
    }
    if (!candidates.length) continue
    // Restatements can revise the same period. Use only the latest available
    // filing date, and omit the metric if same-date facts disagree.
    const latest = candidates.reduce((max, row) => (row.filed > max ? row.filed : max), '')
    const sameDate = candidates.filter((row) => row.filed === latest)
    facts.push(oneFact(sameDate, metric))
  }
  return sortFacts(facts)
}

export function createOfficialContentProvider({
  fetchJson,
  dartApiKey,
  dartCorpMap = {},
  secUserAgent,
  secCikMap = {}
}) {
  if (typeof fetchJson !== 'function') fail('ERR_FACTS_FETCH')
  async function collectFinancials(stock, options) {
    const { availableBefore } = options || {}
    cutoffCheck(availableBefore)
    if (stock?.market === 'KR') {
      stockCheck(stock, 'KR')
      const { year, reportCode, statement } = options
      const corpCode = dartCorpMap[stock.symbol]
      if (typeof dartApiKey !== 'string' || !dartApiKey.trim()) fail('ERR_DART_KEY')
      if (
        typeof corpCode !== 'string' ||
        !/^\d{8}$/.test(corpCode) ||
        !/^\d{4}$/.test(String(year)) ||
        Number(year) < 2015 ||
        !REPORT_CODES.has(reportCode) ||
        !['CFS', 'OFS'].includes(statement)
      )
        fail('ERR_DART_FACTS_OPTIONS')
      const url = new URL(DART)
      for (const [key, val] of Object.entries({
        crtfc_key: dartApiKey,
        corp_code: corpCode,
        bsns_year: String(year),
        reprt_code: reportCode,
        fs_div: statement
      }))
        url.searchParams.set(key, val)
      let payload
      try {
        payload = await fetchJson(url.toString(), { redirect: 'error' })
      } catch {
        fail('ERR_DART_FACTS_FETCH')
      }
      return parseDartFinancials(payload, { ...options, stock, corpCode })
    }
    if (stock?.market === 'US') {
      stockCheck(stock, 'US')
      const cik = secCikMap[stock.symbol]
      if (typeof cik !== 'string' || !/^\d{10}$/.test(cik) || Number(cik) === 0)
        fail('ERR_SEC_FACTS_MAPPING')
      if (typeof secUserAgent !== 'string' || !secUserAgent.includes('@'))
        fail('ERR_SEC_USER_AGENT')
      if (
        !dateValid(options.periodEnd) ||
        !dateValid(options.periodStart) ||
        options.periodStart > options.periodEnd ||
        !/^[A-Z]{3}$/.test(options.currency ?? 'USD')
      )
        fail('ERR_SEC_FACTS_OPTIONS')
      let payload
      try {
        payload = await fetchJson(SEC + cik + '.json', {
          redirect: 'error',
          headers: { 'User-Agent': secUserAgent, Accept: 'application/json' }
        })
      } catch {
        fail('ERR_SEC_FACTS_FETCH')
      }
      return parseSecFinancials(payload, { ...options, stock, cik })
    }
    fail('ERR_FACTS_STOCK')
  }
  return { collectFinancials }
}

// Only use standalone three-month income-statement amounts for a quarterly
// chart. The official OpenDART API specifies thstrm_amount and
// frmtrm_q_amount as three-month values for quarterly/semiannual IS/CIS;
// thstrm_add_amount and frmtrm_add_amount are cumulative and NEVER used here.
// https://opendart.fss.or.kr/guide/detail.do?apiGrpCd=DS003&apiId=2019020
const METRICS = ['revenue', 'operatingIncome']
const LABELS = {
  ko: { revenue: '매출액', operatingIncome: '영업이익' },
  en: { revenue: 'Revenue', operatingIncome: 'Operating income' },
  ja: { revenue: '売上高', operatingIncome: '営業利益' },
  ar: { revenue: 'الإيرادات', operatingIncome: 'الربح التشغيلي' }
}
const DAY = 86400000
const dateString = (d) => d.toISOString().slice(0, 10)
function quarterTitle(f) {
  if (f?.publisher !== 'OpenDART') return null
  const m = /(분기보고서|반기보고서|사업보고서)\s*\((\d{4})\.(\d{2})\)/u.exec(f.title)
  if (!m) return null
  const year = Number(m[2]),
    month = Number(m[3])
  const reportCode =
    month === 3 && m[1] === '분기보고서'
      ? '11013'
      : month === 6 && m[1] === '반기보고서'
        ? '11012'
        : month === 9 && m[1] === '분기보고서'
          ? '11014'
          : month === 12 && m[1] === '사업보고서'
            ? '11011'
            : null
  if (!reportCode || year < 2015 || year > 9998) return null
  return { year, month, reportCode }
}
function quarterDates(year, month) {
  // Called only after a December fiscal-year end and the report's stated
  // period have been verified. These are calendar-aligned three-month periods.
  return {
    start: dateString(new Date(Date.UTC(year, month - 3, 1))),
    end: dateString(new Date(Date.UTC(year, month, 0)))
  }
}
function toFact(metric, value, unit, sourceId, start, end, scope, locale) {
  return {
    id: metric + ':' + end,
    metric,
    label: (LABELS[locale] || LABELS.ko)[metric],
    period: end,
    value,
    unit,
    sourceId,
    basis: 'quarter',
    start,
    end,
    scope
  }
}

// The requested filing, issuer, report code and scope must match the row.
// Previous-year values come only from the explicit three-month comparison
// field of that *same* filing; annual totals are never relabelled Q4.
export function parseDartQuarterSeries(
  payload,
  { stock, corpCode, filing, statement, fiscalMonth, asOf, locale = 'ko' }
) {
  stockCheck(stock, 'KR')
  const info = quarterTitle(filing)
  if (fiscalMonth !== '12' || !info || info.month === 12 || !['CFS', 'OFS'].includes(statement))
    return []
  if (payload?.status === '013') return []
  if (payload?.status !== '000' || !Array.isArray(payload.list)) fail('ERR_DART_FACTS_RESPONSE')
  const labels = []
  for (const row of payload.list) {
    if (
      row?.corp_code !== corpCode ||
      String(row.bsns_year) !== String(info.year) ||
      row.reprt_code !== info.reportCode ||
      row.rcept_no !== filing.accession ||
      (row.fs_div && row.fs_div !== statement) ||
      !['IS', 'CIS'].includes(row.sj_div) ||
      !/^[A-Z]{3}$/.test(row.currency || '')
    )
      continue
    if (!/^\d{14}$/.test(row.rcept_no || '')) continue
    const filed =
      row.rcept_no.slice(0, 4) + '-' + row.rcept_no.slice(4, 6) + '-' + row.rcept_no.slice(6, 8)
    if (!dateValid(filed) || !dateValid(asOf.slice(0, 10)) || filed > asOf.slice(0, 10)) continue
    for (const metric of METRICS) {
      if (!DART_TAGS[metric].includes(row.account_id)) continue
      for (const [year, raw] of [
        [info.year, row.thstrm_amount],
        [info.year - 1, row.frmtrm_q_amount]
      ]) {
        const value = amount(raw)
        if (value === null) continue
        const { start, end } = quarterDates(year, info.month)
        if (end > filed) continue
        labels.push(toFact(metric, value, row.currency, filing.id, start, end, statement, locale))
      }
    }
  }
  // Ambiguous aliases, duplicated rows with different units or contradictory
  // values are not silently resolved.
  const groups = new Map()
  for (const f of labels) {
    if (!groups.has(f.id)) groups.set(f.id, [])
    groups.get(f.id).push(f)
  }
  return [...groups.values()]
    .filter((rows) => new Set(rows.map((r) => r.value + ':' + r.unit)).size === 1)
    .map((rows) => rows[0])
}

// Annual and nine-month figures are intermediate values, never quarter bars.
// A fourth quarter may be derived only when both explicitly reported
// consolidated (or both separate) values for the same fiscal year are present.
export function parseDartFlowComponents(
  payload,
  { stock, corpCode, filing, statement, fiscalMonth, asOf }
) {
  stockCheck(stock, 'KR')
  const info = quarterTitle(filing)
  if (
    fiscalMonth !== '12' ||
    !info ||
    ![9, 12].includes(info.month) ||
    !['CFS', 'OFS'].includes(statement)
  )
    return []
  if (payload?.status === '013') return []
  if (payload?.status !== '000' || !Array.isArray(payload.list)) fail('ERR_DART_FACTS_RESPONSE')
  const rows = []
  for (const row of payload.list) {
    if (
      row?.corp_code !== corpCode ||
      String(row.bsns_year) !== String(info.year) ||
      row.reprt_code !== info.reportCode ||
      row.rcept_no !== filing.accession ||
      (row.fs_div && row.fs_div !== statement) ||
      !['IS', 'CIS'].includes(row.sj_div) ||
      !/^[A-Z]{3}$/.test(row.currency || '')
    )
      continue
    if (!/^\d{14}$/.test(row.rcept_no || '')) continue
    const filed =
      row.rcept_no.slice(0, 4) + '-' + row.rcept_no.slice(4, 6) + '-' + row.rcept_no.slice(6, 8)
    if (!dateValid(filed) || filed > asOf.slice(0, 10)) continue
    const reportEnd = dateString(new Date(Date.UTC(info.year, info.month, 0)))
    if (filed < reportEnd) continue
    for (const metric of METRICS) {
      if (!DART_TAGS[metric].includes(row.account_id)) continue
      const fields =
        info.month === 12
          ? [
              ['annual', row.thstrm_amount, info.year],
              ['annual', row.frmtrm_amount, info.year - 1]
            ]
          : [
              ['nine', row.thstrm_add_amount, info.year],
              ['nine', row.frmtrm_add_amount, info.year - 1]
            ]
      for (const [kind, raw, year] of fields) {
        const value = amount(raw)
        if (value !== null && year >= 2015 && year <= info.year)
          rows.push({
            metric,
            value,
            unit: row.currency,
            scope: statement,
            year,
            kind,
            sourceId: filing.id,
            filed
          })
      }
    }
  }
  return rows
}
function deriveDartQ4(components, locale) {
  const groups = new Map()
  for (const c of components) {
    const key = [c.metric, c.year, c.kind, c.unit, c.scope].join(':')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(c)
  }
  const facts = []
  for (const rows of groups.values()) {
    const c = rows[0]
    if (c.kind !== 'annual' || new Set(rows.map((x) => x.value)).size !== 1) continue
    const nine = groups.get([c.metric, c.year, 'nine', c.unit, c.scope].join(':'))
    if (!nine || new Set(nine.map((x) => x.value)).size !== 1) continue
    const n = [...nine].sort((a, b) => b.filed.localeCompare(a.filed))[0]
    if (n.filed > c.filed || n.sourceId === c.sourceId) continue
    const value = c.value - n.value
    if (!Number.isSafeInteger(value)) continue
    const { start, end } = quarterDates(c.year, 12)
    const f = toFact(c.metric, value, c.unit, c.sourceId, start, end, c.scope, locale)
    f.sourceIds = [c.sourceId, n.sourceId]
    facts.push(f)
  }
  return facts
}

function secFilingCik(f) {
  if (f?.publisher !== 'U.S. SEC EDGAR' || !/^sec:\d{10}-\d{2}-\d{6}$/.test(f.id || '')) return null
  let u
  try {
    u = new URL(f.url)
  } catch {
    return null
  }
  const m = u.pathname.match(
    /^\/Archives\/edgar\/data\/(\d{1,10})\/(\d{18})\/[A-Za-z0-9][A-Za-z0-9._-]*\.(?:htm|html|txt)$/i
  )
  if (
    u.protocol !== 'https:' ||
    u.hostname !== 'www.sec.gov' ||
    u.port ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    !m ||
    m[2] !== f.accession?.replaceAll('-', '') ||
    f.id !== 'sec:' + f.accession ||
    !Number(m[1])
  )
    return null
  return String(Number(m[1])).padStart(10, '0')
}

// SEC companyfacts describes entity-wide XBRL facts, not segment dimensions.
// Require an exact duration and a selected, publicly available filing's
// accession. Never reinterpret six/nine/twelve-month values as quarters.
export function parseSecQuarterSeries(payload, { stock, cik, filings, asOf, locale = 'ko' }) {
  stockCheck(stock, 'US')
  if (
    !/^\d{10}$/.test(cik || '') ||
    Number(cik) !== Number(payload?.cik) ||
    !payload?.facts ||
    !dateValid(asOf?.slice(0, 10))
  )
    fail('ERR_SEC_FACTS_RESPONSE')
  const selected = new Map()
  for (const f of filings || []) {
    if (secFilingCik(f) === cik && /^10-[QK](?:\/A)?$/.test(f.form || ''))
      selected.set(f.accession, f)
  }
  const candidates = new Map(),
    flows = []
  for (const metric of METRICS) {
    for (const tag of SEC_TAGS[metric]) {
      const entries = payload.facts['us-gaap']?.[tag]?.units?.USD
      if (!Array.isArray(entries)) continue
      if (entries.length > 200000) fail('ERR_SEC_FACTS_RESPONSE')
      for (const row of entries) {
        const filing = selected.get(row?.accn)
        if (
          !filing ||
          row.form !== filing.form ||
          !dateValid(row.start) ||
          !dateValid(row.end) ||
          !dateValid(row.filed) ||
          row.filed > asOf.slice(0, 10) ||
          row.filed !== filing.publishedAt.slice(0, 10) ||
          row.end > row.filed
        )
          continue
        const days = (Date.parse(row.end) - Date.parse(row.start)) / DAY
        const value = amount(row.val)
        if (value === null) continue
        if (days >= 74 && days <= 100) {
          const fact = toFact(
            metric,
            value,
            'USD',
            filing.id,
            row.start,
            row.end,
            'consolidated',
            locale
          )
          if (!candidates.has(fact.id)) candidates.set(fact.id, [])
          candidates.get(fact.id).push({ fact, filed: row.filed })
        } else if (
          (days >= 330 && days <= 380 && /^10-K(?:\/A)?$/.test(row.form)) ||
          (days >= 240 && days <= 290 && /^10-Q(?:\/A)?$/.test(row.form))
        ) {
          flows.push({
            metric,
            tag,
            value,
            start: row.start,
            end: row.end,
            filed: row.filed,
            sourceId: filing.id,
            kind: days >= 330 ? 'annual' : 'nine'
          })
        }
      }
    }
  }
  // Match the exact fiscal-year start and XBRL tag, then require a remaining
  // 75–101-day interval. A later restatement is not paired with an older FY.
  for (const annual of flows.filter((x) => x.kind === 'annual')) {
    const nines = flows.filter(
      (x) =>
        x.kind === 'nine' &&
        x.metric === annual.metric &&
        x.tag === annual.tag &&
        x.start === annual.start &&
        x.filed <= annual.filed &&
        (Date.parse(annual.end) - Date.parse(x.end)) / DAY >= 74 &&
        (Date.parse(annual.end) - Date.parse(x.end)) / DAY <= 100
    )
    if (!nines.length) continue
    const latest = nines.reduce((a, b) => (a.filed > b.filed ? a : b))
    if (
      nines.some(
        (x) => x.filed === latest.filed && (x.value !== latest.value || x.end !== latest.end)
      )
    )
      continue
    const value = annual.value - latest.value
    if (!Number.isSafeInteger(value)) continue
    const start = dateString(new Date(Date.parse(latest.end) + DAY))
    const fact = toFact(
      annual.metric,
      value,
      'USD',
      annual.sourceId,
      start,
      annual.end,
      'consolidated',
      locale
    )
    fact.sourceIds = [annual.sourceId, latest.sourceId]
    if (!candidates.has(fact.id)) candidates.set(fact.id, [])
    candidates.get(fact.id).push({ fact, filed: annual.filed })
  }
  const facts = []
  for (const rows of candidates.values()) {
    const latest = rows.reduce((max, r) => (r.filed > max ? r.filed : max), '')
    const current = rows.filter((r) => r.filed === latest)
    if (new Set(current.map((r) => [r.fact.value, r.fact.start, r.fact.end].join(':'))).size === 1)
      facts.push(current[0].fact)
  }
  return facts
}

function limitQuarterFacts(rows) {
  // One scope/currency per metric; if inconsistent, omit that whole series.
  const out = []
  for (const metric of METRICS) {
    const group = rows.filter((f) => f.id.startsWith(metric + ':'))
    if (new Set(group.map((f) => f.unit + ':' + f.scope)).size > 1) continue
    const byEnd = new Map()
    for (const f of group) {
      if (!byEnd.has(f.end)) byEnd.set(f.end, [])
      byEnd.get(f.end).push(f)
    }
    const unique = [...byEnd.values()]
      .filter((xs) => new Set(xs.map((f) => [f.value, f.start, f.end].join(':'))).size === 1)
      .map((xs) => xs[0])
      .sort((a, b) => a.end.localeCompare(b.end))
      .slice(-5)
    out.push(...unique)
  }
  return out.sort((a, b) => a.end.localeCompare(b.end) || a.id.localeCompare(b.id))
}

export function createOfficialSeriesProvider({
  fetchJson,
  dartApiKey,
  dartCorpMap = {},
  secUserAgent,
  secCikMap = {}
}) {
  if (typeof fetchJson !== 'function') fail('ERR_FACTS_FETCH')
  const get = async (url, options = {}) => {
    // Retries are confined to the same endpoint and never expose secrets.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await fetchJson(url, { ...options, redirect: 'error' })
      } catch {
        /* retry */
      }
    }
    return fail('ERR_FACTS_FETCH')
  }
  // The primary issuer's quarter is only a scheduling hint. Consume a
  // response only under the peer's own verified issuer, period, statement
  // and receipt. A different calendar follows the usual queries.
  const pending = new Map()
  const statementKey = (corp, info, scope) => [corp, info.year, info.reportCode, scope].join(':')
  function statementData(corpCode, info, statement) {
    const url = new URL(DART)
    for (const [k, v] of Object.entries({
      crtfc_key: dartApiKey,
      corp_code: corpCode,
      bsns_year: String(info.year),
      reprt_code: info.reportCode,
      fs_div: statement
    }))
      url.searchParams.set(k, v)
    return get(url.href)
  }
  return {
    prefetchPeer(stock, hint, company) {
      const info = quarterTitle(hint)
      const corp = dartCorpMap[stock.symbol]
      if (
        stock.market !== 'KR' ||
        !info ||
        info.month === 12 ||
        info.year <= 2015 ||
        !/^\d{8}$/.test(corp || '') ||
        !dartApiKey ||
        company?.status !== '000' ||
        company.stock_code !== stock.symbol ||
        company.acc_mt !== '12'
      )
        return
      for (const year of [info.year, info.year - 1]) {
        const period = { ...info, year }
        const key = statementKey(corp, period, 'CFS')
        pending.set(
          key,
          statementData(corp, period, 'CFS').catch(() => null)
        )
      }
    },
    async collect(stock, filings, { asOf, locale = 'ko', snapshotOnly = false } = {}) {
      if (!Array.isArray(filings) || filings.length > 6 || !dateValid(asOf?.slice(0, 10)))
        fail('ERR_FACTS_OPTIONS')
      if (stock?.market === 'US') {
        stockCheck(stock, 'US')
        if (typeof secUserAgent !== 'string' || !secUserAgent.includes('@'))
          fail('ERR_SEC_USER_AGENT')
        const periodic = filings.filter((f) => /^10-[QK](?:\/A)?$/.test(f.form || ''))
        if (!periodic.length)
          return { facts: [], issues: ['ERR_SEC_NO_PERIODIC_FILING'], company: null }
        const ciks = [...new Set(periodic.map(secFilingCik))]
        if (ciks.length !== 1 || !ciks[0]) fail('ERR_SEC_FACTS_MAPPING')
        const cik = ciks[0]
        if (secCikMap[stock.symbol] && secCikMap[stock.symbol] !== cik)
          fail('ERR_SEC_FACTS_MAPPING')
        const payload = await get(SEC + cik + '.json', {
          headers: { 'User-Agent': secUserAgent, Accept: 'application/json' }
        })
        return {
          facts: limitQuarterFacts(
            parseSecQuarterSeries(payload, { stock, cik, filings: periodic, asOf, locale })
          ),
          issues: [],
          company: null
        }
      }
      if (stock?.market !== 'KR') fail('ERR_FACTS_STOCK')
      stockCheck(stock, 'KR')
      const corpCode = dartCorpMap[stock.symbol]
      if (!/^\d{8}$/.test(corpCode || '') || typeof dartApiKey !== 'string' || !dartApiKey.trim())
        fail('ERR_DART_FACTS_OPTIONS')
      const periodic = filings.filter((f) => quarterTitle(f))
      if (!periodic.length)
        return { facts: [], issues: ['ERR_DART_NO_QUARTER_FILING'], company: null }
      const u = new URL('https://opendart.fss.or.kr/api/company.json')
      u.searchParams.set('crtfc_key', dartApiKey)
      u.searchParams.set('corp_code', corpCode)
      const company = await get(u.href)
      if (company?.status !== '000' || company.stock_code !== stock.symbol)
        fail('ERR_DART_FACTS_MAPPING')
      // A non-calendar or unknown year end is not safely convertible from the
      // report-title month alone. Omit rather than fabricate quarter boundaries.
      const name =
        typeof company.corp_name === 'string' && company.corp_name.length <= 100
          ? company.corp_name
          : null
      if (company.acc_mt !== '12')
        return { facts: [], issues: ['ERR_DART_FISCAL_PERIOD'], company: name }
      const issues = [],
        byScope = { CFS: { facts: [], components: [] }, OFS: { facts: [], components: [] } }
      const query = async (f, statement) => {
        const info = quarterTitle(f)
        const key = statementKey(corpCode, info, statement)
        const raw = await (pending.get(key) ?? statementData(corpCode, info, statement))
        if (!raw) fail('ERR_FACTS_FETCH')
        const options = {
          stock,
          corpCode,
          filing: f,
          statement,
          fiscalMonth: company.acc_mt,
          asOf,
          locale
        }
        return {
          facts: parseDartQuarterSeries(raw, options),
          components: parseDartFlowComponents(raw, options)
        }
      }
      const fetchScope = async (statement, filings) => {
        let success = 0
        const parts = await Promise.allSettled(filings.map((f) => query(f, statement)))
        for (const row of parts) {
          if (row.status === 'rejected') {
            issues.push('ERR_DART_FACTS_FETCH')
            continue
          }
          const part = row.value
          byScope[statement].facts.push(...part.facts)
          byScope[statement].components.push(...part.components)
          success++
        }
        return success
      }
      // Peer cards need only the latest quarter and its same-quarter base.
      // Check the prior filing too, if present, so disagreements still suppress
      // a value. Q4 needs cumulative components, so use the full path there.
      const latest = periodic
        .map(quarterTitle)
        .sort((a, b) => b.year - a.year || b.month - a.month)[0]
      const focused =
        snapshotOnly && latest.month !== 12
          ? periodic.filter((f) => quarterTitle(f).month === latest.month)
          : periodic
      let n = await fetchScope('CFS', focused)
      if (focused.length < periodic.length) {
        const facts = limitQuarterFacts(byScope.CFS.facts)
        const ends = [latest.year - 1, latest.year].map((y) => quarterDates(y, latest.month).end)
        if (
          n === focused.length &&
          ends.every((end) =>
            METRICS.every((metric) => facts.some((f) => f.end === end && f.metric === metric))
          )
        )
          return { facts, issues: [], company: name }
        n += await fetchScope(
          'CFS',
          periodic.filter((f) => !focused.includes(f))
        )
      }
      const has = (x) => x.facts.length || x.components.length
      // Never mix consolidated and separate values across the series.
      if (!has(byScope.CFS) && n === periodic.length) await fetchScope('OFS', periodic)
      const scope = has(byScope.CFS) ? byScope.CFS : byScope.OFS
      const all = [...scope.facts, ...deriveDartQ4(scope.components, locale)]
      return { facts: limitQuarterFacts(all), issues: [...new Set(issues)], company: name }
    }
  }
}
