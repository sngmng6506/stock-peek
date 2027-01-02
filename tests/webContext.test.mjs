import { renderTrialPdf } from '../src/shared/trialPdf.js'
// Offline only: every upstream response is mocked.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  confirmedDate,
  createOfficialCompanyLookup,
  createWebContextProvider,
  WEB_MAX_TOKENS,
  WEB_PLUGIN
} from '../server/p4/webContext.js'
import { normalizeWebContext } from '../server/p4/reportTrial.js'
import { cappedModelFetch } from '../stockpeek-proxy/functions/api/report.js'
import { createReportService } from '../server/p4/reportService.js'
import { buildTrialBody, normalizeTrialResult } from '../src/shared/trialClient.js'
import { trialReportHtml } from '../src/shared/trialLocal.js'
import { configFrom, createFetchers, generateReport, parseArgs } from '../scripts/report-run.mjs'
import { demoConfig, demoFetch, demoNow, demoOptions } from '../scripts/report-demo.mjs'

const asOf = '2026-12-31T12:00:00.000Z'
const stock = { market: 'US', symbol: 'TEST', key: 'US:TEST' }
const article = {
  url: 'https://news.example.com/2026/12/20/orders',
  title: 'Example Corp wins orders',
  content: 'Example Corp reported 12 new orders. Rival Inc competes in the same market.'
}
const annotate = (c) => ({ type: 'url_citation', url_citation: c })
const reply = (items, { cost = 0.01, annotations = [annotate(article)] } = {}) =>
  Response.json({
    usage: { cost },
    choices: [
      { finish_reason: 'stop', message: { content: JSON.stringify({ items }), annotations } }
    ]
  })
const newsItem = {
  headline: 'New orders',
  summary: 'The article reports 12 orders.',
  url: article.url,
  publishedAt: '2026-12-20'
}
const peer = {
  market: 'US',
  symbol: 'RIVL',
  mention: 'Rival Inc',
  reason: 'Competes in the same market.',
  url: article.url
}
const lookup = async (_market, symbol) =>
  ({
    TEST: { name: 'Example Corp', industry: '367' },
    RIVL: { name: 'Rival Inc', industry: '367' }
  })[symbol] || null
function provider({ cache, news = [newsItem], peers = [peer], options, find = lookup } = {}) {
  const sent = []
  const web = createWebContextProvider({
    cache,
    apiKey: 'offline',
    model: 'offline/test',
    lookup: find,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body)
      sent.push(body)
      return reply(
        body.response_format.json_schema.name === 'stock_peek_news' ? news : peers,
        options
      )
    }
  })
  return { web, sent }
}
const collect = (web) => web.collect({ stock, company: 'Example Corp', locale: 'en', asOf })

test('web context keeps only cited news and officially listed companies', async () => {
  const { web, sent } = provider({
    news: [
      newsItem,
      { ...newsItem, url: 'https://invented.example.com/a' },
      { ...newsItem, summary: 'The article reports 99 orders.' }
    ],
    peers: [
      { ...peer, symbol: 'FAKE' },
      { ...peer, symbol: 'TEST' },
      { ...peer, mention: 'Unmentioned Ltd' },
      peer
    ]
  })
  const { context, charges } = await collect(web)
  assert.deepEqual(charges, [0.01, 0.01])
  assert.equal(context.news.length, 1)
  assert.equal(context.news[0].publishedAt, '2026-12-20')
  assert.deepEqual(
    context.peers.map((p) => [p.symbol, p.name, p.sameIndustry]),
    [['RIVL', 'Rival Inc', true]]
  )
  assert.deepEqual(context.issues, [])
  assert.deepEqual(sent[0].plugins, [WEB_PLUGIN])
})

test('failed or uncited searches are failures, not an empty news claim', async () => {
  const uncited = await collect(provider({ options: { annotations: [] } }).web)
  assert.deepEqual(uncited.context.issues, ['news', 'peers'])
  const down = createWebContextProvider({
    apiKey: 'offline',
    model: 'offline/test',
    lookup,
    fetchImpl: async () => {
      throw new Error('network')
    }
  })
  const failed = await collect(down)
  assert.deepEqual(failed.charges, [null, null])
  assert.deepEqual(failed.context.issues, ['news', 'peers'])
  const registry = await collect(
    provider({
      find: async () => {
        throw new Error('down')
      }
    }).web
  )
  assert.deepEqual(registry.context.issues, ['peers'])
  assert.equal(registry.context.news.length, 1)
})

test('publication dates need support in the cited page; stale news is dropped', async () => {
  const cited = (text) => ({ url: 'https://example.com/a', text })
  assert.equal(confirmedDate('2026-12-20', cited('December 20, 2026')), '2026-12-20')
  assert.equal(confirmedDate('2026-12-02', cited('2026년 12월 2일')), '2026-12-02')
  assert.equal(confirmedDate('2026-12-02', cited('2026.12.20')), null)
  assert.equal(confirmedDate('2026-02-31', cited('2026-02-31')), null)
  const old = { ...article, url: 'https://news.example.com/2025/01/10/old' }
  const { web } = provider({
    news: [{ ...newsItem, url: old.url, publishedAt: '2025-01-10' }],
    options: { annotations: [annotate(old), annotate(article)] }
  })
  const { context } = await collect(web)
  assert.equal(context.news.length, 0)
  assert.ok(!context.issues.includes('news'))
})

test('a fully rejected search is visible, but a genuinely empty search is not an error', async () => {
  const rejected = await collect(
    provider({
      news: [{ ...newsItem, summary: 'Unsupported 99 orders.' }],
      peers: [{ ...peer, mention: 'Uncited competitor' }]
    }).web
  )
  assert.deepEqual(rejected.context, { news: [], peers: [], issues: ['news', 'peers'] })
  const unusable = await collect(
    provider({
      news: [{ ...newsItem, summary: 'A'.repeat(111) }],
      peers: [{ ...peer, reason: 'B'.repeat(91) }]
    }).web
  )
  assert.deepEqual(unusable.context, rejected.context)
  const none = await collect(provider({ news: [], peers: [] }).web)
  assert.deepEqual(none.context, { news: [], peers: [], issues: [] })
})

test('normalization rejects unsafe links and advice', () => {
  const news = (extra) => ({ news: [{ ...newsItem, ...extra }], peers: [], issues: [] })
  assert.equal(normalizeWebContext(null), null)
  for (const url of ['javascript:alert(1)', 'http://example.com/', 'https://127.0.0.1/a'])
    assert.equal(normalizeWebContext(news({ url })).news.length, 0)
  assert.equal(normalizeWebContext(news({ summary: '지금 매수하세요' })).news.length, 0)
  assert.throws(() => normalizeWebContext({ news: 'x' }), /ERR_REPORT_WEB/)
})

test('official lookup matches the exact ticker and code in SEC and OpenDART', async () => {
  const find = createOfficialCompanyLookup({
    secUserAgent: 'test test@example.com',
    dartApiKey: 'offline',
    resolveDartCorpCode: async () => '00126380',
    fetchJson: async (url) =>
      url.includes('company_tickers')
        ? { fields: ['cik', 'name', 'ticker', 'exchange'], data: [[320193, 'X', 'TEST', 'N']] }
        : url.includes('/submissions/')
          ? { cik: '0000320193', name: 'Example Corp', sic: '3674' }
          : {
              status: '000',
              stock_code: '005930',
              stock_name: '예시전자',
              corp_name: '예시전자(주)',
              induty_code: '264'
            }
  })
  assert.deepEqual(await find('US', 'TEST'), { name: 'Example Corp', industry: '367' })
  assert.equal(await find('US', 'NOPE'), null)
  assert.deepEqual(await find('KR', '005930'), { name: '예시전자', industry: '264' })
  assert.equal(await find('KR', '000660'), null)
})

test('web search is refused unless enabled, exact and within the call limit', async () => {
  const url = 'https://openrouter.ai/api/v1/chat/completions'
  const base = { promptPrice: 1, completionPrice: 2, maxCallMicroUsd: 100000 }
  const body = {
    model: 'offline/test',
    max_tokens: WEB_MAX_TOKENS,
    stream: false,
    plugins: [WEB_PLUGIN],
    messages: []
  }
  let count = 0
  const send = (config, data) =>
    cappedModelFetch(
      async () => (count++, Response.json({})),
      config,
      'offline/test'
    )(url, {
      method: 'POST',
      body: JSON.stringify(data)
    })
  await assert.rejects(send(base, body), /COST_CONFIG/)
  const on = { ...base, webEnabled: true }
  await send(on, body)
  await assert.rejects(
    send(on, { ...body, plugins: [{ ...WEB_PLUGIN, max_results: 50 }] }),
    /COST_CONFIG/
  )
  await assert.rejects(send({ ...on, maxCallMicroUsd: 50000 }, body), /COST_CONFIG/)
  assert.equal(count, 1)
})

const source = {
  id: 'sec:0000320193-26-000001',
  title: 'SEC Form 10-Q',
  url: 'https://www.sec.gov/Archives/edgar/data/320193/000032019326000001/test.htm',
  publishedAt: '2026-12-01T00:00:00.000Z',
  text: 'Revenue increased. Operating income declined.'
}
const quote = { sourceId: source.id, quote: 'Revenue increased.' }
const draft = {
  title: 'Revenue review',
  summary: 'Revenue increased.',
  view: {
    verdict: 'maintain',
    support: [quote],
    reconsider: [],
    supportNote: { headline: 'Revenue', body: 'Revenue increased.', evidence: quote },
    reconsiderNote: null,
    comment: 'Revenue increased.',
    revision: '',
    unverified: ''
  },
  checkpoints: [],
  conclusion: 'Review the filing.',
  citations: { title: quote, summary: quote, comment: quote, conclusion: quote }
}
async function serve(webContext) {
  let finished
  const service = createReportService({
    collector: {
      collect: async () => ({
        company: 'Example Corp',
        sources: [source],
        facts: [],
        coverage: { status: 'ok', issues: [] }
      })
    },
    narrate: async () => ({ draft, usage: { costUsd: 0.02 } }),
    ledger: {
      maxCallMicroUsd: 100000,
      reservedCalls: 4,
      claim: async () => ({ kind: 'new', payloadHash: 'x' }),
      finish: async (_a, _b, _c, entry) => {
        finished = entry
      }
    },
    webContext,
    now: () => new Date(asOf)
  })
  const body = buildTrialBody({
    stock,
    memo: { text: 'Revenue will grow' },
    locale: 'en',
    requestId: '7fdaf030-1c19-4bce-87a1-888888888888'
  })
  const report = normalizeTrialResult(await service('subject', body), body)
  return { report, finished }
}

test('web items reach the rendered report, stay separate and yield space first', async () => {
  const { web, sent } = provider()
  const { report, finished } = await serve(web)
  assert.equal(finished.costMicroUsd, 40000)
  assert.doesNotMatch(JSON.stringify(sent), /Revenue will grow/)
  const html = trialReportHtml(report)
  assert.match(html, /Related news/)
  assert.match(html, /Rival Inc/)
  assert.doesNotMatch(trialReportHtml({ ...report, renderLevel: 5 }), /Related news/)
})

test('a failed search keeps the filing report, visible notice and full reservation', async () => {
  const { report, finished } = await serve({
    calls: 2,
    collect: async () => {
      throw new Error('down')
    }
  })
  assert.equal(finished.state, 'done')
  assert.equal(finished.costMicroUsd, 220000)
  assert.match(trialReportHtml(report), /Could not be retrieved/)
})

test('local command parses tickers and blocks unexpected hosts', async () => {
  assert.equal(parseArgs(['005930']).stock.key, 'KR:005930')
  assert.equal(parseArgs(['nvda']).stock.key, 'US:NVDA')
  assert.equal(parseArgs(['--check']).check, true)
  assert.throws(() => parseArgs([]), /ERR_USAGE/)
  assert.throws(() => parseArgs(['NVDA', 'x'.repeat(151)]), /ERR_USAGE/)
  const { official, model } = createFetchers(async () => Response.json({}))
  await assert.rejects(official('https://example.com/'), /ERR_FETCH_HOST/)
  await assert.rejects(model('https://example.com/'), /ERR_FETCH_HOST/)
})

test('keyless demo runs the whole local pipeline on fictional responses', async () => {
  const { result } = await generateReport({
    options: demoOptions,
    config: demoConfig,
    fetchImpl: demoFetch,
    now: demoNow
  })
  assert.equal(result.webContext.news.length, 2)
  assert.equal(result.webContext.peers.length, 2)
  assert.equal(result.webContext.peers[0].metrics.revenueYoY.toFixed(1), '18.0')
  assert.equal(result.comparison.status, 'ok')
  const html = trialReportHtml(result)
  for (const s of [
    '동종 기업 비교',
    '지난 공시와 달라진 점',
    '다음 공시에서 확인할 점',
    '감가상각비'
  ])
    assert.ok(html.includes(s), s)
  const metrics = html.match(/<div class="highlights">(.*?)<\/div><\/div>/s)[1]
  assert.match(metrics, /매출.*?\+26.3%.*?영업이익.*?−4.5%.*?영업이익률.*?15.5%.*?−5.0%p/s)
  assert.ok(html.indexOf('class="highlights"') < html.indexOf('class="paper"'))
  for (const entry of [...result.webContext.news, ...result.webContext.peers]) {
    assert.ok(html.includes(entry.url))
  }
  const { result: plain } = await generateReport({
    options: { ...demoOptions, memo: 'PRIVATE TEST' },
    config: demoConfig,
    fetchImpl: demoFetch,
    now: demoNow
  })
  assert.deepEqual(plain.narrative, result.narrative)
  assert.doesNotMatch(html, /나의 투자 관점|이 관점이 틀렸다고 볼 조건|PRIVATE TEST/)
  assert.equal(plain.narrative.view.verdict, 'defer')
  assert.match(trialReportHtml(plain), /다음 공시에서 확인할 점/)
})

test('local command explains each AI failure without exposing the key', async () => {
  const run = async (reply) => {
    const messages = []
    await assert.rejects(
      generateReport({
        options: demoOptions,
        config: demoConfig,
        now: demoNow,
        onModelError: (m) => messages.push(m),
        fetchImpl: (url, init) => (url.includes('openrouter') ? reply() : demoFetch(url, init))
      })
    )
    return messages.join('\n')
  }
  const timeout = await run(async () => {
    throw new DOMException('late', 'TimeoutError')
  })
  assert.match(timeout, /제한 시간/)
  const page = async () => new Response('<html>', { headers: { 'content-type': 'text/html' } })
  assert.match(await run(page), /OpenRouter가 아닌 응답/)
  const upstream = await run(async () =>
    Response.json({ error: { message: 'bad key sk-or-v1-secret' } }, { status: 401 })
  )
  assert.match(upstream, /HTTP 401: bad key \[key\]/)
  assert.doesNotMatch(upstream, /secret/)
})

test('public search cache reuses citations, isolates language and charges only misses', async () => {
  const entries = new Map()
  const cache = {
    match: async (key) => entries.get(key)?.clone(),
    put: async (key, value) => entries.set(key, value)
  }
  const { web, sent } = provider({ cache })
  const first = await collect(web)
  assert.deepEqual(first.charges, [0.01, 0.01])
  assert.deepEqual([...entries.values()].map((v) => v.headers.get('cache-control')).sort(), [
    'public, max-age=3600',
    'public, max-age=604800'
  ])
  const second = await collect(provider({ cache }).web)
  assert.deepEqual(second.context, first.context)
  assert.deepEqual(second.charges, [0, 0])
  await web.collect({ stock, company: 'Example Corp', locale: 'ko', asOf })
  assert.equal(sent.length, 4)
  for (const [k, v] of entries) {
    assert.doesNotMatch(k + (await v.clone().text()), /Bearer|offline|Revenue will grow/)
    const data = await v.json()
    entries.set(k, Response.json({ ...data, saved: 0 }))
  }
  assert.deepEqual((await collect(web)).charges, first.charges)
})

test('cache failure does not retry or discard paid searches', async () => {
  const down = async () => {
    throw Error('cache unavailable')
  }
  const { web, sent } = provider({ cache: { match: down, put: down } })
  const { context, charges } = await collect(web)
  assert.equal(sent.length, 2)
  assert.equal(context.news.length, 1)
  assert.deepEqual(charges, [0.01, 0.01])
})

test('parallel web charges settle even when narration fails', async () => {
  let started = false,
    finished
  const service = createReportService({
    collector: {
      collect: async () => ({
        company: 'Example Corp',
        sources: [source],
        facts: [],
        coverage: { status: 'ok', issues: [] }
      })
    },
    narrate: async () => {
      await Promise.resolve()
      if (!started) throw Error('not parallel')
      throw Object.assign(Error('failed'), { usage: { costUsd: 0.02 } })
    },
    ledger: {
      maxCallMicroUsd: 100000,
      reservedCalls: 4,
      claim: async () => ({ kind: 'new', payloadHash: 'x' }),
      finish: async (_a, _b, _c, e) => {
        finished = e
      }
    },
    webContext: {
      collect: async () => {
        started = true
        return { charges: [0.01, 0.01] }
      }
    },
    now: () => new Date(asOf)
  })
  const body = buildTrialBody({
    stock,
    memo: { text: 'Revenue will grow' },
    locale: 'en',
    requestId: '7fdaf030-1c19-4bce-87a1-888888888888'
  })
  await assert.rejects(service('subject', body), /ERR_REPORT_GENERATION/)
  assert.equal(finished.costMicroUsd, 40000)
  assert.equal(finished.state, 'failed')
})

test('repeat reports refresh filing lists, share only public inputs and keep narration personal', async () => {
  const map = new Map(),
    urls = [],
    models = []
  const publicCache = {
    match: async (key) => map.get(key)?.clone(),
    put: async (key, res) => map.set(key, res)
  }
  const run = () =>
    generateReport({
      options: demoOptions,
      config: { ...demoConfig, publicCache, webModel: 'offline/search' },
      now: demoNow,
      fetchImpl: async (url, init) => {
        urls.push(url)
        if (init?.body) models.push(JSON.parse(init.body).model)
        return demoFetch(url, init)
      }
    })
  const first = await run()
  assert.equal(first.costUsd, 0.06)
  assert.equal(models.filter((m) => m === 'offline/search').length, 2)
  assert.ok(urls.some((u) => u.includes('/Archives/')))
  urls.length = models.length = 0
  const second = await run()
  assert.deepEqual(second.result, first.result)
  assert.equal(second.costUsd, 0.02)
  assert.deepEqual(models, [demoConfig.model])
  assert.ok(urls.some((u) => u.includes('/submissions/')))
  assert.ok(!urls.some((u) => u.includes('/Archives/') || u.includes('/companyfacts/')))
  for (const entry of map.values())
    assert.ok(!(await entry.clone().text()).includes(demoOptions.memo))
})

test('fast CLI selects the measured route only by opt-in and keeps operator mappings', () => {
  const env = {
    OPENROUTER_API_KEY: 'offline',
    DART_API_KEY: 'offline',
    DART_CORP_MAP_JSON: '{"005930":"00126380"}',
    REPORT_MODEL: 'operator/model',
    REPORT_WEB_MODEL: 'operator/web'
  }
  const defaults = configFrom(env, parseArgs(['005930']))
  assert.equal(defaults.model, 'operator/model')
  assert.equal(defaults.webModel, 'operator/web')
  const fast = configFrom(env, parseArgs(['--fast', '005930']))
  assert.equal(fast.model, 'google/gemini-3.5-flash-lite')
  assert.equal(fast.webModel, fast.model)
  assert.equal(fast.dartCorpMap['005930'], '00126380')
  assert.throws(() => configFrom({ ...env, DART_CORP_MAP_JSON: '[]' }), /ERR_CONFIG/)
})

test('only redundant links to the cited article can be unwrapped and remaining numbers still need support', async () => {
  const markdown = (url, n) => ({
    ...newsItem,
    summary: '[Journal](' + url + ') reported ' + n + ' orders.'
  })
  const { web } = provider({
    news: [
      markdown('https://news.example.com/different', 12),
      markdown(article.url, 99),
      markdown(article.url, 12)
    ]
  })
  const { context } = await collect(web)
  assert.deepEqual(context.news, [{ ...newsItem, summary: 'Journal reported 12 orders.' }])
})

test('start peer search once after a verified source, retain costs if collection or news fails', async () => {
  for (const mode of ['done', 'failed', 'news unavailable', 'no filing', 'overrun']) {
    const { web, sent } = provider({ options: { cost: mode === 'overrun' ? 0.11 : 0.01 } })
    const providerWithError =
      mode === 'news unavailable'
        ? {
            ...web,
            collect: async () => {
              throw Error('unavailable')
            }
          }
        : web
    let entry
    const generate = createReportService({
      now: () => new Date(asOf),
      webContext: providerWithError,
      collector: {
        collect: async (_stock, { onSource }) => {
          onSource({ ...source, url: 'https://other.example.org/' }, 'invalid')
          onSource({ ...source, publishedAt: '2020-01-01T00:00:00.000Z' }, 'old')
          await Promise.resolve()
          assert.equal(sent.length, 0)
          if (mode === 'no filing')
            return { sources: [], facts: [], coverage: { status: 'no_new_filings', issues: [] } }
          onSource(source, 'Example Corp')
          onSource(source, 'Example Corp')
          await Promise.resolve()
          assert.deepEqual(
            sent.map((r) => r.response_format.json_schema.name),
            ['stock_peek_peers']
          )
          if (mode === 'failed' || mode === 'overrun') throw Error('ERR_REPORT_SOURCE_UNAVAILABLE')
          return {
            company: 'Example Corp',
            sources: [source],
            facts: [],
            coverage: { status: 'ok', issues: [] }
          }
        }
      },
      narrate: async () => ({ draft, usage: { costUsd: 0.02 } }),
      ledger: {
        maxCallMicroUsd: 100000,
        reservedCalls: 4,
        claim: async () => ({ kind: 'new', payloadHash: 'x' }),
        finish: async (_s, _id, _h, e) => {
          entry = e
        }
      }
    })
    const body = buildTrialBody({
      stock,
      memo: { text: 'PRIVATE MEMO' },
      locale: 'en',
      requestId: '7fdaf030-1c19-4bce-87a1-888888888888'
    })
    const run = generate('subject', body)
    if (mode === 'failed') await assert.rejects(run, /ERR_REPORT_SOURCE_UNAVAILABLE/)
    else if (mode === 'overrun') await assert.rejects(run, /ERR_REPORT_COST_EXCEEDED/)
    else await run
    assert.equal(
      entry.costMicroUsd,
      { 'no filing': 0, done: 40000, failed: 10000, 'news unavailable': 130000, overrun: 400001 }[
        mode
      ],
      mode
    )
    assert.equal(sent.length, mode === 'done' ? 2 : mode === 'no filing' ? 0 : 1)
    assert.doesNotMatch(JSON.stringify(sent), /PRIVATE MEMO/)
  }
})

test('retry a priced citation rejection once, never retry an unknown charge', async () => {
  for (const known of [false, true]) {
    let entry,
      attempts = 0
    const service = createReportService({
      now: () => new Date(asOf),
      collector: {
        collect: async () => ({
          company: 'Example Corp',
          sources: [source],
          facts: [],
          coverage: { status: 'ok', issues: [] }
        })
      },
      narrate: async (input) => {
        if (++attempts === 1)
          throw Object.assign(Error('ERR_REPORT_CITATION'), {
            usage: { costUsd: known ? 0.01 : null }
          })
        assert.equal(input.feedback, 'ERR_REPORT_CITATION')
        return { draft, usage: { costUsd: 0.02 } }
      },
      ledger: {
        maxCallMicroUsd: 100000,
        claim: async () => ({ kind: 'new', payloadHash: 'x' }),
        finish: async (_s, _id, _h, e) => {
          entry = e
        }
      }
    })
    const input = buildTrialBody({
      stock,
      memo: { text: 'Revenue will grow' },
      locale: 'en',
      requestId: '7fdaf030-1c19-4bce-87a1-888888888888'
    })
    const result = service('test', input)
    if (known) await result
    else await assert.rejects(result, /ERR_REPORT_COST_UNKNOWN/)
    assert.equal(entry.costMicroUsd, known ? 30000 : 200000)
    assert.equal(attempts, known ? 2 : 1)
  }
})

test('local comparison pairs a note with cited findings and keeps private markup inert', async () => {
  const { result } = await generateReport({
    options: demoOptions,
    config: demoConfig,
    fetchImpl: demoFetch,
    now: demoNow
  })
  const render = (text, locale = 'ko') =>
    trialReportHtml({ ...result, locale, localContext: { note: { text, date: '2026-09-15' } } })
  assert.doesNotMatch(trialReportHtml(result), /class="note-pair"/)
  const pair = render(demoOptions.memo).match(/<section class="note-pair">(.*?)<\/section>/s)[1]
  assert.match(pair, /HBM 매출은 전년 동기보다 58%/)
  assert.match(pair, /회사 전체 영업이익은 전년 동기보다 4.5% 줄었습니다/)
  assert.match(pair, /href="#src-/)
  assert.match(render('항공유 가격'), /직접 관련된 내용/)
  for (const lang of ['ko', 'ja', 'en', 'ar']) {
    const html = render('<script>alert(1)</script>', lang)
    assert.match(html, /&lt;script&gt;/)
    assert.doesNotMatch(html, /<script>|class="verdict"/)
  }
})

test('B layout survives a one-page archive reprint without changing the saved data', async () => {
  const { result } = await generateReport({
    options: demoOptions,
    config: demoConfig,
    fetchImpl: demoFetch,
    now: demoNow
  })
  const report = {
    ...result,
    localContext: { note: { text: demoOptions.memo, date: '2026-09-15' } },
    renderLevel: 1
  }
  const original = structuredClone(report)
  const pdf = (n) =>
    Buffer.from('%PDF-1.7\n/Type /Pages /Count ' + n + '\n' + '/Type /Page\n'.repeat(n) + '%%EOF')
  const seen = []
  const output = await renderTrialPdf(report, async (html, level) => {
    seen.push(level)
    assert.match(html, /class="highlights"/)
    assert.match(html, /class="note-pair"/)
    assert.match(html, /background:#e7f1ff/)
    assert.match(html, /class="changes"/)
    assert.match(html, /class="bridge"/)
    assert.ok(html.includes(demoOptions.memo))
    return pdf(seen.length === 1 ? 2 : 1)
  })
  assert.equal(seen[0], 1)
  assert.ok(seen[1] > 1)
  assert.equal(output.content, trialReportHtml(output.report))
  assert.equal(output.report.renderLevel, seen[1])
  assert.equal(output.pages, 1)
  assert.deepEqual(report, original)
  await assert.rejects(
    renderTrialPdf(report, async () => pdf(2)),
    /ERR_TRIAL_PAGE_LIMIT/
  )
  await assert.rejects(
    renderTrialPdf(report, async () => Buffer.from('not PDF')),
    /ERR_TRIAL_PDF/
  )
})
