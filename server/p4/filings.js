// Official filing provider adapters. No personal portfolio data is sent to issuers.
// All network I/O is injected for predictable offline tests and backend deployment.
const SEC_TICKERS = 'https://www.sec.gov/files/company_tickers_exchange.json'
const SEC_BASE = 'https://data.sec.gov/submissions'
const DART_BASE = 'https://opendart.fss.or.kr/api/list.json'

const iso = (value) => {
  const n = Date.parse(value)
  return Number.isFinite(n) ? new Date(n).toISOString() : null
}
const ymdKst = (time) =>
  new Date(Date.parse(time) + 9 * 3600000).toISOString().slice(0, 10).replaceAll('-', '')
function error(code) {
  throw new Error(code)
}
function correctStock(stock) {
  if (!stock || !['KR', 'US'].includes(stock.market) || !/^[A-Z0-9.&-]{1,20}$/.test(stock.symbol))
    error('ERR_FILING_UNSUPPORTED')
}
function safeAccession(value) {
  return typeof value === 'string' && /^\d{10}-\d{2}-\d{6}$/.test(value)
}
function safeDoc(value) {
  // SEC primaryDocument can be a PDF, an XML document or an XSL subpath (for
  // example xslF345X05/form4.xml). Keep its metadata in the filing list
  // even when the text adapter cannot read it. Reject, rather than silently
  // skip, ambiguous paths so an unsupported filing cannot mean "no news".
  if (typeof value !== 'string' || value.length > 200) return false
  const parts = value.split('/')
  return (
    parts.length <= 3 &&
    parts.every((part) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(part) && !part.includes('..')) &&
    /\.(?:htm|html|txt|xml|pdf)$/i.test(parts.at(-1))
  )
}
function safeForm(value) {
  // Forms include S-1, DEF 14A, SC 13D/A, and other letter-prefixed codes.
  // The form is displayed/compared only; it never becomes a URL path.
  return typeof value === 'string' && /^[A-Z0-9](?:[A-Z0-9 /-]{0,38}[A-Z0-9])?$/.test(value)
}
function cikNumber(raw) {
  const n = Number(raw)
  return Number.isSafeInteger(n) && n > 0 && n < 10000000000 ? n : null
}
export function findSecCik(payload, ticker) {
  const fields = payload?.fields
  const rows = payload?.data
  if (!Array.isArray(fields) || !Array.isArray(rows)) error('ERR_SEC_MAPPING')
  const ti = fields.indexOf('ticker'),
    ci = fields.indexOf('cik')
  if (ti < 0 || ci < 0) error('ERR_SEC_MAPPING')
  const matches = rows.filter(
    (row) => typeof row?.[ti] === 'string' && row[ti].toUpperCase() === ticker.toUpperCase()
  )
  const ciks = [...new Set(matches.map((row) => cikNumber(row[ci])).filter(Boolean))]
  if (ciks.length !== 1) error('ERR_SEC_UNMAPPED')
  return String(ciks[0]).padStart(10, '0')
}

export function parseSecSubmissions(payload, stock, asOf, since) {
  const cik = cikNumber(payload?.cik)
  if (!cik || !payload?.filings?.recent) error('ERR_SEC_RESPONSE')
  const r = payload.filings.recent
  const lists = ['accessionNumber', 'form', 'primaryDocument', 'filingDate']
  if (lists.some((name) => !Array.isArray(r[name]))) error('ERR_SEC_RESPONSE')
  const out = []
  const cutoff = Date.parse(since),
    latest = Date.parse(asOf)
  if (r.form.length > 5000 || lists.some((name) => r[name].length !== r.form.length))
    error('ERR_SEC_RESPONSE')
  // The recent array can be incomplete for older periods. Never interpret
  // an unqueried archive as an empty filing history.
  if (Array.isArray(payload.filings.files)) {
    const start = new Date(cutoff).toISOString().slice(0, 10)
    const end = new Date(latest).toISOString().slice(0, 10)
    if (
      payload.filings.files.some(
        (f) =>
          typeof f.filingFrom === 'string' &&
          typeof f.filingTo === 'string' &&
          f.filingFrom <= end &&
          f.filingTo >= start
      )
    )
      error('ERR_SEC_HISTORY_INCOMPLETE')
  }
  for (let i = 0; i < r.form.length; i++) {
    const accession = r.accessionNumber[i],
      doc = r.primaryDocument[i],
      form = r.form[i]
    const filingDate = r.filingDate[i]
    // SEC acceptanceDateTime is a filing time when available; otherwise date-only precision.
    // The response's acceptanceDateTime has no explicit timezone; do not invent UTC.
    if (typeof filingDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(filingDate))
      error('ERR_SEC_RESPONSE')
    const time = iso(filingDate + 'T00:00:00Z')
    if (!time || time.slice(0, 10) !== filingDate) error('ERR_SEC_RESPONSE')
    if (Date.parse(time) > latest || Date.parse(time) < cutoff) continue
    // Invalid in-window metadata cannot be interpreted as no filings.
    if (!safeAccession(accession) || !safeDoc(doc) || !safeForm(form)) error('ERR_SEC_RESPONSE')
    const url =
      'https://www.sec.gov/Archives/edgar/data/' +
      cik +
      '/' +
      accession.replaceAll('-', '') +
      '/' +
      doc
    out.push({
      id: 'sec:' + accession,
      kind: 'filing',
      title: 'SEC Form ' + form,
      publisher: 'U.S. SEC EDGAR',
      publishedAt: time,
      precision: 'date',
      url,
      stockKeys: [stock.market + ':' + stock.symbol],
      evidenceLevel: 'filing-metadata',
      accession,
      reportDate:
        typeof r.reportDate?.[i] === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.reportDate[i])
          ? r.reportDate[i]
          : null,
      company: typeof payload.name === 'string' && payload.name.length <= 100 ? payload.name : null,
      form
    })
  }
  return out
}

export function parseDartList(payload, stock, asOf, since) {
  if (payload?.status === '013') return []
  if (payload?.status !== '000' || !Array.isArray(payload.list)) error('ERR_DART_RESPONSE')
  const out = []
  const min = Date.parse(since),
    max = Date.parse(asOf)
  for (const item of payload.list) {
    const id = item?.rcept_no,
      name = item?.report_nm,
      date = item?.rcept_dt
    if (
      !/^\d{14}$/.test(id) ||
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 240 ||
      !/^\d{8}$/.test(date)
    )
      continue
    // DART provides a filing date, not a trustworthy intraday publication time.
    const time = iso(
      date.slice(0, 4) + '-' + date.slice(4, 6) + '-' + date.slice(6) + 'T00:00:00+09:00'
    )
    if (!time || Date.parse(time) < min || Date.parse(time) > max) continue
    out.push({
      id: 'dart:' + id,
      kind: 'filing',
      title: name.trim(),
      publisher: 'OpenDART',
      publishedAt: time,
      precision: 'date',
      url: 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=' + id,
      stockKeys: [stock.market + ':' + stock.symbol],
      evidenceLevel: 'filing-metadata',
      accession: id,
      company:
        typeof item.corp_name === 'string' && item.corp_name.length <= 100 ? item.corp_name : null
    })
  }
  return out
}

export function createOfficialFilingProvider({
  fetchJson,
  secUserAgent,
  dartApiKey,
  dartCorpMap = {}
}) {
  if (typeof fetchJson !== 'function') error('ERR_FILING_FETCH')
  const usAgent = typeof secUserAgent === 'string' ? secUserAgent.trim() : ''
  async function us(stock, context) {
    if (!usAgent || !usAgent.includes('@')) error('ERR_SEC_USER_AGENT')
    const headers = { 'User-Agent': usAgent, Accept: 'application/json' }
    const mapping = await fetchJson(SEC_TICKERS, { headers })
    const cik = findSecCik(mapping, stock.symbol)
    const submissions = await fetchJson(SEC_BASE + '/CIK' + cik + '.json', { headers })
    if (Number(submissions?.cik) !== Number(cik)) error('ERR_SEC_RESPONSE')
    // SEC lists older filing shards separately. Fetch only bounded, explicitly
    // named official shards that overlap the requested date range.
    const files = submissions?.filings?.files || []
    if (!Array.isArray(files)) error('ERR_SEC_RESPONSE')
    const start = new Date(Date.parse(context.since)).toISOString().slice(0, 10)
    const end = new Date(Date.parse(context.asOf)).toISOString().slice(0, 10)
    const relevant = files.filter((f) => {
      if (
        !f ||
        !/^\d{4}-\d{2}-\d{2}$/.test(f.filingFrom || '') ||
        !/^\d{4}-\d{2}-\d{2}$/.test(f.filingTo || '')
      )
        error('ERR_SEC_RESPONSE')
      return f.filingFrom <= end && f.filingTo >= start
    })
    if (relevant.length > 4) error('ERR_SEC_HISTORY_INCOMPLETE')
    const base = { ...submissions, filings: { ...submissions.filings, files: [] } }
    const result = parseSecSubmissions(base, stock, context.asOf, context.since)
    for (const file of relevant) {
      if (
        typeof file.name !== 'string' ||
        !new RegExp('^CIK' + cik + '-submissions-\\d{3}\\.json$').test(file.name)
      )
        error('ERR_SEC_RESPONSE')
      const shard = await fetchJson(SEC_BASE + '/' + file.name, { headers })
      result.push(
        ...parseSecSubmissions(
          {
            cik,
            name: submissions.name,
            filings: { recent: shard, files: [] }
          },
          stock,
          context.asOf,
          context.since
        )
      )
    }
    const ids = new Map()
    for (const row of result) {
      if (ids.has(row.id) && ids.get(row.id).url !== row.url) error('ERR_SEC_RESPONSE')
      ids.set(row.id, row)
    }
    return [...ids.values()]
  }
  async function kr(stock, context) {
    if (!dartApiKey) error('ERR_DART_KEY')
    const corp = dartCorpMap[stock.symbol]
    if (typeof corp !== 'string' || !/^\d{8}$/.test(corp)) error('ERR_DART_UNMAPPED')
    const u = new URL(DART_BASE)
    u.searchParams.set('crtfc_key', dartApiKey)
    u.searchParams.set('corp_code', corp)
    u.searchParams.set('bgn_de', ymdKst(context.since))
    u.searchParams.set('end_de', ymdKst(context.asOf))
    // Only the historical series can omit non-periodic disclosures. Keep
    // amended filings and apply the same pagination checks to both searches.
    if (context.periodicOnly === true) u.searchParams.set('pblntf_ty', 'A')
    u.searchParams.set('page_count', '100')
    u.searchParams.set('page_no', '1')
    const response = await fetchJson(u.toString())
    if (
      Array.isArray(response?.list) &&
      response.list.some((row) => row.corp_code && row.corp_code !== corp)
    )
      error('ERR_DART_RESPONSE')
    if (response?.status !== '000')
      return parseDartList(response, stock, context.asOf, context.since)
    const pages = response.total_page == null ? 1 : Number(response.total_page)
    if (!Number.isInteger(pages) || pages < 1 || pages > 20) error('ERR_DART_PAGINATION')
    if (pages === 1) return parseDartList(response, stock, context.asOf, context.since)
    // OpenDART may return many filings for a large issuer. Fetch every page;
    // reject inconsistent or incomplete results rather than claiming no filings.
    if (!Array.isArray(response.list) || !response.list.length) error('ERR_DART_PAGINATION')
    const rows = [...response.list]
    for (let page = 2; page <= pages; page++) {
      u.searchParams.set('page_no', String(page))
      const next = await fetchJson(u.toString())
      if (
        next?.status !== '000' ||
        Number(next.total_page) !== pages ||
        !Array.isArray(next.list) ||
        !next.list.length
      )
        error('ERR_DART_PAGINATION')
      if (next.list.some((row) => row.corp_code && row.corp_code !== corp))
        error('ERR_DART_PAGINATION')
      rows.push(...next.list)
    }
    const ids = rows.map((row) => row?.rcept_no)
    if (ids.some((id) => typeof id !== 'string') || new Set(ids).size !== ids.length)
      error('ERR_DART_PAGINATION')
    if (response.total_count != null && Number(response.total_count) !== rows.length)
      error('ERR_DART_PAGINATION')
    return parseDartList({ ...response, list: rows }, stock, context.asOf, context.since)
  }
  return {
    async collect(stock, context) {
      correctStock(stock)
      if (stock.market === 'US') return us(stock, context)
      return kr(stock, context)
    }
  }
}
