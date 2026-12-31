// Fictional, offline layout example. No API calls or real company claims.
import { writeFile } from 'node:fs/promises'
import { renderTrialReport } from '../server/p4/reportTrial.js'

const out = process.argv[2]
if (!out) {
  process.stderr.write('Usage: node scripts/p4-trial-demo.mjs <new-output.html>\\n')
  process.exitCode = 2
} else {
  const sources = [
    {
      id: 'demo',
      title: '가상 공시 예시 (실제 공시가 아닙니다)',
      url: 'https://dart.fss.or.kr/',
      publishedAt: '2026-11-15',
      text: '매출은 늘었지만 영업이익은 줄었다. 회사는 비용 증가를 이익 감소의 배경으로 설명했다. 광고 부문만의 영업이익은 이 자료에 없다.'
    }
  ]
  const q = (quote) => ({ sourceId: 'demo', quote })
  const observed = q('매출은 늘었지만 영업이익은 줄었다.')
  const explanation = q('회사는 비용 증가를 이익 감소의 배경으로 설명했다.')
  const unknown = q('광고 부문만의 영업이익은 이 자료에 없다.')
  const periods = ['3Q25', '4Q25', '1Q26', '2Q26', '3Q26']
  const starts = ['2025-07-01', '2025-10-01', '2026-01-01', '2026-04-01', '2026-07-01']
  const ends = ['2025-09-30', '2025-12-31', '2026-03-31', '2026-06-30', '2026-09-30']
  const facts = [
    ...[31000, 32500, 33800, 35200, 36500].map((v, i) => ({
      id: 'r' + i,
      label: '매출액',
      period: periods[i],
      value: v * 100000000,
      unit: 'KRW',
      sourceId: 'demo',
      basis: 'quarter',
      start: starts[i],
      end: ends[i]
    })),
    ...[5200, 5500, 5100, 4700, 4200].map((v, i) => ({
      id: 'p' + i,
      label: '영업이익',
      period: periods[i],
      value: v * 100000000,
      unit: 'KRW',
      sourceId: 'demo',
      basis: 'quarter',
      start: starts[i],
      end: ends[i]
    }))
  ]
  const narrative = {
    title: '매출은 늘었지만 영업이익은 감소',
    summary: '매출은 늘었지만 영업이익은 줄었다. 회사는 비용 증가를 이익 감소의 배경으로 설명했다.',
    view: {
      verdict: 'revise',
      comment: '매출 증가만으로 이익 증가까지 확인할 수 없어 관점을 일부 보완한다.',
      unverified: '광고 사업만의 이익 변화는 제공된 자료에서 확인되지 않는다.',
      support: [observed],
      reconsider: [explanation],
      revision: '매출 성장과 이익 회복을 따로 확인한다.'
    },
    checkpoints: [
      {
        when: '다음 실적 발표',
        check: '영업이익은 회복되는가?',
        meaning: '회복되면 이익 증가 전제를 다시 점검한다.',
        evidence: observed
      }
    ],
    conclusion: '매출 증가와 이익 회복은 나누어 확인한다.',
    citations: {
      title: observed,
      summary: explanation,
      comment: observed,
      revision: observed,
      unverified: unknown,
      conclusion: observed
    }
  }
  const html = renderTrialReport({
    company: '예시기업 A · 가상 데이터',
    asOf: '2026-12-31',
    locale: 'ko',
    memo: '매출과 광고 사업의 이익이 함께 늘 것이다.',
    localContext: {
      quantity: '10주',
      avgPrice: '162,000원',
      observedSince: '2026. 10. 3',
      memoMarks: [
        { text: '매출', kind: 'supported' },
        { text: '광고 사업의 이익', kind: 'uncertain' }
      ],
      history: [
        {
          version: 'v1',
          date: '2026. 8. 8',
          text: '매출이 늘면 이익도 증가할 것이다.',
          reason: '실적 발표 후 관점 수정'
        }
      ]
    },
    sources,
    facts,
    narrative
  })
  await writeFile(out, html, { flag: 'wx' })
}
