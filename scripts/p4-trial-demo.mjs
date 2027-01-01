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
      id: 'ad',
      title: '가상 공시 · 광고 사업 설명',
      url: 'https://dart.fss.or.kr/',
      publishedAt: '2026-11-15',
      text: '검색광고 매출은 늘었다. 회사는 광고 노출 확대를 매출 증가의 배경으로 설명했다. 검색광고 부문의 별도 영업이익은 이 공시에 제시되지 않았다.'
    },
    {
      id: 'results',
      title: '가상 공시 · 분기 실적 설명',
      url: 'https://dart.fss.or.kr/',
      publishedAt: '2026-11-15',
      text: '전체 영업이익은 전년 같은 분기보다 줄었다. 회사는 데이터센터 감가상각비와 인건비 증가를 이익 감소의 배경으로 설명했다.'
    }
  ]
  const q = (sourceId, quote) => ({ sourceId, quote })
  const observed = q(
    'ad',
    '검색광고 매출은 늘었다. 회사는 광고 노출 확대를 매출 증가의 배경으로 설명했다.'
  )
  const explanation = q(
    'results',
    '전체 영업이익은 전년 같은 분기보다 줄었다. 회사는 데이터센터 감가상각비와 인건비 증가를 이익 감소의 배경으로 설명했다.'
  )
  const costs = q(
    'results',
    '회사는 데이터센터 감가상각비와 인건비 증가를 이익 감소의 배경으로 설명했다.'
  )
  const unknown = q('ad', '검색광고 부문의 별도 영업이익은 이 공시에 제시되지 않았다.')
  const periods = ['3Q25', '4Q25', '1Q26', '2Q26', '3Q26']
  const starts = ['2025-07-01', '2025-10-01', '2026-01-01', '2026-04-01', '2026-07-01']
  const ends = ['2025-09-30', '2025-12-31', '2026-03-31', '2026-06-30', '2026-09-30']
  const facts = [
    ...[31000, 32500, 33800, 35200, 36500].map((v, i) => ({
      id: 'r' + i,
      label: '매출액',
      metric: 'revenue',
      scope: 'CFS',
      period: periods[i],
      value: v * 100000000,
      unit: 'KRW',
      sourceId: 'results',
      basis: 'quarter',
      start: starts[i],
      end: ends[i]
    })),
    ...[5200, 5500, 5100, 4700, 4200].map((v, i) => ({
      id: 'p' + i,
      label: '영업이익',
      metric: 'operatingIncome',
      scope: 'CFS',
      period: periods[i],
      value: v * 100000000,
      unit: 'KRW',
      sourceId: 'results',
      basis: 'quarter',
      start: starts[i],
      end: ends[i]
    }))
  ]
  const narrative = {
    title: '검색광고는 성장했지만 이익은 감소',
    summary:
      '검색광고 매출은 늘었지만 전체 영업이익은 줄었다. 회사는 비용 증가를 이익 감소의 배경으로 설명했다.',
    view: {
      verdict: 'revise',
      comment: '광고 매출 증가와 달리 전체 이익 개선은 아직 확인되지 않는다.',
      unverified: '검색광고만의 영업이익은 제공된 공시에서 확인되지 않는다.',
      support: [observed],
      reconsider: [explanation, costs],
      supportNote: {
        headline: '검색광고 매출 증가는 확인',
        body: '회사는 광고 노출 확대를 매출 증가의 배경으로 들었다. 매출이 늘 것이라는 관점과 부합하지만, 이익 개선까지 보여주지는 않는다.',
        evidence: observed
      },
      reconsiderNote: {
        headline: '전체 이익은 비용과 함께 점검',
        body: '전체 영업이익은 전년보다 줄었다. 회사는 감가상각비와 인건비 증가를 배경으로 설명했다. 광고 매출 증가가 이익으로 이어졌는지는 별도로 확인해야 한다.',
        evidence: explanation
      },
      memoMarks: [
        { text: '검색광고 매출이 늘었다', kind: 'supported', evidence: observed },
        { text: '전체 영업이익 개선', kind: 'uncertain', evidence: explanation }
      ],
      revision: '광고 매출과 전체 이익의 변화를 따로 확인한다.'
    },
    checkpoints: [
      {
        when: '다음 실적 발표',
        check: '전체 이익은 회복되는가?',
        meaning: '매출 성장과 비용 변화를 함께 확인한다.',
        evidence: costs
      },
      {
        when: '부문별 공시',
        check: '광고 이익이 공개되는가?',
        meaning: '공개되면 광고 성장의 수익성을 점검한다.',
        evidence: unknown
      }
    ],
    conclusion: '광고 매출 성장은 확인됐지만 이익 개선은 더 지켜본다.',
    citations: {
      title: explanation,
      summary: observed,
      comment: explanation,
      revision: explanation,
      unverified: unknown,
      conclusion: explanation
    }
  }
  const html = renderTrialReport({
    company: '예시기업 A · 가상 데이터',
    asOf: '2026-12-31',
    locale: 'ko',
    memo: '검색광고 매출이 늘었다. 이 흐름이 전체 영업이익 개선으로 이어질 것이다.',
    localContext: {
      quantity: '10주',
      avgPrice: '162,000원',
      observedSince: '2026. 10. 3',
      version: 'v2',
      memoDate: '2026-12-01',
      latestVersion: 'v3',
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
