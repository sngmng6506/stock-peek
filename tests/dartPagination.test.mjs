import test from 'node:test'
import assert from 'node:assert/strict'
import { createOfficialFilingProvider } from '../server/p4/filings.js'
const stock = { market: 'KR', symbol: '005930', key: 'KR:005930' }
const context = { since: '2026-10-01T00:00:00Z', asOf: '2026-12-31T00:00:00Z' }
test('DART collects all pages and rejects duplicate or incomplete pages', async () => {
  const row = (n) => ({ rcept_no: '2026110100000' + n, rcept_dt: '20261101', report_nm: '공시' })
  const make = (duplicate) =>
    createOfficialFilingProvider({
      dartApiKey: 'test',
      dartCorpMap: { '005930': '00126380' },
      fetchJson: async (url) => {
        const page = Number(new URL(url).searchParams.get('page_no'))
        return { status: '000', total_page: 2, total_count: 2, list: [row(duplicate ? 1 : page)] }
      }
    })
  assert.equal((await make(false).collect(stock, context)).length, 2)
  await assert.rejects(() => make(true).collect(stock, context), /ERR_DART_PAGINATION/)
})
