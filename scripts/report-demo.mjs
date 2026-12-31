// Fictional SEC and OpenRouter responses for `npm run report -- --demo`.
// No network, keys or charges. Companies, figures and articles are invented.
const acc = '0000320193-26-000001',
  J = (o) => Response.json(o)
const c = { filed: '2026-11-20', form: '10-Q', accn: acc }
const q = [
  ['2025-07-01', '2025-09-30', 100, 18],
  ['2025-10-01', '2025-12-31', 104, 19],
  ['2026-01-01', '2026-03-31', 108, 21],
  ['2026-04-01', '2026-06-30', 113, 22],
  ['2026-07-01', '2026-09-30', 120, 20]
]
const art = (u, t, x) => ({ type: 'url_citation', url_citation: { url: u, title: t, content: x } })
const A = art(
  'https://news.example.com/2026/12/20/a',
  '가상전자',
  '가상전자 신규 공급 계약. 상대전자와 동종반도체가 경쟁한다.'
)
export const demoFetch = async (url, o) => {
  if (url.includes('company_tickers'))
    return J({
      fields: ['cik', 'name', 'ticker', 'exchange'],
      data: [
        [320193, '가상전자', 'TEST', 'N'],
        [2, '상대전자', 'RIVL', 'N'],
        [3, '동종반도체', 'PEER', 'N']
      ]
    })
  if (url.includes('/submissions/')) {
    const n = +url.match(/CIK(\d+)/)[1]
    return J({
      cik: String(n),
      name: { 320193: '가상전자', 2: '상대전자', 3: '동종반도체' }[n],
      sic: n == 3 ? '7370' : '3674',
      filings: {
        recent: {
          accessionNumber: [acc],
          form: ['10-Q'],
          primaryDocument: ['t.htm'],
          filingDate: ['2026-11-20'],
          reportDate: ['2026-09-30']
        }
      }
    })
  }
  if (url.includes('/companyfacts/')) {
    const u = (i) => ({
      units: { USD: q.map((r) => ({ ...c, start: r[0], end: r[1], val: r[i] * 1e6 })) }
    })
    return J({ cik: 320193, facts: { 'us-gaap': { Revenues: u(2), OperatingIncomeLoss: u(3) } } })
  }
  if (url.includes('/Archives/'))
    return new Response(
      '<html><p>매출은 증가했습니다. 영업이익은 감소했습니다. 신제품 수요가 매출을 이끌었습니다.</p></html>'
    )
  if (url !== 'https://openrouter.ai/api/v1/chat/completions') throw new Error('ERR_DEMO_URL')
  const b = JSON.parse(o.body),
    n = b.response_format.json_schema.name
  const m = (x, an = [A]) =>
    J({
      usage: { cost: 0.02 },
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(x), annotations: an } }]
    })
  const url_ = A.url_citation.url
  if (n === 'stock_peek_news')
    return m(
      {
        items: [
          {
            headline: '신규 공급 계약 체결',
            summary: '기사는 회사가 새 공급 계약을 맺었다고 전했다. 계약 규모는 공개되지 않았다.',
            url: url_,
            publishedAt: '2026-12-20'
          },
          {
            headline: '생산 시설 투자 검토',
            summary: '기사에 따르면 회사는 생산 시설 투자를 검토하고 있다.',
            url: 'https://biz.example.org/b',
            publishedAt: ''
          }
        ]
      },
      [A, art('https://biz.example.org/b', '투자', '투자 검토')]
    )
  if (n === 'stock_peek_peers')
    return m({
      items: [
        {
          market: 'US',
          symbol: 'PEER',
          mention: '동종반도체',
          reason: '같은 고객사에 부품을 공급하는 것으로 소개됐다.',
          url: url_
        },
        {
          market: 'US',
          symbol: 'RIVL',
          mention: '상대전자',
          reason: '같은 제품군에서 경쟁하는 회사로 소개됐다.',
          url: url_
        }
      ]
    })
  const p = JSON.parse(b.messages.at(-1).content),
    r = { sourceId: p.sources[0].id, quoteId: p.sources[0].excerpts[0].id }
  return m({
    title: '매출은 늘고 이익은 줄었다',
    summary:
      '신제품 수요로 매출이 증가했지만 영업이익은 감소했습니다. 매출 성장만으로 관점을 확인하기는 이릅니다.',
    view: {
      verdict: 'revise',
      support: [r],
      reconsider: [r],
      supportNote: {
        headline: '신제품이 매출을 이끌었다',
        body: '회사는 신제품 수요가 매출을 이끌었다고 설명했습니다. 수요 증가 관점과 맞습니다.',
        evidence: r
      },
      reconsiderNote: {
        headline: '이익은 함께 늘지 않았다',
        body: '영업이익이 감소해 매출 증가가 이익으로 이어졌는지는 더 확인해야 합니다.',
        evidence: r
      },
      memoMarks: [{ text: '매출이 늘고', kind: 'supported', evidence: r }],
      changes: [],
      comment: '매출 근거는 맞지만 이익 근거는 반대입니다.',
      unverified: '이익 감소가 일시적인지는 이 공시로 확인되지 않습니다.',
      revision: '매출과 이익률을 함께 확인한다'
    },
    checkpoints: [
      {
        when: '다음 분기',
        check: '이익률 회복 여부',
        meaning: '회복되면 관점의 근거가 강해집니다',
        evidence: r
      }
    ],
    conclusion: '매출보다 이익률을 먼저 확인할 때입니다',
    citations: { title: r, summary: r, comment: r, conclusion: r, revision: r, unverified: r }
  })
}

export const demoOptions = {
  demo: true,
  web: true,
  locale: 'ko',
  memo: '신제품 수요로 매출이 늘고 이익도 함께 늘 것이다',
  stock: { market: 'US', symbol: 'TEST', key: 'US:TEST' }
}
export const demoConfig = {
  openrouter: 'demo',
  dart: 'demo',
  model: 'demo/demo',
  agent: 'StockPeek demo demo@example.com',
  maxCallMicroUsd: 500_000
}
export const demoNow = () => new Date('2026-12-31T12:00:00.000Z')
