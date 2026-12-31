// Offline, fictional report fixtures. No credentials, network calls or real company data.
// Usage: node scripts/build-report-samples.mjs <output-directory>
// Render the resulting HTML with WeasyPrint (see docs/report-feature-release.md).
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { renderTrialReport } from '../server/p4/reportTrial.js'

const out = process.argv[2]
if (!out) throw new Error('Pass an output directory')
await mkdir(out, { recursive: true })
const fixtures = {
  ko: {
    company: '예시기업 A · 가상 데이터',
    title: '광고 매출은 늘고 이익은 감소',
    memo: '광고 매출이 늘었다. 이 흐름이 전체 영업이익 개선으로 이어질 것이다.',
    ad: '광고 매출은 늘었다. 회사는 광고 상품 확대를 매출 증가의 배경으로 설명했다.',
    results: '전체 영업이익은 줄었다. 회사는 비용 증가를 이익 감소의 배경으로 설명했다.',
    unknown: '광고 부문의 영업이익은 이 공시에 제시되지 않았다.',
    summary:
      '광고 매출은 늘었지만 전체 영업이익은 줄었다. 회사는 비용 증가를 이익 감소의 배경으로 설명했다.',
    comment: '광고 매출 증가만으로 전체 이익 개선을 확인하기는 어렵다.',
    unverified: '광고 부문만의 영업이익은 이 공시에서 확인되지 않는다.',
    supportHead: '광고 매출 증가를 확인',
    supportBody:
      '회사는 광고 상품 확대를 매출 증가의 배경으로 들었다. 매출이 늘었다는 관점과 부합하지만 이익 증가까지 뜻하지는 않는다.',
    reconsiderHead: '전체 이익은 비용과 함께 점검',
    reconsiderBody:
      '전체 영업이익은 줄었다. 회사는 비용 증가를 배경으로 설명했다. 광고 매출이 이익 개선으로 이어지는지는 더 살펴봐야 한다.',
    revision: '광고 매출과 전체 이익을 나누어 확인한다.',
    when: '다음 실적 발표',
    check: '이익이 회복되는가?',
    meaning: '매출과 비용의 변화를 함께 확인한다.',
    conclusion: '광고 성장은 확인됐지만 이익 개선은 더 지켜본다.',
    mark1: '광고 매출이 늘었다',
    mark2: '전체 영업이익 개선',
    rev: '매출액',
    op: '영업이익',
    source1: '가상 공시 · 광고 사업 설명',
    source2: '가상 공시 · 분기 실적',
    local: {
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
    }
  },
  en: {
    company: 'Example Company A · Fictional data',
    title: 'Ad sales rise, profit falls',
    memo: 'Ad sales are growing. This will lead to higher operating profit overall.',
    ad: 'Ad sales rose. The company attributed the rise to an expanded range of ad products.',
    results: 'Operating profit fell. The company attributed the decline to higher costs.',
    unknown: 'This filing does not disclose operating profit for the ad segment.',
    summary:
      'Ad sales rose, but overall operating profit fell. The company cited higher costs as the reason for the decline.',
    comment: 'Higher ad sales alone do not establish an improvement in overall profit.',
    unverified: 'The filing does not disclose operating profit for the ad segment.',
    supportHead: 'Ad sales growth confirmed',
    supportBody:
      'More ad products supported sales, the company said. This does not establish higher profit.',
    reconsiderHead: 'Check costs alongside profit',
    reconsiderBody: 'The company cited higher costs. Check whether ad growth lifts profit.',
    revision: 'Track ad sales and profit separately.',
    when: 'Next earnings release',
    check: 'Profit recovery?',
    meaning: 'Check changes in both sales and costs.',
    conclusion: 'Ad growth is clear; profit recovery is not.',
    mark1: 'Ad sales are growing',
    mark2: 'higher operating profit',
    rev: 'Revenue',
    op: 'Operating profit',
    source1: 'Fictional filing · Ad business',
    source2: 'Fictional filing · Quarterly results',
    local: {
      quantity: '10 shares',
      avgPrice: 'KRW 162,000',
      observedSince: 'Oct 3, 2026',
      version: 'v2',
      memoDate: '2026-12-01',
      latestVersion: 'v3',
      history: [
        {
          version: 'v1',
          date: 'Aug 8, 2026',
          text: 'Higher sales should bring higher profit.',
          reason: 'Revised after earnings'
        }
      ]
    }
  },
  ja: {
    company: '例示企業A・架空データ',
    title: '広告売上は増加、利益は減少',
    memo: '広告売上が増えた。この流れは全体の営業利益改善につながるだろう。',
    ad: '広告売上は増加した。会社は広告商品の拡充を増収の背景として説明した。',
    results: '全体の営業利益は減少した。会社は費用の増加を減益の背景として説明した。',
    unknown: 'この開示には広告部門の営業利益は記載されていない。',
    summary:
      '広告売上は増加したが、全体の営業利益は減少した。会社は費用増加を減益の背景として説明した。',
    comment: '広告売上の増加だけでは全体の利益改善は確認できない。',
    unverified: '広告部門だけの営業利益は、この開示では確認できない。',
    supportHead: '広告売上の増加を確認',
    supportBody:
      '会社は広告商品の拡充を増収の背景として挙げた。売上増加という見方と合致するが、利益増加まで示すものではない。',
    reconsiderHead: '費用とともに全体利益を確認',
    reconsiderBody:
      '全体の営業利益は減少した。会社は費用増加を背景として挙げた。広告売上が利益改善につながるかを確認する。',
    revision: '広告売上と全体利益を分けて確認する。',
    when: '次回の決算発表',
    check: '利益は回復するか',
    meaning: '売上と費用の変化を併せて確認する。',
    conclusion: '広告の成長は確認できたが、利益改善は要確認。',
    mark1: '広告売上が増えた',
    mark2: '全体の営業利益改善',
    rev: '売上高',
    op: '営業利益',
    source1: '架空の開示・広告事業',
    source2: '架空の開示・四半期業績',
    local: {
      quantity: '10株',
      avgPrice: '162,000ウォン',
      observedSince: '2026年10月3日',
      version: 'v2',
      memoDate: '2026-12-01',
      latestVersion: 'v3',
      history: [
        {
          version: 'v1',
          date: '2026年8月8日',
          text: '売上が増えれば利益も増えるだろう。',
          reason: '決算発表後に修正'
        }
      ]
    }
  },
  ar: {
    company: 'الشركة أ · بيانات افتراضية',
    title: 'نمو الإعلان وتراجع الربح',
    memo: 'ارتفعت مبيعات الإعلان. سيؤدي ذلك إلى تحسن الربح التشغيلي الكلي.',
    ad: 'ارتفعت مبيعات الإعلان. عزت الشركة الزيادة إلى توسيع منتجات الإعلان.',
    results: 'انخفض الربح التشغيلي الكلي. عزت الشركة الانخفاض إلى ارتفاع التكاليف.',
    unknown: 'لا يفصح هذا التقرير عن الربح التشغيلي لقطاع الإعلان.',
    summary:
      'ارتفعت مبيعات الإعلان، لكن الربح التشغيلي الكلي انخفض. وعزت الشركة الانخفاض إلى ارتفاع التكاليف.',
    comment: 'نمو مبيعات الإعلان وحده لا يثبت تحسن الربح الكلي.',
    unverified: 'لا يفصح التقرير عن ربح قطاع الإعلان بشكل منفصل.',
    supportHead: 'تأكد نمو مبيعات الإعلان',
    supportBody: 'عزت الشركة نمو المبيعات لتوسيع الإعلان. لا يثبت ذلك تحسن الربح.',
    reconsiderHead: 'مراجعة الربح والتكاليف',
    reconsiderBody:
      'عزت الشركة تراجع الربح إلى ارتفاع التكاليف. يلزم التحقق من أثر الإعلان على الربح.',
    revision: 'متابعة مبيعات الإعلان والربح بشكل منفصل.',
    when: 'النتائج القادمة',
    check: 'هل يتعافى الربح؟',
    meaning: 'مراجعة تغير المبيعات والتكاليف معاً.',
    conclusion: 'نمو الإعلان واضح، والربح يحتاج متابعة.',
    mark1: 'ارتفعت مبيعات الإعلان',
    mark2: 'تحسن الربح التشغيلي الكلي',
    rev: 'الإيرادات',
    op: 'الربح التشغيلي',
    source1: 'إفصاح افتراضي · الإعلان',
    source2: 'إفصاح افتراضي · النتائج',
    local: {
      quantity: '10 أسهم',
      avgPrice: '162,000 وون',
      observedSince: '3 أكتوبر 2026',
      version: 'v2',
      memoDate: '2026-12-01',
      latestVersion: 'v3',
      history: [
        {
          version: 'v1',
          date: '8 أغسطس 2026',
          text: 'زيادة المبيعات سترفع الربح.',
          reason: 'مراجعة بعد النتائج'
        }
      ]
    }
  }
}
const starts = ['2025-07-01', '2025-10-01', '2026-01-01', '2026-04-01', '2026-07-01']
const ends = ['2025-09-30', '2025-12-31', '2026-03-31', '2026-06-30', '2026-09-30']
const periods = ['Q3 25', 'Q4 25', 'Q1 26', 'Q2 26', 'Q3 26']
for (const [locale, f] of Object.entries(fixtures)) {
  const sources = [
    {
      id: 'ad',
      title: f.source1,
      url: 'https://dart.fss.or.kr/',
      publishedAt: '2026-11-15',
      text: f.ad
    },
    {
      id: 'results',
      title: f.source2,
      url: 'https://dart.fss.or.kr/',
      publishedAt: '2026-11-15',
      text: f.results + ' ' + f.unknown
    }
  ]
  const q = (sourceId, quote) => ({ sourceId, quote })
  const ad = q('ad', f.ad),
    result = q('results', f.results),
    unknown = q('results', f.unknown)
  const facts = [
    ...[31000, 32500, 33800, 35200, 36500].map((v, i) => ({
      id: 'r' + i,
      label: f.rev,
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
      label: f.op,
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
    title: f.title,
    summary: f.summary,
    view: {
      verdict: 'revise',
      comment: f.comment,
      unverified: f.unverified,
      support: [ad],
      reconsider: [result],
      supportNote: { headline: f.supportHead, body: f.supportBody, evidence: ad },
      reconsiderNote: { headline: f.reconsiderHead, body: f.reconsiderBody, evidence: result },
      memoMarks: [
        { text: f.mark1, kind: 'supported', evidence: ad },
        { text: f.mark2, kind: 'uncertain', evidence: result }
      ],
      revision: f.revision
    },
    checkpoints: [{ when: f.when, check: f.check, meaning: f.meaning, evidence: result }],
    conclusion: f.conclusion,
    citations: {
      title: result,
      summary: result,
      comment: result,
      revision: result,
      unverified: unknown,
      conclusion: result
    }
  }
  const html = renderTrialReport({
    company: f.company,
    asOf: '2026-12-31',
    locale,
    memo: f.memo,
    facts,
    sources,
    narrative,
    localContext: f.local
  })
  const sampleLabel = { ko: '견본', en: 'Sample', ja: '見本', ar: 'نموذج' }[locale]
  await writeFile(
    join(out, 'trial-sample-' + locale + '.html'),
    html.replace('</span><span>2026-12-31', ' · ' + sampleLabel + '</span><span>2026-12-31')
  )
}
