import test from 'node:test'
import assert from 'node:assert/strict'
import { deflateRawSync, constants } from 'node:zlib'
import {
  extractDartZip,
  extractDartCorpCodes,
  createDartCorpCodeResolver
} from '../server/p4/filingText.js'
import { createReportEvidenceCollector, selectFilingWindow } from '../server/p4/reportEvidence.js'

// A ZIP fixture, generated locally. No network, credentials or real filings.
function crc32(bytes) {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let i = 0; i < 8; i++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1
  }
  return (crc ^ 0xffffffff) >>> 0
}
function zip(name, text, opts = {}) {
  const filename = Buffer.from(name),
    raw = Buffer.from(text)
  const packed = deflateRawSync(raw, opts),
    crc = crc32(raw)
  const local = Buffer.alloc(30),
    central = Buffer.alloc(46),
    end = Buffer.alloc(22)
  local.writeUInt32LE(0x04034b50)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(8, 8)
  local.writeUInt32LE(crc, 14)
  local.writeUInt32LE(packed.length, 18)
  local.writeUInt32LE(raw.length, 22)
  local.writeUInt16LE(filename.length, 26)
  central.writeUInt32LE(0x02014b50)
  central.writeUInt16LE(20, 4)
  central.writeUInt16LE(20, 6)
  central.writeUInt16LE(8, 10)
  central.writeUInt32LE(crc, 16)
  central.writeUInt32LE(packed.length, 20)
  central.writeUInt32LE(raw.length, 24)
  central.writeUInt16LE(filename.length, 28)
  const body = Buffer.concat([local, filename, packed])
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(central.length + filename.length, 12)
  end.writeUInt32LE(body.length, 16)
  return Buffer.concat([body, central, filename, end])
}
const KR = { market: 'KR', symbol: '005930', key: 'KR:005930' }
const US = { market: 'US', symbol: 'AAPL', key: 'US:AAPL' }
const asOf = '2026-12-31T12:00:00.000Z'
const since = '2026-10-01T12:00:00.000Z'

test('portable bounded ZIP reader handles stored, fixed and dynamic DEFLATE', () => {
  let state = 31
  const chars = Array.from({ length: 12000 }, () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return String.fromCharCode(65 + ((state >>> 24) % 26))
  }).join('')
  for (const options of [{ level: 0 }, { strategy: constants.Z_FIXED }, { level: 9 }]) {
    const input = '<p>' + chars + '</p>'
    const data = zip('test.xml', input, options)
    assert.equal(extractDartZip(data), chars)
    data[data.length - 22 - 'test.xml'.length - 46 + 16] ^= 8
    assert.throws(() => extractDartZip(data), /ERR_FILING_TEXT/)
  }
})
test('official corporation mapping verifies ZIP, refuses ambiguous tickers and caches only public map', async () => {
  const xml =
    '<result><list><corp_code>00126380</corp_code><stock_code>005930</stock_code></list>' +
    '<list><corp_code>00999999</corp_code><stock_code>00088K</stock_code></list>' +
    '<list><corp_code>00111111</corp_code><stock_code>111111</stock_code></list>' +
    '<list><corp_code>00222222</corp_code><stock_code>111111</stock_code></list></result>'
  const data = zip('CORPCODE.xml', xml)
  const codes = extractDartCorpCodes(data)
  assert.equal(codes.get('005930'), '00126380')
  assert.equal(codes.get('00088K'), '00999999')
  assert.equal(codes.has('111111'), false)
  let count = 0
  const fetchImpl = async (url, opts) => {
    count++
    assert.equal(new URL(url).hostname, 'opendart.fss.or.kr')
    assert.equal(opts.redirect, 'error')
    return new Response(data)
  }
  const resolve = createDartCorpCodeResolver({ fetchImpl, dartApiKey: 'test-secret' })
  assert.equal(await resolve('005930'), '00126380')
  assert.equal(await resolve('00088K'), '00999999')
  await assert.rejects(resolve('111111'), /ERR_FILING_TEXT/)
  assert.equal(count, 1)
  await assert.rejects(
    createDartCorpCodeResolver({
      fetchImpl,
      dartApiKey: 'test-secret',
      dartCorpMap: { '005930': '99999999' },
      fetchJson: async () => ({ status: '000', stock_code: '000660' })
    })('005930'),
    /ERR_FILING_TEXT/
  )
  assert.throws(
    () => extractDartCorpCodes(zip('CORPCODE.xml', '<!DOCTYPE x><result/>')),
    /ERR_FILING_TEXT/
  )
})

function krFixture() {
  const periods = [
    ['2026.09', '분기', '20261115', '11014', 120, 330],
    ['2026.06', '반기', '20260815', '11012', 110, 210],
    ['2026.03', '분기', '20260515', '11013', 100, 100],
    ['2025.12', '사업', '20260320', '11011', 380, 380],
    ['2025.09', '분기', '20251115', '11014', 98, 285],
    ['2025.06', '반기', '20250815', '11012', 94, 187],
    ['2025.03', '분기', '20250515', '11013', 93, 93]
  ].map(([period, kind, filed, code, value, cumulative], i) => ({
    period,
    title: kind + '보고서 (' + period + ')',
    filed,
    code,
    value,
    cumulative,
    receipt: filed + String(i + 1).padStart(6, '0')
  }))
  const fetchJson = async (url, opts) => {
    const u = new URL(url)
    assert.equal(opts.redirect, 'error')
    if (u.pathname.endsWith('company.json'))
      return { status: '000', stock_code: '005930', corp_name: 'Verified Company', acc_mt: '12' }
    if (u.pathname.endsWith('list.json')) {
      const lo = u.searchParams.get('bgn_de'),
        hi = u.searchParams.get('end_de')
      const list = periods
        .filter((p) => p.filed >= lo && p.filed <= hi)
        .map((p) => ({
          rcept_no: p.receipt,
          rcept_dt: p.filed,
          report_nm: p.title,
          corp_code: '00126380',
          corp_name: 'Verified Company'
        }))
      return { status: list.length ? '000' : '013', list, total_page: 1, total_count: list.length }
    }
    if (u.pathname.endsWith('fnlttSinglAcntAll.json')) {
      const year = u.searchParams.get('bsns_year'),
        code = u.searchParams.get('reprt_code')
      const p = periods.find((x) => x.period.slice(0, 4) === year && x.code === code)
      if (!p || u.searchParams.get('fs_div') !== 'CFS') return { status: '013' }
      const list = [
        ['ifrs-full_Revenue', p.value],
        ['dart_OperatingIncomeLoss', p.value / 2]
      ].map(([account_id, val]) => ({
        corp_code: '00126380',
        bsns_year: year,
        reprt_code: code,
        rcept_no: p.receipt,
        fs_div: 'CFS',
        sj_div: 'IS',
        account_id,
        currency: 'KRW',
        thstrm_amount: String(val),
        thstrm_add_amount: String(p.cumulative),
        frmtrm_q_amount: '',
        frmtrm_amount: '',
        frmtrm_add_amount: ''
      }))
      return { status: '000', list }
    }
    throw Error('unexpected endpoint')
  }
  const fetchImpl = async (url) => {
    assert.match(url, /opendart\.fss\.or\.kr\/api\/document\.xml/)
    return new Response(
      zip('document.xml', '<p>Official report: 매출 영업이익 사업부문 실적을 확인합니다.</p>')
    )
  }
  return { periods, fetchJson, fetchImpl }
}
test('KR produces five actual quarters, with Q4 linked to FY and 9M, never labels YTD as a quarter', async () => {
  const { fetchJson, fetchImpl } = krFixture()
  const collector = createReportEvidenceCollector({
    fetchJson,
    fetchImpl,
    dartApiKey: 'test-secret',
    dartCorpMap: { '005930': '00126380' }
  })
  const report = await collector.collect(KR, { since, asOf, locale: 'ko' })
  assert.equal(report.company, 'Verified Company')
  assert.equal(report.sources.length, 1)
  assert.ok(report.financialSources.length <= 5)
  assert.equal(JSON.stringify(report).includes('test-secret'), false)
  const revenue = report.facts.filter((f) => f.metric === 'revenue')
  assert.deepEqual(
    revenue.map((f) => [f.end, f.value]),
    [
      ['2025-09-30', 98],
      ['2025-12-31', 95],
      ['2026-03-31', 100],
      ['2026-06-30', 110],
      ['2026-09-30', 120]
    ]
  )
  const q4 = revenue[1]
  assert.equal(q4.sourceIds.length, 2)
  assert.equal(q4.scope, 'CFS')
  const ids = new Set([...report.sources, ...report.financialSources].map((x) => x.id))
  for (const f of report.facts) for (const id of f.sourceIds || [f.sourceId]) assert.ok(ids.has(id))
})

function usFixture() {
  const periods = [
    ['2026-09-30', '2026-11-15', '10-Q', 120, '2026-07-01'],
    ['2026-06-30', '2026-08-15', '10-Q', 110, '2026-04-01'],
    ['2026-03-31', '2026-05-15', '10-Q', 100, '2026-01-01'],
    ['2025-12-31', '2026-02-20', '10-K', 380, '2025-01-01'],
    ['2025-09-30', '2025-11-15', '10-Q', 98, '2025-07-01'],
    ['2025-06-30', '2025-08-15', '10-Q', 94, '2025-04-01']
  ].map(([end, filed, form, value, start], i) => ({
    end,
    filed,
    form,
    value,
    start,
    accn: '0000320193-' + filed.slice(2, 4) + '-' + String(i + 1).padStart(6, '0')
  }))
  const fetchJson = async (url, opts) => {
    assert.equal(opts.redirect, 'error')
    if (url.includes('company_tickers_exchange'))
      return {
        fields: ['cik', 'name', 'ticker', 'exchange'],
        data: [[320193, 'Verified US Company', 'AAPL', 'NASDAQ']]
      }
    if (url.includes('/submissions/CIK')) {
      const recent = {
        accessionNumber: periods.map((p) => p.accn),
        form: periods.map((p) => p.form),
        primaryDocument: periods.map(() => 'report.htm'),
        filingDate: periods.map((p) => p.filed),
        reportDate: periods.map((p) => p.end)
      }
      return { cik: '0000320193', name: 'Verified US Company', filings: { recent, files: [] } }
    }
    if (url.includes('/companyfacts/')) {
      const rows = periods.map((p) => ({
        start: p.start,
        end: p.end,
        filed: p.filed,
        form: p.form,
        accn: p.accn,
        val: p.value
      }))
      rows.push({
        start: '2025-01-01',
        end: '2025-09-30',
        filed: periods[4].filed,
        form: periods[4].form,
        accn: periods[4].accn,
        val: 285
      })
      return {
        cik: 320193,
        facts: {
          'us-gaap': {
            Revenues: { units: { USD: rows } },
            OperatingIncomeLoss: { units: { USD: rows.map((r) => ({ ...r, val: r.val / 2 })) } }
          }
        }
      }
    }
    throw Error('unexpected endpoint')
  }
  return {
    fetchJson,
    fetchImpl: async () => new Response('<p>Revenue and operating income are reported.</p>')
  }
}
test('US historical XBRL uses exact dates and accession, not cumulative YTD, with two Q4 sources', async () => {
  const { fetchJson, fetchImpl } = usFixture()
  const report = await createReportEvidenceCollector({
    fetchJson,
    fetchImpl,
    secUserAgent: 'test contact@example.com'
  }).collect(US, { since, asOf, locale: 'en' })
  assert.equal(report.company, 'Verified US Company')
  assert.equal(report.coverage.status, 'ok')
  const revenue = report.facts.filter((f) => f.metric === 'revenue')
  assert.deepEqual(
    revenue.map((f) => [f.end, f.value]),
    [
      ['2025-09-30', 98],
      ['2025-12-31', 95],
      ['2026-03-31', 100],
      ['2026-06-30', 110],
      ['2026-09-30', 120]
    ]
  )
  assert.equal(revenue[1].sourceIds.length, 2)
  assert.equal(
    new Set([...report.sources, ...report.financialSources].map((s) => s.id)).size,
    report.sources.length + report.financialSources.length
  )
  assert.ok(report.financialSources.every((s) => s.role === 'financial' && !('text' in s)))
})
test('failure is never reported as no filings, even after a previous date boundary', async () => {
  const c = createReportEvidenceCollector({
    fetchJson: async () => {
      throw Error('secret text')
    },
    fetchImpl: async () => new Response('')
  })
  await assert.rejects(c.collect(US, { since, asOf }), /^Error: ERR_REPORT_SOURCE_UNAVAILABLE$/)
  assert.throws(
    () => selectFilingWindow('Access denied 403 ' + 'x'.repeat(40)),
    /ERR_REPORT_SOURCE_UNAVAILABLE/
  )
})

test('a filtered DART request replaces the entire historical scan and falls back without losing facts', async () => {
  const fixture = krFixture()
  async function run(broken) {
    const lists = []
    const collector = createReportEvidenceCollector({
      ...fixture,
      dartApiKey: 'offline',
      dartCorpMap: { '005930': '00126380' },
      fetchJson: async (url, opts) => {
        const u = new URL(url)
        if (u.pathname.endsWith('list.json')) {
          lists.push(u.searchParams.get('pblntf_ty'))
          if (broken && u.searchParams.has('pblntf_ty')) throw Error('filter failed')
        }
        return fixture.fetchJson(url, opts)
      }
    })
    const result = await collector.collect(KR, { asOf, since })
    return { result, lists }
  }
  const fast = await run(false),
    fallback = await run(true)
  assert.deepEqual(fast.lists, ['A', null, null])
  assert.ok(fallback.lists.length > fast.lists.length)
  assert.deepEqual(fast.result, fallback.result)
  assert.equal(fast.result.facts.length, 10)
})

test('a revised older filing invalidates preparation even with unchanged latest text', async () => {
  const f = krFixture()
  let slot,
    reads = 0,
    documents = 0
  const args = {
    ...f,
    fetchImpl: async (...a) => {
      documents++
      return f.fetchImpl(...a)
    },
    dartApiKey: 'test-secret',
    dartCorpMap: { '005930': '00126380' }
  }
  const collect = (prepared) =>
    createReportEvidenceCollector({ ...args, prepared }).collect(KR, { asOf, since })
  const accepts = () => true
  const expected = await collect({
    accepts,
    write: async (key, id, ms, evidence) => {
      slot = { key, id, ms, evidence }
    }
  })
  const reader = {
    accepts,
    read: async (key, id) => {
      reads++
      return slot.key === key && slot.id === id ? slot.evidence : null
    }
  }
  documents = 0
  assert.deepEqual(await collect(reader), expected)
  assert.equal(documents, 0)
  f.periods[1].receipt = '20260815999999'
  const fresh = await collect(reader)
  assert.equal(reads, 2)
  assert.ok(documents > 0)
  assert.equal(fresh.comparison.previous.id, 'dart:20260815999999')
  assert.ok(!JSON.stringify(fresh).includes('test-secret'))
  assert.deepEqual(
    await collect({
      accepts,
      read: async () => {
        throw Error('unavailable')
      }
    }),
    fresh
  )
})

test('SEC annual PDF metadata does not block a peer quarter and PDF content is never required', async () => {
  const fixture = usFixture(),
    urls = []
  const collector = createReportEvidenceCollector({
    secUserAgent: 'Offline test@example.com',
    fetchImpl: fixture.fetchImpl,
    fetchJson: async (url, opts) => {
      urls.push(url)
      const payload = await fixture.fetchJson(url, opts)
      const recent = payload.filings?.recent
      if (recent) {
        recent.accessionNumber.push('0000320193-26-999999')
        recent.primaryDocument.push('ars.pdf')
        recent.form.push('ARS')
        recent.filingDate.push('2026-12-10')
      }
      return payload
    }
  })
  assert.equal((await collector.snapshot(US, { asOf })).end, '2026-09-30')
  assert.equal(urls.filter((s) => s.includes('/submissions/')).length, 1)
  assert.equal(urls.filter((s) => s.includes('company_tickers')).length, 1)
})

test('mapped KR windows cover each KST day once and reject a wrong issuer or missing half before spending', async () => {
  const f = krFixture()
  const from = '2026-10-02T08:11:00.000Z'
  for (const mode of ['ok', 'wrong', 'missing']) {
    let docs = 0,
      starts = 0
    const ranges = []
    const collector = createReportEvidenceCollector({
      dartApiKey: 'offline',
      dartCorpMap: { '005930': '00126380' },
      fetchJson: async (url, options) => {
        const u = new URL(url)
        if (u.pathname.endsWith('company.json') && mode === 'wrong')
          return { status: '000', stock_code: '000660' }
        if (u.pathname.endsWith('list.json') && !u.searchParams.has('pblntf_ty')) {
          ranges.push([u.searchParams.get('bgn_de'), u.searchParams.get('end_de')])
          if (mode === 'missing' && ranges.length === 2) throw Error('unavailable')
        }
        return f.fetchJson(url, options)
      },
      fetchImpl: (...args) => {
        docs++
        return f.fetchImpl(...args)
      }
    })
    const call = collector.collect(KR, {
      asOf,
      since: from,
      onSource: () => {
        starts++
      }
    })
    if (mode === 'ok') {
      const result = await call
      assert.equal(result.sources.length, 1)
      assert.equal(result.facts.length, 10)
      assert.equal(starts, 1)
      const [older, recent] = ranges.sort()
      assert.equal(older[0], '20261002')
      assert.equal(recent[1], '20261231')
      const day = (s) => Date.parse(s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6))
      assert.equal(day(recent[0]) - day(older[1]), 86400000)
    } else {
      await assert.rejects(call, /ERR_REPORT_SOURCE_UNAVAILABLE/)
      assert.equal(docs, 0)
      assert.equal(starts, 0)
    }
  }
})

test('peer snapshots fetch the comparable quarters, reuse in-flight requests, and ignore a wrong hint', async () => {
  const f = krFixture()
  const records = []
  let phase = 'main',
    startedAtListing
  const collector = createReportEvidenceCollector({
    ...f,
    dartApiKey: 'offline',
    dartCorpMap: { '005930': '00126380' },
    fetchJson: async (url, opts) => {
      const u = new URL(url)
      if (phase !== 'main' && u.pathname.endsWith('list.json')) {
        await new Promise((resolve) => setImmediate(resolve))
        startedAtListing = records.length
      }
      if (u.pathname.endsWith('fnlttSinglAcntAll.json'))
        records.push(u.searchParams.get('bsns_year') + ':' + u.searchParams.get('reprt_code'))
      return f.fetchJson(url, opts)
    }
  })
  const main = await collector.collect(KR, { asOf, since })
  assert.equal(main.facts.length, 10)
  phase = 'peer'
  records.length = 0
  const actual = await collector.snapshot(KR, { asOf, freshSearch: true })
  assert.equal(startedAtListing, 2)
  assert.deepEqual(records.sort(), ['2025:11014', '2026:11014'])
  assert.equal(actual.end, '2026-09-30')
  assert.equal(actual.margin, 50)
  assert.ok(Math.abs(actual.revenueYoY - (100 * (120 - 98)) / 98) < 1e-6)
  records.length = 0
  assert.deepEqual(await collector.snapshot(KR, { asOf }), actual)
  assert.equal(startedAtListing, 0)
  assert.equal(records.length, 2)
  // The reference quarter is ahead of this company's latest filing.
  f.periods.shift()
  records.length = 0
  const late = await collector.snapshot(KR, { asOf, freshSearch: true })
  assert.equal(late.end, '2026-06-30')
  assert.equal(late.margin, 50)
  assert.deepEqual(late, await collector.snapshot(KR, { asOf }))
})

test('incomplete peer accounts fall back without counting a cumulative balance as a quarter', async () => {
  const f = krFixture()
  const requests = []
  const c = createReportEvidenceCollector({
    ...f,
    dartApiKey: 'offline',
    dartCorpMap: { '005930': '00126380' },
    fetchJson: async (url, opts) => {
      const u = new URL(url)
      if (u.pathname.endsWith('fnlttSinglAcntAll.json')) {
        const id = u.searchParams.get('bsns_year') + ':' + u.searchParams.get('reprt_code')
        requests.push(id)
        if (id === '2025:11014') return { status: '013' }
      }
      return f.fetchJson(url, opts)
    }
  })
  const r = await c.snapshot(KR, { asOf })
  assert.equal(r.revenueYoY, null)
  assert.equal(r.margin, 50)
  assert.equal(r.marginYoY, null)
  assert.equal(requests.length, 5)
  assert.equal(new Set(requests).size, requests.length)
})
