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
