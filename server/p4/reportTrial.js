// Local-only trial renderer. The model supplies prose, never HTML or financial data.
// Source matching is a provenance check, not proof that a conclusion follows from a quote.
const fail = (code) => {
  throw new Error('ERR_REPORT_' + code)
}
const clean = (s) => String(s).normalize('NFKC').replace(/\s+/gu, ' ').trim()
const length = (s) => Array.from(s).length
const text = (s, max, optional = false) => {
  if (optional && (s == null || s === '')) return ''
  if (typeof s !== 'string' || !clean(s) || length(clean(s)) > max) fail('TEXT')
  return clean(s)
}
const esc = (s) =>
  String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
const opinions = ['maintain', 'revise', 'reset', 'defer']
const forbidden =
  /(?:매수|매도|목표\s*주가|비중\s*(?:확대|축소|조절)|수익률\s*예측|저평가|고평가|buy\s+(?:the\s+)?(?:stock|shares)|sell\s+(?:the\s+)?(?:stock|shares)|price\s+target|strong\s+buy|買い推奨|売り推奨|目標株価|توصية\s+بال(?:شراء|بيع))/iu
const numberTokens = (s) => clean(s).match(/[-+]?\d[\d,]*(?:\.\d+)?%?/gu) || []
const normNumber = (s) => s.replaceAll(',', '').replace(/^\+/, '')

function safeUrl(s) {
  try {
    const u = new URL(s)
    if (
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      u.port ||
      !['www.sec.gov', 'dart.fss.or.kr'].includes(u.hostname)
    )
      fail('URL')
    return u.href
  } catch {
    fail('URL')
  }
}

// DART filing dates represent midnight Seoul time. Keeping the UTC slice
// in the reference list would display the preceding calendar day.
export function filingDay(source) {
  const date = source.publishedAt
  return source.url?.startsWith('https://dart.fss.or.kr/') && Number.isFinite(Date.parse(date))
    ? new Date(Date.parse(date) + 9 * 3600000).toISOString().slice(0, 10)
    : date.slice(0, 10)
}

// Caller must retrieve the source text from a trusted official filing, not from model output.
function contextOf({ sources = [], financialSources = [], facts = [], memo = '' } = {}) {
  if (
    !Array.isArray(sources) ||
    sources.length > 8 ||
    !Array.isArray(financialSources) ||
    financialSources.length > 9 ||
    !Array.isArray(facts) ||
    facts.length > 250
  )
    fail('CONTEXT')
  const byId = new Map()
  for (const src of sources) {
    if (!src || typeof src.id !== 'string' || !src.id || byId.has(src.id)) fail('SOURCE')
    const item = {
      id: src.id,
      title: text(src.title, 250),
      url: safeUrl(src.url),
      publishedAt: text(src.publishedAt, 40),
      text: typeof src.text === 'string' ? clean(src.text) : ''
    }
    if (item.text.length > 2_000_000 || !Number.isFinite(Date.parse(item.publishedAt)))
      fail('SOURCE')
    byId.set(item.id, item)
  }
  // Historical financial sources carry metadata only. They may be linked in
  // charts but cannot substantiate generated prose: their text is empty.
  const financialIds = new Set()
  for (const src of financialSources) {
    if (!src || typeof src.id !== 'string' || !src.id || financialIds.has(src.id)) fail('SOURCE')
    financialIds.add(src.id)
    const item = {
      id: src.id,
      title: text(src.title, 250),
      url: safeUrl(src.url),
      publishedAt: text(src.publishedAt, 40),
      text: ''
    }
    if (!Number.isFinite(Date.parse(item.publishedAt))) fail('SOURCE')
    const existing = byId.get(item.id)
    if (existing) {
      if (
        existing.title !== item.title ||
        existing.url !== item.url ||
        existing.publishedAt !== item.publishedAt
      )
        fail('SOURCE')
    } else byId.set(item.id, item)
  }
  const factIds = new Set()
  const normalizedFacts = facts.map((f) => {
    if (
      !f ||
      typeof f.id !== 'string' ||
      !f.id ||
      factIds.has(f.id) ||
      !byId.has(f.sourceId) ||
      typeof f.value !== 'number' ||
      !Number.isFinite(f.value)
    )
      fail('FACT')
    const sourceIds = f.sourceIds == null ? [f.sourceId] : f.sourceIds
    if (
      !Array.isArray(sourceIds) ||
      !sourceIds.length ||
      sourceIds.length > 3 ||
      new Set(sourceIds).size !== sourceIds.length ||
      !sourceIds.includes(f.sourceId) ||
      sourceIds.some((id) => !byId.has(id))
    )
      fail('FACT')
    factIds.add(f.id)
    return {
      id: f.id,
      label: text(f.label, 60),
      period: text(f.period, 30),
      value: f.value,
      unit: text(f.unit, 30),
      sourceId: f.sourceId,
      sourceIds: [...sourceIds],
      basis: f.basis,
      start: f.start,
      end: f.end,
      scope: f.scope,
      metric: f.metric
    }
  })
  return { byId, facts: normalizedFacts, memo: text(memo, 150, true) }
}

function prose(s, max, ctx, optional = false) {
  const out = text(s, max, optional)
  if (forbidden.test(out)) fail('ADVICE')
  // Numbers in generated prose must occur verbatim in retrieved text or a code-derived fact.
  // This deliberately rejects rewritten/rounded numbers. It cannot verify semantic entailment.
  const allowed = new Set()
  for (const src of ctx.byId.values())
    for (const n of numberTokens(src.text)) allowed.add(normNumber(n))
  for (const f of ctx.facts) {
    allowed.add(normNumber(String(f.value)))
    for (const n of numberTokens(f.period)) allowed.add(normNumber(n))
  }
  for (const n of numberTokens(out)) if (!allowed.has(normNumber(n))) fail('NUMBER')
  return out
}

function citation(c, ctx) {
  if (!c || !ctx.byId.has(c.sourceId)) fail('CITATION')
  const quote = text(c.quote, 300)
  if (!ctx.byId.get(c.sourceId).text.includes(quote)) fail('QUOTE')
  return { sourceId: c.sourceId, quote }
}

function evidence(list, ctx) {
  if (!Array.isArray(list) || list.length > 3) fail('CITATION')
  return list.map((c) => citation(c, ctx))
}

// A mark is tied to a unique, literal substring of the user's memo and an
// excerpt on the matching side. This checks provenance, not entailment.
function memoAnnotations(list, support, reconsider, unknown, ctx) {
  if (list == null) return []
  if (!Array.isArray(list) || list.length > 2) fail('MARK')
  const spans = []
  const out = list.map((m) => {
    if (!m || !['supported', 'uncertain'].includes(m.kind)) fail('MARK')
    const phrase = text(m.text, 42)
    const start = ctx.memo.indexOf(phrase)
    if (start < 0 || ctx.memo.indexOf(phrase, start + phrase.length) >= 0) fail('MARK')
    const evidence = citation(m.evidence, ctx)
    const allowed = m.kind === 'supported' ? support : [...reconsider, unknown].filter(Boolean)
    if (!allowed.some((c) => c.sourceId === evidence.sourceId && c.quote === evidence.quote))
      fail('MARK')
    spans.push({ start, end: start + phrase.length })
    return { text: phrase, kind: m.kind, evidence }
  })
  spans.sort((a, b) => a.start - b.start)
  if (spans.some((s, i) => i > 0 && s.start < spans[i - 1].end)) fail('MARK')
  return out
}

// Explanatory prose must be linked to an excerpt already assigned to this side
// of the comparison. Provenance is not proof of the prose's interpretation.
function editorialNote(note, side, ctx) {
  if (note == null) {
    if (side.length) fail('NOTE')
    return null
  }
  if (!note || typeof note !== 'object' || !side.length) fail('NOTE')
  const evidence = citation(note.evidence, ctx)
  if (!side.some((c) => c.sourceId === evidence.sourceId && c.quote === evidence.quote))
    fail('NOTE')
  return {
    headline: prose(note.headline, 28, ctx),
    body: prose(note.body, length(ctx.memo) > 90 ? 75 : 90, ctx),
    evidence
  }
}

function editorialChanges(list, ctx) {
  if (list == null) return []
  if (!Array.isArray(list) || list.length > 3) fail('NOTE')
  return list.map((n) => ({
    headline: prose(n?.headline, 28, ctx),
    body: prose(n?.body, 90, ctx),
    evidence: citation(n?.evidence, ctx)
  }))
}

/**
 * Validate model prose against separately retrieved evidence. A matching quote is
 * necessary but not sufficient to establish a claim: human review remains required.
 * Missing evidence downgrades a positive/negative judgment to "defer".
 */
const STANCES = ['supports', 'challenges', 'neutral']
export function normalizeComparison(raw) {
  if (raw == null) return null
  if (
    !['ok', 'unavailable'].includes(raw.status) ||
    typeof raw.currentId !== 'string' ||
    typeof raw.previous?.id !== 'string' ||
    !Array.isArray(raw.changes) ||
    raw.changes.length > 14 ||
    !Number.isFinite(Date.parse(raw.previous.publishedAt))
  )
    fail('COMPARISON')
  const ids = new Set()
  return {
    status: raw.status,
    currentId: raw.currentId,
    previous: {
      id: raw.previous.id,
      title: text(raw.previous.title, 250),
      url: safeUrl(raw.previous.url),
      publishedAt: raw.previous.publishedAt
    },
    changes: raw.changes.map((c) => {
      if (
        !/^w\d{1,2}$/.test(c?.id || '') ||
        ids.has(c.id) ||
        !['changed', 'new', 'removed'].includes(c.kind) ||
        (c.kind === 'new') !== (c.before == null) ||
        (c.kind === 'removed') !== (c.after == null)
      )
        fail('COMPARISON')
      ids.add(c.id)
      return {
        id: c.id,
        kind: c.kind,
        before: c.before == null ? null : text(c.before, 240),
        after: c.after == null ? null : text(c.after, 240)
      }
    })
  }
}

// Keep the repair detector and final validation on the same numeric rule.
function numbersInQuote(value, quote) {
  const allowed = new Set(numberTokens(quote).map(normNumber))
  return numberTokens(value).every((n) => allowed.has(normNumber(n)))
}

export function needsFindingRepair(value, quote) {
  return forbidden.test(clean(value)) || !numbersInQuote(value, quote)
}

// Findings explained by the model. A number in a finding must be in the exact
// excerpt cited for that finding, not merely somewhere in the filing.
function insightOf(raw, ctx, comparison) {
  if (raw == null) return null
  const cited = (value, max, evidence) => {
    const out = prose(value, max, ctx)
    if (!numbersInQuote(out, evidence.quote)) fail('NUMBER')
    return out
  }
  if (
    !Array.isArray(raw.drivers) ||
    !raw.drivers.length ||
    raw.drivers.length > 3 ||
    !Array.isArray(raw.wording) ||
    raw.wording.length > 3 ||
    !Array.isArray(raw.breakers) ||
    raw.breakers.length > 2
  )
    fail('INSIGHT')
  const drivers = raw.drivers.map((d) => {
    if (!STANCES.includes(d?.stance)) fail('INSIGHT')
    const evidence = citation(d.evidence, ctx)
    return {
      headline: cited(d.headline, 44, evidence),
      body: cited(d.body, 180, evidence),
      stance: ctx.memo ? d.stance : 'neutral',
      evidence
    }
  })
  const changes = new Map((comparison?.changes || []).map((c) => [c.id, c]))
  const used = new Set()
  const wording = raw.wording.map((w) => {
    if (!changes.has(w?.changeId) || used.has(w.changeId)) fail('INSIGHT')
    used.add(w.changeId)
    const c = changes.get(w.changeId)
    return {
      changeId: w.changeId,
      meaning: cited(w.meaning, 130, { quote: (c.before || '') + ' ' + (c.after || '') })
    }
  })
  const breakers = raw.breakers.map((b) => {
    const evidence = citation(b?.evidence, ctx)
    return {
      condition: cited(b.condition, 100, evidence),
      why: cited(b.why, 130, evidence),
      evidence
    }
  })
  return { drivers, wording, breakers }
}

export function validateTrialNarrative(draft, input) {
  const ctx = contextOf(input)
  const insight = insightOf(draft?.insight, ctx, normalizeComparison(input.comparison))
  if (!draft || !draft.view || !opinions.includes(draft.view.verdict)) fail('SCHEMA')
  const support = evidence(draft.view.support || [], ctx)
  const reconsider = evidence(draft.view.reconsider || [], ctx)
  let verdict = draft.view.verdict
  if (
    !ctx.memo ||
    (verdict === 'maintain' && !support.length) ||
    (verdict === 'reset' && !reconsider.length) ||
    (verdict === 'revise' && !support.length && !reconsider.length)
  )
    verdict = 'defer'
  // Each generated narrative block must point to an exact source excerpt.
  // Matching establishes provenance only, not semantic entailment.
  const citations = {}
  for (const key of ['title', 'summary', 'comment', ...(insight ? [] : ['conclusion'])])
    citations[key] = citation(draft.citations?.[key], ctx)
  if (draft.view.revision) citations.revision = citation(draft.citations?.revision, ctx)
  if (draft.view.unverified) citations.unverified = citation(draft.citations?.unverified, ctx)
  const revision = prose(draft.view.revision || '', insight ? 64 : 42, ctx, true)
  if (revision && !['revise', 'reset'].includes(verdict)) fail('REVISION')
  if (!Array.isArray(draft.checkpoints) || draft.checkpoints.length > 3) fail('CHECKPOINT')
  const checkpoints = draft.checkpoints.map((c) => ({
    when: prose(c.when, 24, ctx),
    check: prose(c.check, 18, ctx),
    meaning: prose(c.meaning, 38, ctx),
    evidence: citation(c.evidence, ctx)
  }))
  return {
    title: prose(draft.title, insight ? 44 : 28, ctx),
    summary: prose(draft.summary, insight ? 220 : 130, ctx),
    view: {
      verdict,
      support,
      reconsider,
      supportNote: insight ? null : editorialNote(draft.view.supportNote, support, ctx),
      reconsiderNote: insight ? null : editorialNote(draft.view.reconsiderNote, reconsider, ctx),
      memoMarks: memoAnnotations(
        draft.view.memoMarks,
        support,
        reconsider,
        citations.unverified,
        ctx
      ),
      changes: editorialChanges(draft.view.changes, ctx),
      comment: prose(draft.view.comment, insight ? 150 : 90, ctx),
      unverified: prose(draft.view.unverified || '', insight ? 130 : 90, ctx, true),
      revision: ['revise', 'reset'].includes(verdict) ? revision : ''
    },
    checkpoints,
    citations,
    conclusion: insight ? '' : prose(draft.conclusion, 45, ctx),
    ...(insight ? { insight } : {})
  }
}

// Same-period comparison is computed in code. Nonpositive base makes percentage
// growth ambiguous; leave it unavailable rather than manufacture a percentage.
export function compareFactValues(current, previous) {
  if (!Number.isFinite(current) || !Number.isFinite(previous)) fail('FACT')
  return previous > 0 ? (100 * (current - previous)) / previous : null
}

const labels = {
  ko: [
    'AI 리포트',
    '실적 추이',
    '투자 관점 점검',
    '부합하는 근거',
    '재검토할 부분',
    '체크포인트',
    '총평',
    '자료',
    '용어',
    '유지',
    '일부 보완',
    '재설정',
    '판단 보류'
  ],
  en: [
    'AI report',
    'Financial trends',
    'Perspective review',
    'Supporting evidence',
    'Reconsiderations',
    'Checkpoints',
    'Conclusion',
    'Sources',
    'Terms',
    'Maintain',
    'Revise in part',
    'Reassess',
    'Insufficient evidence'
  ],
  ja: [
    'AIレポート',
    '業績推移',
    '見方の点検',
    '合致する根拠',
    '再検討する点',
    '確認事項',
    '総評',
    '資料',
    '用語',
    '維持',
    '一部補足',
    '再検討',
    '判断保留'
  ],
  ar: [
    'تقرير الذكاء الاصطناعي',
    'اتجاهات الأداء',
    'مراجعة المنظور',
    'الأدلة المؤيدة',
    'نقاط المراجعة',
    'نقاط التحقق',
    'الخلاصة',
    'المصادر',
    'المصطلحات',
    'إبقاء',
    'تعديل جزئي',
    'إعادة تقييم',
    'أدلة غير كافية'
  ]
}

const editorial = {
  ko: {
    majorChanges: '주요 변화',
    marginName: '영업이익률',
    report: '몰래주식 AI 리포트',
    perspective: '나의 투자 관점',
    supported: '근거와 부합',
    uncertain: '추가 확인',
    reason: '판단 이유',
    revision: '수정안',
    unknown: '이 자료로 확인되지 않은 점',
    excerpt: '공시 원문',
    history: '이전 관점',
    quantity: '보유 수량',
    average: '평단가',
    since: '관찰 시작',
    terms: '용어',
    sources: '자료',
    latest: '최근',
    missing: '확인된 실적 데이터 없음',
    yoy: '1년 전 같은 분기와 비교',
    qoq: '바로 앞 분기와 비교',
    pp: '두 비율의 차이',
    margin: '영업이익 ÷ 매출',
    calculated: '증감률은 같은 기준의 분기 수치로 계산'
  },
  en: {
    majorChanges: 'Key changes',
    marginName: 'Operating margin',
    report: 'Stock Peek AI report',
    perspective: 'My perspective',
    supported: 'Consistent with evidence',
    uncertain: 'Needs checking',
    reason: 'Reason for assessment',
    revision: 'Suggested revision',
    unknown: 'Not established by these sources',
    excerpt: 'Filing excerpt',
    history: 'Previous perspectives',
    quantity: 'Shares held',
    average: 'Average cost',
    since: 'Observed since',
    terms: 'Terms',
    sources: 'Sources',
    latest: 'Latest',
    missing: 'No verified financial data',
    yoy: 'Compared with the same quarter a year earlier',
    qoq: 'Compared with the previous quarter',
    pp: 'Difference between percentages',
    margin: 'Operating income divided by revenue',
    calculated: 'Changes calculated from comparable quarters'
  },
  ja: {
    majorChanges: '主な変化',
    marginName: '営業利益率',
    report: 'Stock Peek AIレポート',
    perspective: '自分の見方',
    supported: '根拠と整合',
    uncertain: '追加確認',
    reason: '判断理由',
    revision: '修正案',
    unknown: 'この資料では確認できない点',
    excerpt: '開示原文',
    history: '以前の見方',
    quantity: '保有数量',
    average: '平均取得価格',
    since: '観察開始',
    terms: '用語',
    sources: '出典',
    latest: '最新',
    missing: '確認済みの業績データなし',
    yoy: '前年同期との比較',
    qoq: '前四半期との比較',
    pp: '比率の差',
    margin: '営業利益 ÷ 売上高',
    calculated: '比較可能な四半期から計算'
  },
  ar: {
    majorChanges: 'التغيرات الرئيسية',
    marginName: 'هامش الربح التشغيلي',
    report: 'تقرير Stock Peek',
    perspective: 'منظوري',
    supported: 'يتفق مع الأدلة',
    uncertain: 'يحتاج إلى تحقق',
    reason: 'سبب التقييم',
    revision: 'التعديل المقترح',
    unknown: 'ما لم تثبته هذه المصادر',
    excerpt: 'مقتطف من الإفصاح',
    history: 'المنظورات السابقة',
    quantity: 'الأسهم المملوكة',
    average: 'متوسط التكلفة',
    since: 'بداية المتابعة',
    terms: 'المصطلحات',
    sources: 'المصادر',
    latest: 'الأحدث',
    missing: 'لا توجد بيانات مالية مؤكدة',
    yoy: 'مقارنة بالربع نفسه من العام السابق',
    qoq: 'مقارنة بالربع السابق',
    pp: 'الفرق بين النسبتين',
    margin: 'الربح التشغيلي ÷ الإيرادات',
    calculated: 'محسوب من أرباع قابلة للمقارنة'
  }
}
// Coverage is a controlled vocabulary. Never print raw provider errors or
// internal diagnostics in a report.
const coverageText = {
  ko: [
    '일부 데이터 미반영',
    '일부 공시의 정확한 공개 시각은 확인되지 않았습니다.',
    '일부 공시 원문을 불러오지 못했습니다.',
    '일부 실적 데이터를 확인하지 못했습니다.',
    '일부 데이터를 확인하지 못했습니다.'
  ],
  en: [
    'Partial coverage',
    'Exact publication times were unavailable for some filings.',
    'Some filing text could not be retrieved.',
    'Some financial data could not be verified.',
    'Some data could not be verified.'
  ],
  ja: [
    '一部のデータを未反映',
    '一部の開示の正確な公開時刻は確認できません。',
    '一部の開示本文を取得できませんでした。',
    '一部の業績データを確認できませんでした。',
    '一部のデータを確認できませんでした。'
  ],
  ar: [
    'تغطية جزئية',
    'تعذر التحقق من وقت نشر بعض الإفصاحات بدقة.',
    'تعذر جلب نص بعض الإفصاحات.',
    'تعذر التحقق من بعض البيانات المالية.',
    'تعذر التحقق من بعض البيانات.'
  ]
}
function coverageNotice(coverage, lang) {
  if (coverage?.status !== 'partial') return ''
  const t = coverageText[lang],
    codes = Array.isArray(coverage.issues) ? coverage.issues : []
  const groups = new Set(
    codes.map((code) =>
      code === 'ERR_REPORT_DATE_PRECISION'
        ? 1
        : code === 'ERR_REPORT_FILING_TEXT' || code === 'ERR_REPORT_SOURCE_UNAVAILABLE'
          ? 2
          : code === 'ERR_REPORT_FINANCIALS_UNAVAILABLE' || /^ERR_(DART|SEC|FACTS)_/.test(code)
            ? 3
            : 4
    )
  )
  if (!groups.size) groups.add(4)
  return (
    '<div class="coverage"><b>' +
    esc(t[0]) +
    '</b><p>' +
    [...groups].map((i) => esc(t[i])).join(' ') +
    '</p></div>'
  )
}

// Pick one scale for the whole chart. Locale-dependent compact notation can
// produce long words (notably in Arabic), which overlap in a narrow SVG.
function chartScale(rows, lang) {
  const max = Math.max(...rows.map((f) => Math.abs(f.value)))
  const unit = rows.at(-1).unit
  if (lang === 'ko' && unit === 'KRW' && max >= 1e8 && max < 1e13)
    return { scale: 1e8, label: '억원' }
  if (lang === 'ko' && unit === 'KRW' && max >= 1e12) return { scale: 1e12, label: '조원' }
  const exponent = max >= 1 ? Math.min(15, Math.floor(Math.log10(max) / 3) * 3) : 0
  return { scale: 10 ** exponent, label: unit + (exponent ? ' ×10^' + exponent : '') }
}
function chartNumber(value) {
  if (value !== 0 && Math.abs(value) < 0.01) return value.toExponential(0)
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(value)
}

// Only explicit comparable quarter intervals qualify. A filing date or a
// report label alone does not establish a standalone quarter.
function quarterRange(f) {
  if (
    f.basis !== 'quarter' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(f.start || '') ||
    !/^\d{4}-\d{2}-\d{2}$/.test(f.end || '')
  )
    return null
  const start = Date.parse(f.start),
    end = Date.parse(f.end),
    day = 86400000
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    end < start ||
    (end - start) / day < 74 ||
    (end - start) / day > 100
  )
    return null
  if (
    new Date(start).toISOString().slice(0, 10) !== f.start ||
    new Date(end).toISOString().slice(0, 10) !== f.end
  )
    return null
  return { start, end }
}
const factRefs = (f) => f.sourceIds || [f.sourceId]
const uniqueRefs = (list) => [...new Set(list)]
const refFields = (f) => ({
  sourceId: f.sourceId,
  ...(factRefs(f).length > 1 ? { sourceIds: factRefs(f) } : {})
})

// Only calendar-aligned quarters get a quarter label. For other reporting
// periods retain the actual ending year/month, not an inferred fiscal quarter.
function periodLabel(f) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.period)) return f.period
  if (quarterRange(f)) {
    const m = Number(f.start.slice(5, 7)),
      d = f.start.slice(8)
    const end = new Date(Date.parse(f.start))
    end.setUTCMonth(end.getUTCMonth() + 3)
    end.setUTCDate(end.getUTCDate() - 1)
    if ([1, 4, 7, 10].includes(m) && d === '01' && end.toISOString().slice(0, 10) === f.end)
      return Math.ceil(m / 3) + 'Q' + f.start.slice(2, 4)
  }
  return f.period.slice(2, 4) + '.' + f.period.slice(5, 7)
}

export function comparableChanges(rows) {
  const current = rows.at(-1),
    c = current && quarterRange(current),
    day = 86400000
  if (!c) return { yoy: null, qoq: null }
  const candidates = rows
    .slice(0, -1)
    .filter(
      (f) => f.unit === current.unit && ((!f.scope && !current.scope) || f.scope === current.scope)
    )
    .map((f) => ({ f, range: quarterRange(f) }))
    .filter((x) => x.range)
  const q = candidates.filter((x) => x.range.end + day === c.start)
  const y = candidates.filter((x) => {
    const a = x.range
    return (
      Math.abs((c.start - a.start) / day - 365.25) <= 7 &&
      Math.abs((c.end - a.end) / day - 365.25) <= 7
    )
  })
  const change = (matches) =>
    matches.length === 1 && matches[0].f.value > 0
      ? {
          value: compareFactValues(current.value, matches[0].f.value),
          ...refFields(matches[0].f)
        }
      : null
  return { yoy: change(y), qoq: change(q) }
}

// Derive margins only from explicitly identified, consolidated/standalone
// revenue and operating income in the same filing, unit and exact quarter.
// A difference of margins is in percentage points, not percent growth.
export function comparableMargins(facts) {
  const eligible = facts.filter(
    (f) =>
      ['revenue', 'operatingIncome'].includes(f.metric) &&
      ['CFS', 'OFS', 'consolidated'].includes(f.scope) &&
      typeof f.value === 'number' &&
      Number.isFinite(f.value) &&
      quarterRange(f)
  )
  const ends = [...new Set(eligible.map((f) => f.end))].sort()
  if (!ends.length) return null
  const rows = []
  for (const end of ends) {
    const rev = eligible.filter((f) => f.metric === 'revenue' && f.end === end)
    const op = eligible.filter((f) => f.metric === 'operatingIncome' && f.end === end)
    if (rev.length !== 1 || op.length !== 1) continue
    const r = rev[0],
      o = op[0]
    if (
      r.value <= 0 ||
      r.unit !== o.unit ||
      r.scope !== o.scope ||
      r.start !== o.start ||
      r.sourceId !== o.sourceId ||
      [...factRefs(r)].sort().join('|') !== [...factRefs(o)].sort().join('|')
    )
      continue
    rows.push({
      start: r.start,
      end,
      unit: r.unit,
      scope: r.scope,
      ...refFields(r),
      value: (100 * o.value) / r.value
    })
  }
  const current = rows.at(-1)
  // Do not silently show a stale margin if the latest period cannot be paired.
  if (!current || current.end !== ends.at(-1)) return null
  const prev = rows.filter(
    (r) => r !== current && r.unit === current.unit && r.scope === current.scope
  )
  const q = prev.filter((r) => Date.parse(r.end) + 86400000 === Date.parse(current.start))
  const y = prev.filter(
    (r) =>
      Math.abs((Date.parse(current.start) - Date.parse(r.start)) / 86400000 - 365.25) <= 7 &&
      Math.abs((Date.parse(current.end) - Date.parse(r.end)) / 86400000 - 365.25) <= 7
  )
  const diff = (matches) =>
    matches.length === 1
      ? { value: current.value - matches[0].value, ...refFields(matches[0]) }
      : null
  return { value: current.value, ...refFields(current), yoy: diff(y), qoq: diff(q) }
}

// Growth and margin of the latest quarter, or null if it cannot be verified.
export function financialSnapshot(facts) {
  const revenue = facts
    .filter((f) => f.metric === 'revenue' && quarterRange(f))
    .sort((a, b) => a.end.localeCompare(b.end))
  const margins = comparableMargins(facts)
  const current = revenue.at(-1)
  if (!current) return null
  return {
    end: current.end,
    revenueYoY: comparableChanges(revenue).yoy?.value ?? null,
    margin: margins?.value ?? null,
    marginYoY: margins?.yoy?.value ?? null
  }
}

// Split the change in operating income into revenue and cost. All arithmetic
// is on reported quarters of the same scope and unit; year-on-year is preferred
// because it removes seasonality.
export function profitBridge(facts) {
  const rows = (metric) =>
    facts
      .filter((f) => f.metric === metric && quarterRange(f))
      .sort((a, b) => a.end.localeCompare(b.end))
  const revenue = rows('revenue'),
    income = rows('operatingIncome')
  const r = revenue.at(-1),
    o = income.at(-1)
  if (!r || !o || r.end !== o.end || r.unit !== o.unit || r.scope !== o.scope || r.value <= 0)
    return null
  const pairs = revenue
    .slice(0, -1)
    .map((x) => ({ r: x, o: income.find((y) => y.end === x.end) }))
    .filter(
      (x) =>
        x.o &&
        x.r.value > 0 &&
        [x.r, x.o].every((y) => y.unit === r.unit && y.scope === r.scope && y.end < r.end)
    )
  const days = (a, b) => (Date.parse(a) - Date.parse(b)) / 86400000
  const yoy = pairs.find((x) => Math.abs(days(r.end, x.r.end) - 365.25) <= 7)
  const qoq = pairs.find((x) => days(r.start, x.r.end) === 1)
  const base = yoy || qoq
  if (!base) return null
  const cost = r.value - o.value,
    baseCost = base.r.value - base.o.value
  if (cost <= 0 || baseCost <= 0) return null
  const revenueRate = (100 * (r.value - base.r.value)) / base.r.value,
    costRate = (100 * (cost - baseCost)) / baseCost
  const up = o.value > base.o.value,
    down = o.value < base.o.value
  let pattern = null
  if (base.o.value > 0 && o.value > 0) {
    if (revenueRate > 0 && costRate > revenueRate)
      pattern = down ? 'costDown' : up ? 'costUp' : null
    else if (revenueRate > 0 && costRate < revenueRate && up)
      pattern = costRate > 0 ? 'leverage' : 'bothGood'
    else if (revenueRate < 0 && down) pattern = costRate > 0 ? 'squeeze' : 'stickyCost'
    else if (revenueRate < 0 && up) pattern = 'costCut'
  }
  return {
    basis: yoy ? 'yoy' : 'qoq',
    unit: r.unit,
    before: base.o.value,
    margin: (100 * o.value) / r.value,
    baseMargin: (100 * base.o.value) / base.r.value,
    revenueChange: r.value - base.r.value,
    costChange: cost - baseCost,
    after: o.value,
    revenueRate,
    costRate,
    pattern,
    sourceIds: uniqueRefs([r, o, base.r, base.o].flatMap(factRefs))
  }
}

const insightText = {
  ko: {
    trend: '분기 흐름',
    marginChange: '이익률 변화',
    period: '기준',
    why: '이익은 왜 변했나',
    wording: '지난 공시와 달라진 점',
    breakers: '이 관점이 틀렸다고 볼 조건',
    watch: '다음 공시에서 확인할 점',
    supports: '관점과 맞음',
    challenges: '관점과 어긋남',
    neutral: '참고',
    changed: '바뀜',
    new: '새로 나옴',
    removed: '사라짐',
    before: '이전',
    after: '최근',
    noChange: '의미 있는 문구 변화를 찾지 못했습니다.',
    unavailable: '지난 공시를 불러오지 못해 비교하지 못했습니다.',
    yoy: '1년 전',
    qoq: '전 분기',
    versus: { yoy: '전년 동기 대비', qoq: '전 분기 대비' },
    revenue: '매출',
    cost: '비용',
    income: '영업이익',
    now: '이번 분기',
    costNote: '비용 = 매출 − 영업이익',
    company: '회사',
    growth: '매출 증가율',
    margin: '영업이익률',
    self: '이 회사',
    patterns: {
      costDown: '매출은 늘었지만 비용이 더 빨리 늘어 이익이 줄었습니다.',
      costUp: '이익은 늘었지만 비용이 매출보다 빨리 늘어 이익률은 낮아졌습니다.',
      leverage: '비용이 매출보다 천천히 늘어 이익이 늘었습니다.',
      bothGood: '매출이 늘고 비용은 늘지 않아 이익이 늘었습니다.',
      squeeze: '매출이 줄고 비용은 늘어 이익이 줄었습니다.',
      stickyCost: '비용을 줄인 폭이 매출 감소폭보다 작아 이익이 줄었습니다.',
      costCut: '매출은 줄었지만 비용을 더 많이 줄여 이익이 늘었습니다.'
    }
  },
  en: {
    trend: 'Quarterly trend',
    marginChange: 'Margin change',
    period: 'Period',
    why: 'Why profit changed',
    wording: 'What the filing now says differently',
    breakers: 'What would prove this view wrong',
    watch: 'What to check in the next filing',
    supports: 'Fits my view',
    challenges: 'Against my view',
    neutral: 'Context',
    changed: 'Changed',
    new: 'New',
    removed: 'Removed',
    before: 'Before',
    after: 'Now',
    noChange: 'No meaningful wording change was found.',
    unavailable: 'The previous filing could not be retrieved for comparison.',
    yoy: '1 yr ago',
    qoq: 'Prior qtr',
    versus: { yoy: 'vs. the same quarter a year ago', qoq: 'vs. the prior quarter' },
    revenue: 'Revenue',
    cost: 'Costs',
    income: 'Op. income',
    now: 'Now',
    costNote: 'Costs = revenue − operating income',
    company: 'Company',
    growth: 'Revenue growth',
    margin: 'Op. margin',
    self: 'This company',
    patterns: {
      costDown: 'Revenue rose, but costs rose faster, so profit fell.',
      costUp: 'Profit rose, but costs grew faster than revenue, so the margin fell.',
      leverage: 'Costs grew more slowly than revenue, so profit rose.',
      bothGood: 'Revenue rose without higher costs, so profit rose.',
      squeeze: 'Revenue fell while costs rose, so profit fell.',
      stickyCost: 'Costs were cut by less than revenue fell, so profit fell.',
      costCut: 'Revenue fell, but costs were cut by more, so profit rose.'
    }
  },
  ja: {
    trend: '四半期の推移',
    marginChange: '利益率の変化',
    period: '時点',
    why: '利益はなぜ変わったか',
    wording: '前回の開示から変わった表現',
    breakers: 'この見方が誤りと言える条件',
    watch: '次の開示で確認する条件',
    supports: '見方と一致',
    challenges: '見方と不一致',
    neutral: '参考',
    changed: '変更',
    new: '新規',
    removed: '削除',
    before: '前回',
    after: '今回',
    noChange: '意味のある表現の変化は見つかりませんでした。',
    unavailable: '前回の開示を取得できず、比較できませんでした。',
    yoy: '1年前',
    qoq: '前四半期',
    versus: { yoy: '前年同期比', qoq: '前四半期比' },
    revenue: '売上高',
    cost: '費用',
    income: '営業利益',
    now: '今回',
    costNote: '費用 = 売上高 − 営業利益',
    company: '会社',
    growth: '売上成長率',
    margin: '営業利益率',
    self: 'この会社',
    patterns: {
      costDown: '売上は増えましたが、費用がより速く増えて利益は減りました。',
      costUp: '利益は増えましたが、費用が売上より速く増え、利益率は下がりました。',
      leverage: '費用の伸びが売上より小さく、利益が増えました。',
      bothGood: '売上が増え、費用は増えず、利益が増えました。',
      squeeze: '売上が減り、費用は増えて、利益が減りました。',
      stickyCost: '費用の削減幅が売上の減少幅より小さく、利益が減りました。',
      costCut: '売上は減りましたが、費用をそれ以上に減らし、利益が増えました。'
    }
  },
  ar: {
    trend: 'مسار الأرباع',
    marginChange: 'تغير الهامش',
    period: 'الفترة',
    why: 'لماذا تغير الربح',
    wording: 'ما تغير في صياغة الإفصاح',
    breakers: 'ما الذي يثبت خطأ هذا المنظور',
    watch: 'ما يجب التحقق منه في الإفصاح التالي',
    supports: 'يتفق مع منظوري',
    challenges: 'يخالف منظوري',
    neutral: 'للعلم',
    changed: 'تغيّر',
    new: 'جديد',
    removed: 'حُذف',
    before: 'سابقًا',
    after: 'الآن',
    noChange: 'لم يُعثر على تغيير مهم في الصياغة.',
    unavailable: 'تعذر جلب الإفصاح السابق للمقارنة.',
    yoy: 'قبل عام',
    qoq: 'الربع السابق',
    versus: { yoy: 'مقارنة بالربع نفسه قبل عام', qoq: 'مقارنة بالربع السابق' },
    revenue: 'الإيرادات',
    cost: 'التكاليف',
    income: 'الربح التشغيلي',
    now: 'الآن',
    costNote: 'التكاليف = الإيرادات − الربح التشغيلي',
    company: 'الشركة',
    growth: 'نمو الإيرادات',
    margin: 'هامش التشغيل',
    self: 'هذه الشركة',
    patterns: {
      costDown: 'ارتفعت الإيرادات لكن التكاليف ارتفعت أسرع فانخفض الربح.',
      costUp: 'ارتفع الربح لكن التكاليف نمت أسرع من الإيرادات فانخفض الهامش.',
      leverage: 'نمت التكاليف أبطأ من الإيرادات فارتفع الربح.',
      bothGood: 'ارتفعت الإيرادات دون زيادة التكاليف فارتفع الربح.',
      squeeze: 'انخفضت الإيرادات وارتفعت التكاليف فانخفض الربح.',
      stickyCost: 'خُفضت التكاليف بأقل من تراجع الإيرادات فانخفض الربح.',
      costCut: 'انخفضت الإيرادات لكن التكاليف خُفضت أكثر فارتفع الربح.'
    }
  }
}
export function bridgeStatement(bridge, locale) {
  return bridge?.pattern ? insightText[locale]?.patterns[bridge.pattern] || null : null
}

const signed = (v, digits = 1) =>
  v == null ? '–' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(digits)
const magnitudes = {
  ko: { 3: '천', 6: '백만', 9: '십억', 12: '조' },
  en: { 3: 'thousand', 6: 'million', 9: 'billion', 12: 'trillion' },
  ja: { 3: '千', 6: '百万', 9: '十億', 12: '兆' },
  ar: { 3: 'ألف', 6: 'مليون', 9: 'مليار', 12: 'تريليون' }
}
// Scale by operating income so that small profits stay readable beside revenue.
function moneyScale(incomes, unit, lang) {
  const rows = incomes.map((value) => ({ value, unit }))
  const scale = chartScale(rows, lang)
  if (!scale.label.includes('×10^')) return scale
  const word = magnitudes[lang][Math.round(Math.log10(scale.scale))]
  return word ? { ...scale, label: word + ' ' + unit } : scale
}
const money = (value, scale, digits) =>
  new Intl.NumberFormat('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  }).format(value / scale.scale)
const moneyDigits = (values, scale) => {
  const max = Math.max(...values.map((v) => Math.abs(v / scale.scale)))
  return max >= 100 ? 0 : max >= 10 ? 1 : 2
}
function bridgeSvg(b, t, lang) {
  const scale = moneyScale([b.before, b.after], b.unit, lang)
  const digits = moneyDigits([b.before, b.after], scale)
  const peak = b.before + b.revenueChange
  const steps = [
    { label: t[b.basis], from: 0, to: b.before, value: b.before, kind: 'total' },
    { label: t.revenue, from: b.before, to: peak, value: b.revenueChange, kind: 'step' },
    { label: t.cost, from: peak, to: b.after, value: -b.costChange, kind: 'step' },
    { label: t.now, from: 0, to: b.after, value: b.after, kind: 'total' }
  ]
  const W = 400,
    H = 86,
    top = 17,
    bottom = 71
  const lo = Math.min(0, ...steps.flatMap((s) => [s.from, s.to])),
    hi = Math.max(0, ...steps.flatMap((s) => [s.from, s.to]))
  const y = (v) => top + ((hi - v) / (hi - lo || 1)) * (bottom - top)
  const mark = (s) =>
    (s.kind === 'step' && s.value > 0 ? '+' : s.value < 0 ? '−' : '') +
    money(Math.abs(s.value), scale, digits)
  return (
    '<svg class="bridge" viewBox="0 0 ' +
    W +
    ' ' +
    H +
    '" role="img" direction="ltr">' +
    steps
      .map((s, i) => {
        const x = 50 + i * 100,
          a = y(Math.max(s.from, s.to)),
          h = Math.max(1, Math.abs(y(s.from) - y(s.to)))
        const color =
          s.kind === 'total' ? (i ? '#15171c' : '#b0b6c1') : s.value >= 0 ? '#1f4fd1' : '#b3261e'
        return (
          '<rect x="' +
          (x - 24) +
          '" y="' +
          a.toFixed(1) +
          '" width="48" height="' +
          h.toFixed(1) +
          '" fill="' +
          color +
          '"/>' +
          (i < 3
            ? '<line x1="' +
              (x + 24) +
              '" x2="' +
              (x + 76) +
              '" y1="' +
              y(s.to).toFixed(1) +
              '" y2="' +
              y(s.to).toFixed(1) +
              '" stroke="#8b929e" stroke-width=".6"/>'
            : '') +
          '<text x="' +
          x +
          '" y="' +
          (a - 3).toFixed(1) +
          '" text-anchor="middle" font-size="12" font-weight="700">' +
          esc(mark(s)) +
          '</text><text x="' +
          x +
          '" y="83" text-anchor="middle" font-size="11" fill="#5a606b">' +
          esc(s.label) +
          '</text>'
        )
      })
      .join('') +
    '</svg><p class="web-meta">' +
    esc(t.income) +
    ', ' +
    esc(scale.label) +
    ' · ' +
    esc(t.versus[b.basis]) +
    ' · ' +
    esc(t.costNote) +
    '</p>'
  )
}

function quarterTable(facts, lang) {
  const t = insightText[lang]
  const pick = (metric) => facts.filter((f) => f.metric === metric && quarterRange(f))
  const revenue = pick('revenue'),
    income = pick('operatingIncome')
  const ends = [...new Set(revenue.map((f) => f.end))].sort().slice(-5)
  if (ends.length < 2) return ''
  const at = (list, end) => list.find((f) => f.end === end)
  const shown = income.filter((f) => ends.includes(f.end)).map((f) => f.value)
  const scale = moneyScale(
    shown.length ? shown : revenue.map((f) => f.value),
    revenue[0].unit,
    lang
  )
  const digits = moneyDigits(shown.length ? shown : revenue.map((f) => f.value), scale)
  const cells = (get) => ends.map((e) => '<td><bdi>' + get(e) + '</bdi></td>').join('')
  const value = (list) => (e) => {
    const f = at(list, e)
    return f ? money(f.value, scale, digits) : '–'
  }
  return (
    '<table class="trend"><tr><th>' +
    esc(scale.label) +
    '</th>' +
    ends.map((e) => '<th>' + esc(periodLabel(at(revenue, e))) + '</th>').join('') +
    '</tr><tr><td>' +
    esc(t.revenue) +
    '</td>' +
    cells(value(revenue)) +
    '</tr><tr><td>' +
    esc(t.income) +
    '</td>' +
    cells(value(income)) +
    '</tr><tr><td>' +
    esc(t.margin) +
    '</td>' +
    cells((e) => {
      const r = at(revenue, e),
        o = at(income, e)
      return r && o && r.value > 0 ? ((100 * o.value) / r.value).toFixed(1) + '%' : '–'
    }) +
    '</tr></table>'
  )
}

const tag = (kind, label) => '<span class="tag tag-' + kind + '">' + esc(label) + '</span>'

// Fixed one-page order: conclusion, my view beside the numbers, causes, changed
// wording, conditions that would prove the view wrong, then reference material.
// Only use cited, validated findings. Word overlap selects a passage locally,
// never a recommendation or a claim that the writer has changed their mind.
const noteLabels = {
  ko: [
    '내가 기록한 생각',
    '공시를 읽고 다시 볼 점',
    '이 메모와 직접 관련된 내용은 이번 공시 요약에서 찾지 못했습니다.'
  ],
  en: [
    'My earlier note',
    'What the filings show',
    'No matching passage was found in this filing summary.'
  ],
  ja: [
    '以前のメモ',
    '開示資料から見直すポイント',
    '今回の開示要約にはメモに関連する記述が見つかりませんでした。'
  ],
  ar: ['ملاحظتي السابقة', 'ما تظهره الإفصاحات', 'لم نجد في ملخص الإفصاح ما يرتبط بهذه الملاحظة.']
}
function noteComparison(note, n, comparison, b, lang, ids, cite) {
  if (typeof note?.text !== 'string' || !note.text.trim() || length(note.text) > 150) return ''
  const [left, right, missing] = noteLabels[lang]
  const date = /^\d{4}-\d\d-\d\d$/.test(note.date) ? ' · ' + note.date : ''
  const normalize = (s) => clean(s).toLowerCase()
  const terms = new Set(
    normalize(note.text).match(/[a-z][a-z0-9.-]+|[가-힣]{2,}|[一-龥]{2,}|[ء-ي]{3,}/gu) || []
  )
  const score = (s) => {
    const haystack = normalize(s)
    let total = 0
    for (const token of terms) {
      const term = token.replace(
        /^([가-힣]{2,})(?:에서|으로|이|가|을|를|은|는|과|와|도|의)$/u,
        '$1'
      )
      if (
        /^(the|and|for|will|with|that|this|from|같다|것이다|이번|회사|생각|منذ|على|هذا|التي)$/u.test(
          term
        )
      )
        continue
      if (/^(가격|변화|증가|감소|성장|price|growth|change|価格|سعر)$/u.test(term)) continue
      if (haystack.includes(term)) total += /[a-z]/.test(term) ? 4 : 2
    }
    return total
  }
  const candidates = n.insight.drivers.map((d) => ({
    score: 3 * score(d.headline) + score(d.body) + score(d.evidence.quote),
    html: esc(d.headline) + cite(d.evidence)
  }))
  for (const w of n.insight.wording) {
    const c = comparison?.changes.find((x) => x.id === w.changeId)
    if (c)
      candidates.push({
        score: 3 * score(w.meaning) + score([c.before, c.after].join(' ')),
        html: esc(w.meaning) + sourceLinks(ids, [comparison.previous.id, comparison.currentId])
      })
  }
  const best = candidates.sort((a, b) => b.score - a.score)[0]
  const lines = best?.score ? [best.html] : []
  if (b && /이익|수익성|profit|earnings|利益|ربح|أرباح/iu.test(note.text)) {
    let statement = bridgeStatement(b, lang)
    if (lang === 'ko' && b.before > 0 && b.after > 0) {
      const rate = (100 * (b.after - b.before)) / b.before
      if (Number.isFinite(rate) && Math.abs(rate) >= 0.05) {
        const period = b.basis === 'yoy' ? '전년 동기' : '직전 분기'
        statement =
          '회사 전체 영업이익은 ' +
          period +
          '보다 ' +
          Math.abs(rate).toFixed(1) +
          '% ' +
          (rate > 0 ? '늘었습니다.' : '줄었습니다.')
      }
    }
    if (statement) lines.push(esc(statement) + sourceLinks(ids, b.sourceIds))
  }
  return (
    '<section class="note-pair"><div><b>' +
    left +
    '<small>' +
    esc(date) +
    '</small></b><bdi>' +
    esc(note.text) +
    '</bdi></div><div><b>' +
    right +
    '</b>' +
    (lines.join(' ') || missing) +
    '</div></section>'
  )
}

// Derive all three figures from the same comparable quarters as the bridge.
// Avoid percentage growth from a loss or a zero base.
function highlights(b, t, lang) {
  if (!b) return ''
  const delta = b.margin - b.baseMargin
  const scale = moneyScale([b.after], b.unit, lang)
  const rate = b.before > 0 && b.after >= 0 ? (100 * (b.after - b.before)) / b.before : null
  const metric = (title, value, foot) =>
    '<div><span>' +
    esc(title) +
    '</span><strong><bdi>' +
    esc(value) +
    '</bdi></strong><small>' +
    esc(foot) +
    '</small></div>'
  const period = t.versus[b.basis]
  return (
    '<div class="highlights">' +
    metric(t.revenue, signed(b.revenueRate) + '%', period) +
    (rate == null
      ? metric(t.income, money(b.after, scale, moneyDigits([b.after], scale)), scale.label)
      : metric(t.income, signed(rate) + '%', period)) +
    metric(t.margin, b.margin.toFixed(1) + '%', period + ' ' + signed(delta) + '%p') +
    '</div>'
  )
}

function insightBody({
  note,
  n,
  ctx,
  comparison,
  web,
  view,
  details,
  coverage,
  glossary,
  company,
  ids,
  cite,
  lang
}) {
  const t = insightText[lang],
    b = profitBridge(ctx.facts),
    statement = bridgeStatement(b, lang),
    { drivers, wording, breakers } = n.insight
  // Without a comparable profit, still show verified revenue growth.
  const growth = b ? null : financialSnapshot(ctx.facts)?.revenueYoY
  const numbers =
    (statement ? '<p class="finding">' + esc(statement) + '</p>' : '') +
    (b
      ? '<p class="rates">' +
        esc(t.revenue) +
        ' <bdi>' +
        signed(b.revenueRate) +
        '%</bdi> · ' +
        esc(t.cost) +
        ' <bdi>' +
        signed(b.costRate) +
        '%</bdi>' +
        sourceLinks(ids, b.sourceIds) +
        '</p>'
      : growth != null
        ? '<p class="rates">' +
          esc(t.revenue) +
          ' <bdi>' +
          signed(growth) +
          '%</bdi> · ' +
          esc(t.versus.yoy) +
          '</p>'
        : '') +
    (b ? bridgeSvg(b, t, lang) : '')
  const table =
    quarterTable(ctx.facts, lang) || '<p class="web-meta">' + esc(editorial[lang].missing) + '</p>'
  const causes =
    '<section class="story"><h2>' +
    esc(t.why) +
    '</h2>' +
    numbers +
    '<div class="article">' +
    drivers
      .map(
        (d) =>
          '<div class="item"><p><b>' +
          esc(d.headline) +
          '</b>' +
          (ctx.memo && d.stance !== 'neutral' ? ' ' + tag(d.stance, t[d.stance]) : '') +
          '</p><p>' +
          esc(d.body) +
          cite(d.evidence) +
          '</p></div>'
      )
      .join('') +
    '</div></section>'
  const changes = new Map((comparison?.changes || []).map((c) => [c.id, c]))
  const quoted = (label, value, id, cls) =>
    '<div class="' +
    cls +
    '"><small>' +
    esc(label) +
    '</small>' +
    (value ? ' ' + esc(value) + sourceLinks(ids, [id]) : ' –') +
    '</div>'
  const said = comparison
    ? '<section class="changes"><h2>' +
      esc(t.wording) +
      '</h2>' +
      (comparison.status === 'unavailable' || !wording.length
        ? '<p class="web-meta">' +
          esc(comparison.status === 'unavailable' ? t.unavailable : t.noChange) +
          '</p>'
        : wording
            .map((w) => {
              const c = changes.get(w.changeId)
              return (
                '<div class="change"><p><b>' +
                esc(w.meaning) +
                '</b> ' +
                (c.kind === 'changed' ? '' : tag('neutral', t[c.kind])) +
                '</p><div class="quotes">' +
                quoted(t.before, c.before, comparison.previous.id, 'was') +
                quoted(t.after, c.after, comparison.currentId, 'is') +
                '</div></div>'
              )
            })
            .join('')) +
      '</section>'
    : ''
  const wrong = breakers.length
    ? '<h2>' +
      esc(ctx.memo ? t.breakers : t.watch) +
      '</h2><ol class="breakers">' +
      breakers
        .map(
          (x) => '<li><b>' + esc(x.condition) + '</b><br>' + esc(x.why) + cite(x.evidence) + '</li>'
        )
        .join('') +
      '</ol>'
    : ''
  const open = n.view.unverified
    ? '<p class="open"><b>' +
      esc(editorial[lang].unknown) +
      '</b> ' +
      esc(n.view.unverified) +
      cite(n.citations.unverified) +
      '</p>'
    : ''
  const w = webLabels[lang]
  const peers = web
    ? '<h2>' +
      esc(w.peers) +
      '</h2>' +
      peerBlock(web, financialSnapshot(ctx.facts), company, lang, true)
    : ''
  const news = web
    ? '<h2>' +
      esc(w.news) +
      '</h2>' +
      newsBlock(web, lang, true) +
      '<p class="web-meta">' +
      esc(w.note) +
      '</p>'
    : ''
  const terms = glossary.length
    ? '<p class="terms"><b>' +
      esc(editorial[lang].terms) +
      '</b> ' +
      glossary
        .slice(0, 2)
        .map(
          (g) =>
            '<span><b><bdi>' +
            esc(text(g.term, 40)) +
            '</bdi></b> ' +
            esc(text(g.definition, 120)) +
            '</span>'
        )
        .join(' ') +
      '</p>'
    : ''
  const refs =
    '<p class="refs"><b>' +
    esc(editorial[lang].sources) +
    '</b> ' +
    [...ctx.byId.values()]
      .map(
        (x) =>
          '<span id="src-' +
          ids.get(x.id) +
          '">[' +
          ids.get(x.id) +
          '] <a href="' +
          esc(x.url) +
          '">' +
          esc(x.title) +
          '</a> ' +
          '<bdi class="date">' +
          esc(filingDay(x)) +
          '</bdi>' +
          '</span>'
      )
      .join(' ') +
    '</p>'
  const railBlock = (html, cls = '') =>
    html ? '<section class="rail-block' + cls + '">' + html + '</section>' : ''
  // Keep the comparison below both columns so it can use the full width.
  return (
    '<p class="deck">' +
    esc(n.summary) +
    cite(n.citations.summary) +
    '</p>' +
    highlights(b, t, lang) +
    noteComparison(note, n, comparison, b, lang, ids, cite) +
    '<div class="paper"><main>' +
    causes +
    '</main><aside>' +
    railBlock(view, ' boxed') +
    railBlock(details) +
    railBlock('<h2>' + esc(t.trend) + '</h2>' + table) +
    railBlock(wrong + open) +
    '</aside></div>' +
    said +
    (web ? '<div class="strip"><div>' + news + '</div><div>' + peers + '</div></div>' : '') +
    terms +
    coverage +
    refs
  )
}

function sourceLinks(ids, refs) {
  const n = uniqueRefs(refs)
    .map((id) => ids.get(id))
    .filter(Boolean)
  return n.length
    ? '<sup>' + n.map((i) => '<a href="#src-' + i + '">[' + i + ']</a>').join('') + '</sup>'
    : ''
}

function financialPanels(facts, ids, lang) {
  const groups = new Map(),
    e = editorial[lang]
  for (const f of facts) {
    const group = groups.get(f.label) || []
    if (group.length && group[0].unit !== f.unit) fail('FACT_UNIT')
    if (group.some((x) => x.period === f.period)) fail('FACT_PERIOD')
    group.push(f)
    groups.set(f.label, group)
  }
  if (groups.size > 2) fail('FACT_SERIES')
  const chart = [...groups.entries()]
    .map(([label, all]) => {
      const rows = all.slice(-5),
        W = 208,
        H = 108,
        step = W / 5
      const lo = Math.min(0, ...rows.map((f) => f.value)),
        hi = Math.max(0, ...rows.map((f) => f.value))
      const span = hi - lo || 1,
        top = 17,
        bottom = lo < 0 ? H - 26 : H - 15
      const y = (v) => top + ((hi - v) / span) * (bottom - top),
        zero = y(0)
      const scale = chartScale(rows, lang)
      const bars = rows
        .map((f, i) => {
          const x = step * i + step / 2,
            pos = y(f.value),
            last = i === rows.length - 1
          return (
            '<rect x="' +
            (x - 10.5) +
            '" y="' +
            Math.min(pos, zero).toFixed(2) +
            '" width="21" height="' +
            Math.abs(pos - zero).toFixed(2) +
            '" fill="' +
            (last ? '#15171c' : '#b4bac4') +
            '"/>' +
            '<text x="' +
            x +
            '" y="' +
            (f.value >= 0 ? pos - 4 : pos + 11).toFixed(2) +
            '" text-anchor="middle" font-size="10.3" font-weight="' +
            (last ? '700' : '400') +
            '" fill="#15171c">' +
            esc(chartNumber(f.value / scale.scale)) +
            '</text>' +
            '<text x="' +
            x +
            '" y="' +
            (H - 2) +
            '" text-anchor="middle" font-size="10.3" fill="#5a606b">' +
            esc(periodLabel(f)) +
            '</text>'
          )
        })
        .join('')
      const chartSources = sourceLinks(ids, rows.flatMap(factRefs))
      const unit = scale.label
      return (
        '<div class="chart-block"><h4>' +
        esc(label) +
        ' <span><bdi dir="ltr">' +
        esc(unit) +
        '</bdi></span> ' +
        chartSources +
        '</h4>' +
        '<svg direction="ltr" viewBox="0 0 ' +
        W +
        ' ' +
        H +
        '" role="img" aria-label="' +
        esc(label) +
        '">' +
        bars +
        '<line x1="0" x2="' +
        W +
        '" y1="' +
        zero.toFixed(2) +
        '" y2="' +
        zero.toFixed(2) +
        '" stroke="#15171c" stroke-width=".8"/></svg></div>'
      )
    })
    .join('')
  const changes = [...groups.entries()]
    .map(([label, rows]) => ({ label, rows, ...comparableChanges(rows) }))
    .filter((r) => r.yoy || r.qoq)
  const margin = comparableMargins(facts)
  if (!changes.length && !margin) return chart
  const pct = (v, current, points = false) =>
    v == null
      ? '—'
      : '<bdi dir="ltr">' +
        (v.value > 0 ? '+' : '') +
        v.value.toFixed(1) +
        (points ? '%p' : '%') +
        '</bdi>' +
        sourceLinks(ids, [...factRefs(v), ...factRefs(current)])
  const table =
    '<div class="side-block"><table><thead><tr><th></th><th title="' +
    esc(e.yoy) +
    '">YoY</th><th title="' +
    esc(e.qoq) +
    '">QoQ</th></tr></thead><tbody>' +
    changes
      .map(
        (r) =>
          '<tr><td>' +
          esc(r.label) +
          '</td><td class="' +
          (r.yoy?.value < 0 ? 'down' : '') +
          '">' +
          pct(r.yoy, r.rows.at(-1)) +
          '</td><td class="' +
          (r.qoq?.value < 0 ? 'down' : '') +
          '">' +
          pct(r.qoq, r.rows.at(-1)) +
          '</td></tr>'
      )
      .join('') +
    (margin
      ? '<tr><td>' +
        esc(e.marginName) +
        ' ' +
        '<bdi dir="ltr">' +
        margin.value.toFixed(1) +
        '%</bdi>' +
        sourceLinks(ids, factRefs(margin)) +
        '</td>' +
        '<td class="' +
        (margin.yoy?.value < 0 ? 'down' : '') +
        '">' +
        pct(margin.yoy, margin, true) +
        '</td><td class="' +
        (margin.qoq?.value < 0 ? 'down' : '') +
        '">' +
        pct(margin.qoq, margin, true) +
        '</td></tr>'
      : '') +
    '</tbody></table><small>' +
    esc(e.calculated) +
    '</small></div>'
  return chart + table
}

// Optional editorial marks are local-only. Ignore ambiguous/overlapping spans
// rather than marking a prediction as a verified fact.
function markedMemo(memo, marks) {
  if (!Array.isArray(marks) || marks.length > 3) return { html: esc(memo), kinds: [] }
  const spans = []
  for (const m of marks) {
    if (!m || !['supported', 'uncertain'].includes(m.kind) || typeof m.text !== 'string' || !m.text)
      continue
    const t = clean(m.text),
      i = memo.indexOf(t)
    if (!t || i < 0 || memo.indexOf(t, i + t.length) >= 0) continue
    spans.push({ start: i, end: i + t.length, kind: m.kind })
  }
  spans.sort((a, b) => a.start - b.start)
  if (spans.some((s, i) => i > 0 && s.start < spans[i - 1].end))
    return { html: esc(memo), kinds: [] }
  let html = '',
    pos = 0
  for (const s of spans) {
    html +=
      esc(memo.slice(pos, s.start)) +
      '<span class="mark-' +
      s.kind +
      '">' +
      esc(memo.slice(s.start, s.end)) +
      '</span>'
    pos = s.end
  }
  return { html: html + esc(memo.slice(pos)), kinds: [...new Set(spans.map((s) => s.kind))] }
}

function localDetails(local, e) {
  if (!local || typeof local !== 'object') return ''
  const fields = [
    ['quantity', e.quantity],
    ['avgPrice', e.average],
    ['observedSince', e.since]
  ]
    .filter(([k]) => typeof local[k] === 'string' && local[k].trim() && local[k].length <= 60)
    .map(([k, label]) => '<tr><td>' + esc(label) + '</td><td>' + esc(local[k]) + '</td></tr>')
    .join('')
  return fields
    ? '<div class="side-block"><table class="personal">' + fields + '</table></div>'
    : ''
}

function localHistory(local, e) {
  if (!Array.isArray(local?.history)) return ''
  const rows = local.history
    .slice(0, 2)
    .filter(
      (h) =>
        h &&
        typeof h.text === 'string' &&
        h.text.length <= 150 &&
        typeof h.date === 'string' &&
        h.date.length <= 30
    )
  if (!rows.length) return ''
  return (
    '<div class="history"><small>' +
    esc(e.history) +
    '</small>' +
    rows
      .map(
        (h) =>
          '<div class="history-row"><small>' +
          esc(String(h.version || '').slice(0, 12)) +
          ' ' +
          esc(h.date) +
          '</small><div><p>' +
          esc(h.text) +
          (typeof h.reason === 'string' && h.reason.length <= 40 && h.reason
            ? '<small class="history-reason">' + esc(h.reason) + '</small>'
            : '') +
          '</p></div></div>'
      )
      .join('') +
    '</div>'
  )
}

/** Editorial print layout. localContext is rendered locally only and must never
 * be passed to a model or server. Actual PDF page count is checked separately. */
const webLabels = {
  ko: {
    news: '관련 뉴스',
    peers: '동종 기업 비교',
    note: '웹 검색 참고 자료 · 공시와 별도',
    undated: '날짜 미확인',
    none: '확인된 항목 없음',
    failed: '불러오지 못함'
  },
  en: {
    news: 'Related news',
    peers: 'Similar companies',
    note: 'Web search reference · not used in the assessment · not a recommendation',
    undated: 'Date unconfirmed',
    none: 'No verified items',
    failed: 'Could not be retrieved'
  },
  ja: {
    news: '関連ニュース',
    peers: '似た事業の会社',
    note: 'ウェブ検索の参考情報・判断には不使用・推奨ではありません',
    undated: '日付未確認',
    none: '確認できた項目なし',
    failed: '取得できませんでした'
  },
  ar: {
    news: 'أخبار ذات صلة',
    peers: 'شركات مشابهة',
    note: 'مرجع من الويب · لم يُستخدم في التقييم · ليست توصية',
    undated: 'التاريخ غير مؤكد',
    none: 'لا توجد عناصر مؤكدة',
    failed: 'تعذر الجلب'
  }
}

function webUrl(raw) {
  try {
    const u = new URL(raw)
    if (
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      u.port ||
      u.href.length > 500 ||
      !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/i.test(u.hostname)
    )
      return null
    u.hash = ''
    return u.href
  } catch {
    return null
  }
}

function normalizeSnapshot(m) {
  const n = (v) => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e5 ? v : null)
  if (!m || !/^\d{4}-\d{2}-\d{2}$/.test(m.end || '')) return null
  return {
    end: m.end,
    revenueYoY: n(m.revenueYoY),
    margin: n(m.margin),
    marginYoY: n(m.marginYoY)
  }
}

// Reference-only web context, revalidated on the server and again in the app.
// Invalid items are dropped rather than failing a valid filing report.
export function normalizeWebContext(raw) {
  if (raw == null) return null
  if (typeof raw !== 'object' || !Array.isArray(raw.news) || !Array.isArray(raw.peers)) fail('WEB')
  const usable = (s, max) =>
    typeof s === 'string' && clean(s) && length(clean(s)) <= max && !forbidden.test(clean(s))
  const news = [],
    peers = [],
    seen = new Set()
  for (const n of raw.news.slice(0, 10)) {
    const url = webUrl(n?.url)
    if (!url || seen.has(url) || !usable(n.headline, 45) || !usable(n.summary, 110)) continue
    seen.add(url)
    news.push({
      headline: clean(n.headline),
      summary: clean(n.summary),
      url,
      publishedAt: /^\d{4}-\d{2}-\d{2}$/.test(n.publishedAt || '') ? n.publishedAt : null
    })
    if (news.length === 3) break
  }
  const symbols = new Set()
  for (const c of raw.peers.slice(0, 10)) {
    const url = webUrl(c?.url),
      key = c?.market + ':' + c?.symbol
    if (
      !url ||
      !['KR', 'US'].includes(c.market) ||
      typeof c.symbol !== 'string' ||
      !/^[A-Z0-9.&-]{1,20}$/.test(c.symbol) ||
      symbols.has(key) ||
      typeof c.name !== 'string' ||
      !clean(c.name) ||
      length(clean(c.name)) > 60 ||
      !usable(c.reason, 90)
    )
      continue
    symbols.add(key)
    peers.push({
      market: c.market,
      symbol: c.symbol,
      name: clean(c.name),
      reason: clean(c.reason),
      url,
      sameIndustry: c.sameIndustry === true,
      metrics: normalizeSnapshot(c.metrics)
    })
    if (peers.length === 3) break
  }
  const issues = ['news', 'peers'].filter(
    (k) => Array.isArray(raw.issues) && raw.issues.includes(k)
  )
  return { news, peers, issues }
}

const webHost = (url) => new URL(url).hostname.replace(/^www\./, '')
const webLink = (url) => '<a href="' + esc(url) + '">' + esc(webHost(url)) + '</a>'
const webEmpty = (web, key, lang) =>
  '<p class="web-meta">' +
  esc(web.issues.includes(key) ? webLabels[lang].failed : webLabels[lang].none) +
  '</p>'
function newsBlock(web, lang, compact = false) {
  if (!web.news.length) return webEmpty(web, 'news', lang)
  const items = web.news
    .map(
      (n) =>
        '<div><p class="news"><b>' +
        (compact
          ? '<a href="' +
            esc(n.url) +
            '" title="' +
            esc(n.summary) +
            '">' +
            esc(n.headline) +
            '</a>'
          : esc(n.headline)) +
        '</b><br>' +
        (compact ? '' : esc(n.summary)) +
        ' <span class="web-meta">' +
        webLink(n.url) +
        ' · ' +
        esc(n.publishedAt || webLabels[lang].undated) +
        '</span></p></div>'
    )
    .join('')
  return items
}
function peerTable(web, own, company, lang) {
  const known = web.peers.filter((p) => p.metrics)
  if (!known.length)
    return (
      '<p class="web-meta">' +
      web.peers.map((p) => esc(p.name + ' ' + p.symbol)).join(' · ') +
      '</p>'
    )
  const t = insightText[lang]
  const pct = (v, unit = '%') => (v == null ? '–' : '<bdi>' + signed(v) + unit + '</bdi>')
  const row = (name, m, self, symbol = '', peer = null) =>
    '<tr' +
    (self ? ' class="self"' : '') +
    '><td><bdi>' +
    (peer
      ? '<a href="' + esc(peer.url) + '" title="' + esc(peer.reason) + '">' + esc(name) + '</a>'
      : esc(name)) +
    '</bdi>' +
    (symbol ? ' <small>' + esc(symbol) + '</small>' : '') +
    '</td><td>' +
    pct(m?.revenueYoY) +
    '</td><td>' +
    (m?.margin == null ? '–' : '<bdi>' + m.margin.toFixed(1) + '%</bdi>') +
    '</td><td>' +
    pct(m?.marginYoY, '%p') +
    '</td><td>' +
    esc(m ? periodLabel({ period: m.end }) : '–') +
    '</td></tr>'
  return (
    '<table class="peers"><tr><th>' +
    [t.company, t.growth, t.margin, t.marginChange, t.period].map(esc).join('</th><th>') +
    '</th></tr>' +
    row(company, own, true) +
    web.peers.map((p) => row(p.name, p.metrics, false, p.symbol, p)).join('') +
    '</table>'
  )
}
function peerBlock(web, own, company, lang, compact = false) {
  if (compact && web.peers.some((p) => p.metrics)) return peerTable(web, own, company, lang)
  if (!web.peers.length) return webEmpty(web, 'peers', lang)
  return (
    peerTable(web, own, company, lang) +
    web.peers
      .map(
        (c) =>
          '<p class="news"><b><bdi>' +
          esc(c.name) +
          '</bdi></b> ' +
          esc(c.reason) +
          ' <span class="web-meta">' +
          webLink(c.url) +
          '</span></p>'
      )
      .join('')
  )
}

function webSection(web, lang, own, company) {
  if (!web) return ''
  const w = webLabels[lang]
  return (
    '<section class="web"><div class="web-columns"><div><h3>' +
    esc(w.news) +
    '</h3>' +
    newsBlock(web, lang) +
    '</div><div><h3>' +
    esc(w.peers) +
    '</h3>' +
    peerBlock(web, own, company, lang) +
    '</div></div><p class="web-meta">' +
    esc(w.note) +
    '</p></section>'
  )
}

export function renderTrialReport({
  company,
  asOf,
  locale = 'ko',
  coverage = null,
  memo = '',
  facts = [],
  sources = [],
  financialSources = [],
  narrative,
  localContext = null,
  webContext = null,
  comparison: rawComparison = null,
  glossary = []
}) {
  const lang = Object.hasOwn(labels, locale) ? locale : 'ko',
    l = labels[lang],
    e = editorial[lang]
  const comparison = normalizeComparison(rawComparison)
  const n = validateTrialNarrative(narrative, {
    memo,
    facts,
    sources,
    financialSources,
    comparison
  })
  // The compared filing is a linked reference even if no figure came from it.
  const references =
    comparison &&
    n.insight &&
    ![...sources, ...financialSources].some((s) => s.id === comparison.previous.id)
      ? [...financialSources, comparison.previous]
      : financialSources
  const ctx = contextOf({ memo, facts, sources, financialSources: references })
  const ids = new Map([...ctx.byId.keys()].map((id, i) => [id, i + 1]))
  const cite = (c) =>
    '<sup><a href="#src-' +
    ids.get(c.sourceId) +
    '" title="' +
    esc(c.quote) +
    '">[' +
    ids.get(c.sourceId) +
    ']</a></sup>'
  const notes = (list, note, section) => {
    if (!list.length) return ''
    if (!note)
      return (
        '<h2><small>' +
        esc(e.excerpt) +
        '</small>' +
        esc(section) +
        '</h2>' +
        list.map((c) => '<p>' + esc(c.quote) + cite(c) + '</p>').join('')
      )
    return (
      '<h2><small>' +
      esc(section) +
      '</small>' +
      esc(note.headline) +
      '</h2><p>' +
      esc(note.body) +
      cite(note.evidence) +
      '</p>'
    )
  }
  const verdict = l[9 + opinions.indexOf(n.view.verdict)]
  const marked = markedMemo(ctx.memo, n.view.memoMarks)
  const validVersion = (v) => typeof v === 'string' && /^v[1-9]\d{0,4}$/i.test(v)
  const validDate =
    typeof localContext?.memoDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(localContext.memoDate)
  const version = validVersion(localContext?.version)
    ? ' · ' +
      esc(localContext.version) +
      (validDate ? ' (' + esc(localContext.memoDate) + ')' : '') +
      (validVersion(localContext.latestVersion) &&
      localContext.latestVersion !== localContext.version
        ? ' · ' + esc(e.latest) + ' ' + esc(localContext.latestVersion)
        : '')
    : ''
  const legend = marked.kinds
    .map((k) => '<span class="mark-' + k + '">' + esc(e[k]) + '</span>')
    .join(' ')
  const memoClass =
    Array.from(ctx.memo).length > 95 ? 'long' : Array.from(ctx.memo).length > 55 ? 'mid' : ''
  const checkpoints = n.checkpoints
    .map(
      (c) =>
        '<div class="checkpoint"><small>' +
        esc(c.when) +
        '</small><div><b>' +
        esc(c.check) +
        cite(c.evidence) +
        '</b><br>' +
        esc(c.meaning) +
        '</div></div>'
    )
    .join('')
  const refs = [...ctx.byId.values()]
    .map(
      (s) =>
        '<li id="src-' +
        ids.get(s.id) +
        '"><a href="' +
        esc(s.url) +
        '">' +
        esc(s.title) +
        '</a> · ' +
        esc(filingDay(s)) +
        '</li>'
    )
    .join('')
  const f = n.insight ? '' : financialPanels(ctx.facts, ids, lang)
  const terms = f.includes('>YoY<')
    ? '<div class="side-block glossary"><b>' +
      esc(e.terms) +
      '</b><p><b>YoY</b> ' +
      esc(e.yoy) +
      '</p><p><b>QoQ</b> ' +
      esc(e.qoq) +
      '</p>' +
      (f.includes('%p')
        ? '<p><b>' +
          esc(e.marginName) +
          '</b> ' +
          esc(e.margin) +
          '</p><p><b>%p</b> ' +
          esc(e.pp) +
          '</p>'
        : '') +
      '</div>'
    : ''
  const view = ctx.memo
    ? '<section class="mine">' +
      '<div class="key"><span>' +
      esc(e.perspective) +
      version +
      '</span><span class="legend">' +
      legend +
      '</span></div>' +
      '<p class="memo ' +
      memoClass +
      '">' +
      marked.html +
      '</p>' +
      '<div class="op"><b class="verdict">' +
      esc(verdict) +
      '</b><div class="why">' +
      (n.insight ? '' : '<small>' + esc(e.reason) + '</small>') +
      '<p>' +
      esc(n.view.comment) +
      cite(n.citations.comment) +
      '</p>' +
      (n.view.revision
        ? '<div class="fix"><small>' +
          esc(e.revision) +
          '</small>' +
          esc(n.view.revision) +
          cite(n.citations.revision) +
          '</div>'
        : '') +
      '</div></div>' +
      localHistory(localContext, e) +
      '</section>'
    : ''
  const web = normalizeWebContext(webContext)
  const body = n.insight
    ? insightBody({
        note: ctx.memo ? null : localContext?.note,
        n,
        ctx,
        comparison,
        web,
        view,
        details: localDetails(localContext, e),
        coverage: coverageNotice(coverage, lang),
        glossary,
        company,
        ids,
        cite,
        lang
      })
    : '<div class="layout"><main class="main"><p class="lead">' +
      esc(n.summary) +
      cite(n.citations.summary) +
      '</p>' +
      (ctx.memo
        ? view +
          notes(n.view.support, n.view.supportNote, l[3]) +
          notes(n.view.reconsider, n.view.reconsiderNote, l[4])
        : '<section class="mine"><h2>' +
          esc(e.majorChanges) +
          '</h2>' +
          n.view.changes
            .map(
              (c) => '<h2>' + esc(c.headline) + '</h2><p>' + esc(c.body) + cite(c.evidence) + '</p>'
            )
            .join('') +
          '</section>') +
      (n.view.unverified
        ? '<h2>' +
          esc(e.unknown) +
          '</h2><p>' +
          esc(n.view.unverified) +
          cite(n.citations.unverified) +
          '</p>'
        : '') +
      (checkpoints ? '<h2 class="ruled">' + esc(l[5]) + '</h2>' + checkpoints : '') +
      '</main><aside class="side">' +
      localDetails(localContext, e) +
      (f || '<small>' + esc(e.missing) + '</small>') +
      terms +
      coverageNotice(coverage, lang) +
      '<div class="sources"><b>' +
      esc(e.sources) +
      '</b><ol>' +
      refs +
      '</ol></div></aside></div>' +
      webSection(web, lang, financialSnapshot(ctx.facts), company) +
      '<p class="total"><small>' +
      esc(l[6]) +
      '</small>' +
      esc(n.conclusion) +
      cite(n.citations.conclusion) +
      '</p>'
  return (
    '<!doctype html><html lang="' +
    lang +
    '" dir="' +
    (lang === 'ar' ? 'rtl' : 'ltr') +
    '"><head><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">' +
    '<title>' +
    esc(text(company, 100)) +
    '</title><style>' +
    '@page{size:A4;margin:' +
    (n.insight ? '10mm 10mm' : '12mm 14mm 10mm') +
    '}*{box-sizing:border-box}' +
    'body{font:400 9.8pt/1.55 "Pretendard","Malgun Gothic","Noto Sans CJK KR",sans-serif;color:#15171c;margin:0;word-break:keep-all;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}' +
    '.top,.key{display:flex;justify-content:space-between;align-items:baseline}.top{font-size:8pt;color:#5a606b;padding-bottom:5px;border-bottom:1px solid #15171c}' +
    '.company{font-size:11pt;font-weight:700;margin-top:12px}.company span,small{font-size:8pt;font-weight:400;color:#5a606b}' +
    'h1,.memo,.verdict,.total{font-family:"Noto Serif KR","Noto Serif CJK KR","Batang",serif}' +
    'h1{font-size:23pt;line-height:1.34;letter-spacing:-.035em;margin:3px 0 15px;font-weight:900}' +
    '.layout{display:table;width:100%;table-layout:fixed}.main,.side{display:table-cell;vertical-align:top}' +
    '.main{width:65%;padding-inline-end:8mm}.side{width:35%;border-inline-start:1px solid #cfd3d9;padding-inline-start:5mm}' +
    '.lead{margin:0 0 13px}.mine{border-top:2px solid #15171c;padding-top:8px}.key{font-size:8pt;color:#5a606b;gap:6px}' +
    '.memo{font-size:19pt;line-height:1.65;font-weight:700;letter-spacing:-.035em;margin:6px 0}.memo.mid{font-size:14pt}.memo.long{font-size:11pt}' +
    '.mark-supported{text-decoration:underline solid #1f4fd1 2px;text-underline-offset:6px}.mark-uncertain{text-decoration:underline wavy #1f4fd1 2px;text-underline-offset:5px}.legend span{margin-inline-start:12px;text-underline-offset:3px}.legend .mark-supported{ text-decoration-thickness:1.5px}.legend .mark-uncertain{text-decoration-thickness:1.2px}' +
    '.op{display:table;width:100%;margin-top:10px}.verdict,.why{display:table-cell;vertical-align:top}.verdict{width:29%;font-size:16pt;line-height:1.3;color:#1f4fd1;font-weight:900}' +
    '.fix{font:700 11.5pt/1.6 "Noto Serif KR","Noto Serif CJK KR","Batang",serif;color:#1f4fd1;margin-top:6px}.fix small{display:block;font:400 8pt/1.5 sans-serif}' +
    'h2{font-size:12.5pt;font-weight:700;line-height:1.4;margin:13px 0 3px;color:#15171c}h2 small{display:block;font-size:8pt;font-weight:400;line-height:1.35;margin-bottom:2px}p{margin:3px 0}' +
    '.history{border-top:1px solid #cfd3d9;margin-top:10px;padding-top:5px}.history-reason{display:block}.history-row,.checkpoint{display:table;width:100%;padding-top:5px}' +
    '.history-row small,.checkpoint small,.history-row div,.checkpoint div{display:table-cell;vertical-align:top}.history-row small,.checkpoint small{width:29%;color:#5a606b}' +
    '.ruled{margin:13px 0 4px;padding-top:6px;border-top:1px solid #15171c}' +
    '.total{border-top:2px solid #15171c;font-size:15pt;line-height:1.5;font-weight:700;margin-top:12px;padding-top:6px}.total small{display:block}' +
    '.side-block,.chart-block{margin:0 0 13px;break-inside:avoid}.side h4{font-size:10pt;margin:0;line-height:1.5}.side h4 span{font-weight:400;font-size:8pt;color:#5a606b}' +
    '.chart-block svg{display:block;width:100%;height:auto}table{width:100%;border-collapse:collapse;font-size:9pt;line-height:1.5}' +
    'td,th{border-top:1px solid #cfd3d9;padding:3px 0;text-align:end}td:first-child,th:first-child{text-align:start}th{font-size:8pt;color:#5a606b;font-weight:400}' +
    '.personal td{font-size:9pt}.down{color:#b3261e}.glossary,.sources,.coverage{font-size:8pt;line-height:1.6;color:#5a606b}.glossary b{display:inline-block;min-width:15mm}.coverage{border-top:1px solid #cfd3d9;margin-bottom:12px;padding-top:5px}' +
    '.sources ol{padding-inline-start:16px;margin:3px 0}.sources a{color:inherit;text-decoration:underline}sup{font-size:6pt;line-height:0;color:#5a606b}a{color:inherit}' +
    `
    .mast{display:flex;align-items:center;gap:12px;color:#55677a;font-size:9pt}
    .mast span:last-child{order:-1;font-size:12pt;font-weight:700;color:#162f53;flex:1}
    .mast b{order:-1;color:#155ecc;border-inline-end:1px solid #c3d2e2;padding-inline-end:12px}
    .headline{font-family:inherit;font-size:22pt;line-height:1.3;color:#111f35;font-weight:700;letter-spacing:-.045em;margin:9px 0 4px;text-wrap:balance}
    .deck{font-size:10.5pt;line-height:1.55;margin:0;color:#40526a}
    .highlights,.note-pair,.paper,.strip,.change{display:grid;break-inside:avoid}
    .highlights{grid-template-columns:repeat(3,minmax(0,1fr));gap:9px;margin:12px 0 9px}
    .highlights div{display:grid;gap:1px;background:#f2f6fb;padding:9px 13px;border-radius:10px;color:#405574;font-size:9.5pt;font-weight:600}
    .highlights strong{font-size:20pt;line-height:1.24;color:#135bc9;letter-spacing:-.03em}
    .highlights small,.note-pair small{font-size:8.5pt;color:#52647b}
    .note-pair{grid-template-columns:minmax(0,4fr) minmax(0,6fr);background:#e7f1ff;border-radius:10px;padding:11px 14px;margin:9px 0 11px;line-height:1.55;font-size:10pt}
    .note-pair>div{padding-inline-end:14px}.note-pair>div+div{padding-inline:15px 0;border-inline-start:1px solid #bdd4f1}
    .note-pair b{display:block;color:#134ea1;margin-bottom:4px}
    .paper,.strip{grid-template-columns:minmax(0,1.17fr) minmax(0,1fr);gap:7mm}
    .paper{margin:15px 0 0}
    .paper h2,.strip h2,.changes h2{font-family:inherit;font-size:12.5pt;font-weight:700;color:#132844;border-inline-start:4px solid #2569dd;padding-inline-start:8px;line-height:1.18;margin:0 0 9px}
    .rail-block+.rail-block,.changes,.strip{border-top:1px solid #d5e0ea;margin-top:9px;padding-top:8px}
    .article{margin-top:9px;display:grid;gap:5px}.item{line-height:1.48}.item p{margin:0;display:inline}.item p+p{margin-inline-start:5px}
    .item b{color:#193656}
    .change{grid-template-columns:26% minmax(0,1fr);border-top:1px solid #e4eaf2;gap:10px;padding:3px 0;line-height:1.45}
    .change p{margin:0;color:#193858}.changes,.strip{padding-top:11px}
    .quotes .is{background:#f2f7ff;padding:4px 8px;border-radius:5px}.quotes .was,.change p{padding-block:4px}
    .quotes{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;font-size:9.5pt}
    .quotes small{color:#1b559f;font-weight:700;margin-inline-end:3px}.was,.was small{color:#59697d}
    .strip{grid-template-columns:minmax(0,0.85fr) minmax(0,1.15fr)}
    .breakers{padding-inline-start:17px;line-height:1.45;margin:0}.breakers li+li{margin-top:6px}.breakers li::marker{color:#1162cc;font-weight:700}
    .open{color:#445771;margin:7px 0 0;line-height:1.45}
    .terms,.refs{font-size:8.5pt;color:#51657c;line-height:1.5;margin:7px 0 0}
    .terms{border-top:1px solid #d5e0ea;padding-top:6px}.terms span,.refs span{margin-inline-end:8px}
    .refs span{display:inline-block}.refs .date{white-space:nowrap}
    .news{font-size:9pt;margin:3px 0}.strip .news{font-size:9.4pt;line-height:1.45;margin:3px 0}
    .paper .trend,.strip .peers{font-size:9pt}.paper .trend th,.strip .peers th{font-size:8.5pt}.trend th,.peers th{color:#536781}.paper .trend td:last-child,.strip .peers .self td{background:#f0f6ff;color:#144eac}
    .strip .news b a{text-decoration:none}.strip a{text-decoration-color:#aabbd1;text-underline-offset:2px}.refs a{text-decoration-color:#aabbd1}.mast ~ * sup{color:#47688b}.mast ~ * sup a{text-decoration:none}
    @media print{body{print-color-adjust:exact;-webkit-print-color-adjust:exact}}
    @media screen and (max-width:620px){.paper,.strip,.note-pair,.quotes,.change{grid-template-columns:1fr;gap:10px}.note-pair>div+div{border:none;padding:0}.highlights div{padding-inline:5px}.highlights strong{font-size:15pt}.headline{font-size:18pt}}
    ` +
    '.rail-block.boxed{background:#f3f4f6;padding:6px 9px}.paper .fix{font-size:11pt;line-height:1.5;margin-top:4px}.rail-block.boxed+.rail-block{border-top:0}.paper .mine{border:0;padding:0}.paper .legend span{margin-inline-start:8px}.paper .memo{font-size:12.5pt;line-height:1.55;margin:2px 0}.paper .memo.long{font-size:11pt}.paper .op,.paper .verdict,.paper .why{display:block;width:auto;margin-top:2px}.paper .verdict{font-size:15pt}' +
    '.finding{font-size:10.5pt;font-weight:700;line-height:1.45;margin:0}.rates{color:#5a606b;font-size:9pt;margin:1px 0}.bridge{display:block;width:100%;height:auto}.trend,.peers{font-size:8.5pt;line-height:1.4}.trend td,.trend th,.peers td,.peers th{padding:2px 0}.trend td:last-child,.peers .self td{font-weight:700}.peers td:not(:first-child){white-space:nowrap;padding-inline-start:5px}.peers th:last-child{white-space:nowrap}' +
    '.tag{display:inline-block;font-size:7.5pt;font-weight:400;line-height:1.5;padding:0 5px;border:1px solid #8b929e;border-radius:3px;color:#5a606b}.tag-supports{border-color:#1f4fd1;color:#1f4fd1}.tag-challenges{border-color:#b3261e;color:#b3261e}' +
    '.web{border-top:1px solid #15171c;margin-top:12px;padding-top:6px;font-size:8.8pt;line-height:1.5;break-inside:avoid}.web-columns{display:table;width:100%;table-layout:fixed}.web-columns>div{display:table-cell;vertical-align:top;width:50%}.web-columns>div+div{padding-inline-start:6mm}.web h3{font-size:10pt;margin:0 0 2px}.web-meta{font-size:8pt;color:#5a606b}' +
    // Malgun Gothic is wider than the fonts this layout was measured with.
    (n.insight ? 'html[lang=ko] body,html[lang=ja] body{letter-spacing:-.025em}' : '') +
    'html[lang=ar] body,html[lang=ar] h1,html[lang=ar] .memo{font-family:"Noto Naskh Arabic","Noto Sans Arabic",serif}' +
    '</style></head><body>' +
    (n.insight
      ? '<header class="mast"><span>' +
        esc(text(asOf, 40).slice(0, 10)) +
        '</span><b>' +
        esc(e.report) +
        '</b><span>' +
        esc(text(company, 100)) +
        '</span></header><h1 class="headline">' +
        esc(n.title) +
        cite(n.citations.title) +
        '</h1>'
      : '<div class="top"><span>' +
        esc(e.report) +
        '</span><span>' +
        esc(text(asOf, 40)) +
        '</span></div><div class="company">' +
        esc(text(company, 100)) +
        '</div><h1>' +
        esc(n.title) +
        cite(n.citations.title) +
        '</h1>') +
    body +
    '</body></html>'
  )
}
