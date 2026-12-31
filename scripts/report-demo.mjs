// Fictional SEC and OpenRouter responses for `npm run report -- --demo`.
// No network, keys or charges. Companies, figures and articles are invented.
const json = (value) => Response.json(value)
const companies = {
  1001: {
    name: '가상메모리',
    ticker: 'TEST',
    sic: '3674',
    revenue: [3120, 3210, 3380, 3560, 3940],
    income: [640, 655, 690, 702, 611]
  },
  1002: {
    name: '상대반도체',
    ticker: 'RIVL',
    sic: '3674',
    revenue: [2050, 2110, 2190, 2280, 2420],
    income: [370, 384, 407, 431, 472]
  },
  1003: {
    name: '동종디바이스',
    ticker: 'PEER',
    sic: '3672',
    revenue: [1480, 1500, 1490, 1530, 1570],
    income: [178, 176, 170, 168, 165]
  }
}
const quarters = [
  ['2025-07-01', '2025-09-30', '2025-11-12'],
  ['2025-10-01', '2025-12-31', '2026-02-20'],
  ['2026-01-01', '2026-03-31', '2026-05-13'],
  ['2026-04-01', '2026-06-30', '2026-08-12'],
  ['2026-07-01', '2026-09-30', '2026-11-12']
]
const forms = ['10-Q', '10-K', '10-Q', '10-Q', '10-Q']
const accession = (cik, i) =>
  String(cik).padStart(10, '0') + '-' + quarters[i][2].slice(2, 4) + '-00000' + (i + 1)

const shared = [
  '당사는 서버와 모바일 기기에 쓰이는 메모리 제품을 개발하고 판매합니다.',
  '당사의 제품은 직접 판매망과 유통 협력사를 통해 전 세계 고객에게 공급됩니다.'
]
const previousFiling = [
  ...shared,
  'HBM 수요는 확보한 주문을 바탕으로 연말까지 견조하게 이어질 것으로 예상합니다.',
  '신규 라인은 계획한 일정에 따라 양산을 준비하고 있으며 수율은 목표 수준에 도달했습니다.',
  '당사는 주요 고객과 연간 단위로 공급 가격을 정하고 있어 단기 가격 변동의 영향이 제한적입니다.',
  '범용 메모리의 평균판매단가는 전 분기와 비슷한 수준을 유지했습니다.'
]
const currentFiling = [
  ...shared,
  'HBM 매출은 서버 고객의 주문 확대에 힘입어 전년 같은 분기보다 58% 증가했습니다.',
  '범용 메모리는 모바일 고객의 재고 조정으로 출하량이 감소했습니다.',
  '영업이익 감소는 주로 신규 라인의 초기 가동에 따른 감가상각비 증가와 낮은 수율에 기인합니다.',
  '신규 라인 관련 비용은 이번 분기에 210백만 달러 증가했습니다.',
  'HBM 수요는 확보한 주문을 바탕으로 이어지고 있으나 일부 고객의 일정 조정으로 변동될 수 있습니다.',
  '신규 라인은 양산을 시작했으며 수율은 목표 수준에 도달하지 못해 비용 부담이 이어질 수 있습니다.',
  '당사는 일부 주요 고객과 분기 단위로 공급 가격을 다시 정하기로 하여 가격 변동의 영향이 커질 수 있습니다.',
  '상위 두 고객이 HBM 매출의 대부분을 차지하며 이들의 주문 감소는 실적에 부정적 영향을 줄 수 있습니다.'
]

const articles = [
  {
    url: 'https://news.example.com/2026/12/18/line',
    title: '가상메모리 신규 라인 수율 개선 작업',
    content:
      '2026-12-18 가상메모리가 신규 라인의 공정을 조정해 수율을 높이는 작업에 들어갔다고 밝혔다.'
  },
  {
    url: 'https://biz.example.org/memory-contract',
    title: '서버 고객 메모리 계약 주기 단축',
    content:
      '대형 서버 고객들이 메모리 공급 계약을 분기 단위로 바꾸고 있다. 가상메모리와 상대반도체, 동종디바이스가 이 시장에서 경쟁한다.'
  }
]
const annotations = articles.map((a) => ({ type: 'url_citation', url_citation: a }))

function modelAnswer(body) {
  const name = body.response_format.json_schema.name
  if (name === 'stock_peek_news')
    return {
      items: [
        {
          headline: '신규 라인 수율 개선 작업 시작',
          summary:
            '회사가 공정을 조정한다고 밝혔다. 이번 분기 비용을 늘린 원인을 직접 다루는 소식이다.',
          url: articles[0].url,
          publishedAt: '2026-12-18'
        },
        {
          headline: '서버 고객, 공급 계약을 분기 단위로',
          summary:
            '계약 주기가 짧아지면 가격이 실적에 더 빨리 반영된다. 공시의 새 문구와 같은 방향이다.',
          url: articles[1].url,
          publishedAt: ''
        }
      ]
    }
  if (name === 'stock_peek_peers')
    return {
      items: [
        {
          market: 'US',
          symbol: 'RIVL',
          mention: '상대반도체',
          reason: '같은 서버 고객에게 메모리를 공급한다.',
          url: articles[1].url
        },
        {
          market: 'US',
          symbol: 'PEER',
          mention: '동종디바이스',
          reason: '범용 메모리 시장에서 경쟁한다.',
          url: articles[1].url
        }
      ]
    }
  const prompt = JSON.parse(body.messages.at(-1).content)
  const ref = (phrase) => {
    for (const s of prompt.sources)
      for (const q of s.excerpts)
        if (q.text.includes(phrase)) return { sourceId: s.id, quoteId: q.id }
    throw new Error('ERR_DEMO_EXCERPT')
  }
  const change = (phrase) =>
    prompt.wordingChanges.find((c) => (c.after || c.before).includes(phrase))?.id
  const demand = ref('58%'),
    cost = ref('기인합니다'),
    mobile = ref('재고 조정'),
    pricing = ref('분기 단위로')
  return {
    title: 'HBM은 잘 팔렸지만, 새 공장이 이익을 가져갔다',
    summary:
      '수요에 대한 판단은 맞았습니다. 그러나 새 라인의 비용이 늘어난 매출보다 커서 이익으로 이어지지 않았습니다. 이제 볼 것은 수요가 아니라 수율과 가격 조건입니다.',
    view: {
      verdict: 'revise',
      comment: '수요 부분은 공시로 확인되지만, 매출이 늘면 이익도 는다는 가정이 깨졌습니다.',
      unverified:
        '수율이 언제 목표에 도달하는지, 재협상한 가격이 오르는지 내리는지는 나와 있지 않습니다.',
      revision: 'HBM 수요는 늘고, 새 라인 수율이 올라야 이익도 는다',
      memoMarks: [
        { text: 'HBM 수요가 늘어', kind: 'supported', evidence: demand },
        { text: '이익도 함께 늘 것이다', kind: 'uncertain', evidence: cost }
      ]
    },
    insight: {
      drivers: [
        {
          headline: '새 라인 비용이 매출 증가분을 넘었다',
          body: '회사는 이익 감소의 주된 이유로 새 라인의 감가상각비와 낮은 수율을 들었습니다. 덜 팔려서 생긴 문제가 아닙니다.',
          stance: 'challenges',
          evidence: cost
        },
        {
          headline: 'HBM 매출은 58% 늘었다',
          body: '서버 고객의 주문이 늘었다고 설명합니다. 관점에서 수요에 해당하는 부분은 확인됩니다.',
          stance: 'supports',
          evidence: demand
        },
        {
          headline: '모바일은 고객 재고가 발목을 잡았다',
          body: '범용 메모리 출하가 줄어 HBM의 성장을 일부 상쇄했습니다. 관점에 없던 변수입니다.',
          stance: 'neutral',
          evidence: mobile
        }
      ],
      wording: [
        {
          changeId: change('목표 수준에 도달하지'),
          meaning:
            '수율이 “도달”에서 “미달”로 바뀌었습니다. 비용 부담이 더 이어질 수 있다는 뜻입니다.'
        },
        {
          changeId: change('분기 단위로'),
          meaning:
            '가격을 정하는 주기가 연 단위에서 분기로 짧아졌습니다. 가격이 내리면 바로 실적에 나타납니다.'
        }
      ],
      breakers: [
        {
          condition: '다음 공시에서도 수율이 목표에 못 미친다고 쓴다',
          why: '비용 증가가 초기 문제가 아니라 구조적인 문제라는 뜻이어서, 수요가 늘어도 이익이 늘기 어렵습니다.',
          evidence: cost
        },
        {
          condition: '분기별 재협상 뒤 HBM 판매 가격이 낮아졌다고 밝힌다',
          why: '판매량이 늘어도 매출과 이익이 함께 는다는 연결이 끊어집니다.',
          evidence: pricing
        }
      ]
    },
    citations: {
      title: cost,
      summary: cost,
      comment: cost,
      revision: cost,
      unverified: pricing
    }
  }
}

export const demoFetch = async (url, options) => {
  if (url.includes('company_tickers'))
    return json({
      fields: ['cik', 'name', 'ticker', 'exchange'],
      data: Object.entries(companies).map(([cik, c]) => [Number(cik), c.name, c.ticker, 'DEMO'])
    })
  if (url.includes('/submissions/')) {
    const cik = Number(url.match(/CIK(\d+)/)[1])
    const order = [4, 3, 2, 1, 0]
    return json({
      cik: String(cik),
      name: companies[cik].name,
      sic: companies[cik].sic,
      filings: {
        recent: {
          accessionNumber: order.map((i) => accession(cik, i)),
          form: order.map((i) => forms[i]),
          primaryDocument: order.map(() => 'report.htm'),
          filingDate: order.map((i) => quarters[i][2]),
          reportDate: order.map((i) => quarters[i][1])
        }
      }
    })
  }
  if (url.includes('/companyfacts/')) {
    const cik = Number(url.match(/CIK(\d+)/)[1])
    const units = (values) => ({
      units: {
        USD: values.map((value, i) => ({
          start: quarters[i][0],
          end: quarters[i][1],
          filed: quarters[i][2],
          form: forms[i],
          accn: accession(cik, i),
          val: value * 1_000_000
        }))
      }
    })
    return json({
      cik,
      facts: {
        'us-gaap': {
          Revenues: units(companies[cik].revenue),
          OperatingIncomeLoss: units(companies[cik].income)
        }
      }
    })
  }
  if (url.includes('/Archives/')) {
    const latest = url.includes(accession(1001, 4).replaceAll('-', ''))
    const text = latest ? currentFiling : previousFiling
    return new Response('<html>' + text.map((p) => '<p>' + p + '</p>').join('') + '</html>')
  }
  if (url !== 'https://openrouter.ai/api/v1/chat/completions') throw new Error('ERR_DEMO_URL')
  const content = JSON.stringify(modelAnswer(JSON.parse(options.body)))
  return json({
    usage: { cost: 0.02 },
    choices: [{ finish_reason: 'stop', message: { content, annotations } }]
  })
}

export const demoOptions = {
  demo: true,
  web: true,
  locale: 'ko',
  memo: 'AI 서버로 HBM 수요가 늘어 매출과 이익도 함께 늘 것이다',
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
