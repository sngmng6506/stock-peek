import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createOfficialContentProvider,
  parseDartFinancials,
  parseSecFinancials
} from '../server/p4/officialSources.js'

const kr = { market: 'KR', symbol: '005930', key: 'KR:005930' }
const us = { market: 'US', symbol: 'AAPL', key: 'US:AAPL' }
const dartOpts = {
  stock: kr,
  corpCode: '00126380',
  year: '2025',
  reportCode: '11011',
  statement: 'CFS',
  availableBefore: '2026-05-01'
}
const secOpts = {
  stock: us,
  cik: '0000320193',
  periodStart: '2024-09-29',
  periodEnd: '2025-09-27',
  availableBefore: '2026-05-01',
  currency: 'USD'
}
const dartRow = (extra = {}) => ({
  corp_code: '00126380',
  bsns_year: '2025',
  reprt_code: '11011',
  rcept_no: '20260310000001',
  sj_div: 'IS',
  account_id: 'ifrs-full_Revenue',
  thstrm_amount: '1,234,567',
  currency: 'KRW',
  ...extra
})
const secEntry = (extra = {}) => ({
  start: '2024-09-29',
  end: '2025-09-27',
  val: 1234,
  filed: '2025-10-31',
  form: '10-K',
  accn: '0000320193-25-000001',
  ...extra
})
const secPayload = (entries) => ({
  cik: 320193,
  facts: { 'us-gaap': { Revenues: { units: { USD: entries } } } }
})

test('DART facts are tied to the requested issuer, report, currency and date', () => {
  const facts = parseDartFinancials(
    {
      status: '000',
      list: [
        dartRow(),
        dartRow({ corp_code: '99999999', thstrm_amount: '999' }),
        dartRow({ rcept_no: '20260501000001', thstrm_amount: '9' }),
        dartRow({ account_id: 'ifrs-full_Assets', sj_div: 'BS', thstrm_amount: '(1,000)' })
      ]
    },
    dartOpts
  )
  assert.deepEqual(
    facts.map(({ metric, value }) => [metric, value]),
    [
      ['assets', -1000],
      ['revenue', 1234567]
    ]
  )
  assert.equal(facts[1].sourceUrl, 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20260310000001')
  assert.equal(facts[1].stockKey, kr.key)
})

test('DART skips ambiguous and invalid values, does not infer missing facts', () => {
  assert.deepEqual(
    parseDartFinancials(
      {
        status: '000',
        list: [
          dartRow(),
          dartRow({ thstrm_amount: '99' }),
          dartRow({ account_id: 'ifrs-full_ProfitLoss', thstrm_amount: 'not reported' })
        ]
      },
      dartOpts
    ),
    []
  )
  assert.deepEqual(parseDartFinancials({ status: '013' }, dartOpts), [])
  assert.throws(() => parseDartFinancials({ status: '020' }, dartOpts), /ERR_DART_FACTS_RESPONSE/)
})

test('SEC picks the latest available fact for an exact duration and unit', () => {
  const facts = parseSecFinancials(
    secPayload([
      secEntry(),
      secEntry({ val: 1450, filed: '2026-02-01', form: '10-K/A' }),
      secEntry({ val: 9999, filed: '2026-05-01' }),
      secEntry({ val: 3333, start: '2025-06-01' }),
      secEntry({ val: 4444, form: '8-K' })
    ]),
    secOpts
  )
  assert.equal(facts.length, 1)
  assert.equal(facts[0].value, 1450)
  assert.equal(facts[0].filed, '2026-02-01')
  assert.equal(facts[0].sourceUrl, 'https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json')
  assert.equal(facts[0].periodKind, 'duration')
})

test('SEC refuses contradictory same-date tags and wrong issuer', () => {
  assert.deepEqual(
    parseSecFinancials(secPayload([secEntry(), secEntry({ val: 999 })]), secOpts),
    []
  )
  assert.throws(
    () => parseSecFinancials({ ...secPayload([]), cik: 1 }, secOpts),
    /ERR_SEC_FACTS_RESPONSE/
  )
  assert.throws(
    () => parseSecFinancials(secPayload([]), { ...secOpts, periodEnd: '2025-02-30' }),
    /ERR_SEC_FACTS_OPTIONS/
  )
})

test('provider constructs fixed official URLs, sends no holding data, and rejects redirects', async () => {
  const calls = []
  const p = createOfficialContentProvider({
    dartApiKey: 'secret',
    dartCorpMap: { '005930': dartOpts.corpCode },
    secUserAgent: 'Research contact@example.com',
    secCikMap: { AAPL: secOpts.cik },
    fetchJson: async (url, opts) => {
      calls.push({ url, opts })
      return url.includes('opendart')
        ? { status: '000', list: [dartRow()] }
        : secPayload([secEntry()])
    }
  })
  assert.equal((await p.collectFinancials(kr, dartOpts)).length, 1)
  assert.equal((await p.collectFinancials(us, secOpts)).length, 1)
  assert.equal(new URL(calls[0].url).hostname, 'opendart.fss.or.kr')
  assert.equal(new URL(calls[0].url).searchParams.get('corp_code'), dartOpts.corpCode)
  assert.equal(calls[1].opts.headers['User-Agent'], 'Research contact@example.com')
  assert.ok(calls.every((c) => c.opts.redirect === 'error'))
  assert.ok(calls.every((c) => !c.url.includes('avgPrice') && !c.url.includes('quantity')))
})

test('provider sanitizes transport errors and rejects unmapped issuers', async () => {
  const p = createOfficialContentProvider({
    dartApiKey: 'secret',
    dartCorpMap: { '005930': dartOpts.corpCode },
    fetchJson: async () => {
      throw new Error('secret URL')
    }
  })
  await assert.rejects(p.collectFinancials(kr, dartOpts), /^Error: ERR_DART_FACTS_FETCH$/)
  await assert.rejects(p.collectFinancials(us, secOpts), /ERR_SEC_FACTS_MAPPING/)
})
