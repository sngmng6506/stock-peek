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

// Caller must retrieve the source text from a trusted official filing, not from model output.
function contextOf({ sources = [], financialSources = [], facts = [], memo = '' } = {}) {
  if (
    !Array.isArray(sources) ||
    sources.length > 8 ||
    !Array.isArray(financialSources) ||
    financialSources.length > 8 ||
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
export function validateTrialNarrative(draft, input) {
  const ctx = contextOf(input)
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
  for (const key of ['title', 'summary', 'comment', 'conclusion'])
    citations[key] = citation(draft.citations?.[key], ctx)
  if (draft.view.revision) citations.revision = citation(draft.citations?.revision, ctx)
  if (draft.view.unverified) citations.unverified = citation(draft.citations?.unverified, ctx)
  const revision = prose(draft.view.revision || '', 42, ctx, true)
  if (revision && !['revise', 'reset'].includes(verdict)) fail('REVISION')
  if (!Array.isArray(draft.checkpoints) || draft.checkpoints.length > 3) fail('CHECKPOINT')
  const checkpoints = draft.checkpoints.map((c) => ({
    when: prose(c.when, 24, ctx),
    check: prose(c.check, 18, ctx),
    meaning: prose(c.meaning, 38, ctx),
    evidence: citation(c.evidence, ctx)
  }))
  return {
    title: prose(draft.title, 28, ctx),
    summary: prose(draft.summary, 130, ctx),
    view: {
      verdict,
      support,
      reconsider,
      supportNote: editorialNote(draft.view.supportNote, support, ctx),
      reconsiderNote: editorialNote(draft.view.reconsiderNote, reconsider, ctx),
      memoMarks: memoAnnotations(
        draft.view.memoMarks,
        support,
        reconsider,
        citations.unverified,
        ctx
      ),
      changes: editorialChanges(draft.view.changes, ctx),
      comment: prose(draft.view.comment, 90, ctx),
      unverified: prose(draft.view.unverified || '', 90, ctx, true),
      revision: ['revise', 'reset'].includes(verdict) ? revision : ''
    },
    checkpoints,
    citations,
    conclusion: prose(draft.conclusion, 45, ctx)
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
    peers: '함께 볼 회사',
    note: '웹 검색 참고 자료이며 공시 근거와 판단에는 쓰지 않았습니다. 추천이 아닙니다.',
    undated: '날짜 미확인',
    industry: '같은 업종 코드',
    none: '확인된 항목 없음',
    failed: '불러오지 못함'
  },
  en: {
    news: 'Related news',
    peers: 'Similar companies',
    note: 'Web search reference only. Not used as filing evidence or in the assessment. Not a recommendation.',
    undated: 'Date unconfirmed',
    industry: 'Same industry code',
    none: 'No verified items',
    failed: 'Could not be retrieved'
  },
  ja: {
    news: '関連ニュース',
    peers: '似た事業の会社',
    note: 'ウェブ検索による参考情報で、開示の根拠や判断には使っていません。推奨ではありません。',
    undated: '日付未確認',
    industry: '同じ業種コード',
    none: '確認できた項目なし',
    failed: '取得できませんでした'
  },
  ar: {
    news: 'أخبار ذات صلة',
    peers: 'شركات مشابهة',
    note: 'مرجع من البحث على الويب فقط، ولم يُستخدم كدليل إفصاح أو في التقييم. ليست توصية.',
    undated: 'التاريخ غير مؤكد',
    industry: 'رمز القطاع نفسه',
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
      sameIndustry: c.sameIndustry === true
    })
    if (peers.length === 3) break
  }
  const issues = ['news', 'peers'].filter(
    (k) => Array.isArray(raw.issues) && raw.issues.includes(k)
  )
  return { news, peers, issues }
}

function webSection(web, lang) {
  if (!web) return ''
  const w = webLabels[lang]
  const host = (url) => new URL(url).hostname.replace(/^www\./, '')
  const link = (url) => '<a href="' + esc(url) + '">' + esc(host(url)) + '</a>'
  const column = (key, rows) =>
    '<div><h3>' +
    esc(w[key]) +
    '</h3>' +
    (rows.length
      ? rows.join('')
      : '<p class="web-meta">' + esc(web.issues.includes(key) ? w.failed : w.none) + '</p>') +
    '</div>'
  return (
    '<section class="web"><div class="web-columns">' +
    column(
      'news',
      web.news.map(
        (n) =>
          '<p><b>' +
          esc(n.headline) +
          '</b><br>' +
          esc(n.summary) +
          ' <span class="web-meta">' +
          link(n.url) +
          ' · ' +
          esc(n.publishedAt || w.undated) +
          '</span></p>'
      )
    ) +
    column(
      'peers',
      web.peers.map(
        (c) =>
          '<p><b><bdi>' +
          esc(c.name) +
          '</bdi></b> <span class="web-meta">' +
          esc(c.symbol) +
          (c.sameIndustry ? ' · ' + esc(w.industry) : '') +
          '</span><br>' +
          esc(c.reason) +
          ' <span class="web-meta">' +
          link(c.url) +
          '</span></p>'
      )
    ) +
    '</div><p class="web-meta">' +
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
  webContext = null
}) {
  const lang = Object.hasOwn(labels, locale) ? locale : 'ko',
    l = labels[lang],
    e = editorial[lang]
  const ctx = contextOf({ memo, facts, sources, financialSources }),
    n = validateTrialNarrative(narrative, { memo, facts, sources, financialSources })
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
        esc(s.publishedAt) +
        '</li>'
    )
    .join('')
  const f = financialPanels(ctx.facts, ids, lang)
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
    '@page{size:A4;margin:12mm 14mm 10mm}*{box-sizing:border-box}' +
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
    '.web{border-top:1px solid #15171c;margin-top:12px;padding-top:6px;font-size:8.8pt;line-height:1.5;break-inside:avoid}.web-columns{display:table;width:100%;table-layout:fixed}.web-columns>div{display:table-cell;vertical-align:top;width:50%}.web-columns>div+div{padding-inline-start:6mm}.web h3{font-size:10pt;margin:0 0 2px}.web-meta{font-size:8pt;color:#5a606b}' +
    'html[lang=ar] body,html[lang=ar] h1,html[lang=ar] .memo{font-family:"Noto Naskh Arabic","Noto Sans Arabic",serif}' +
    '</style></head><body><div class="top"><span>' +
    esc(e.report) +
    '</span><span>' +
    esc(text(asOf, 40)) +
    '</span></div>' +
    '<div class="company">' +
    esc(text(company, 100)) +
    '</div><h1>' +
    esc(n.title) +
    cite(n.citations.title) +
    '</h1>' +
    '<div class="layout"><main class="main"><p class="lead">' +
    esc(n.summary) +
    cite(n.citations.summary) +
    '</p>' +
    (ctx.memo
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
        '</b><div class="why"><small>' +
        esc(e.reason) +
        '</small><p>' +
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
        '</section>' +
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
    webSection(normalizeWebContext(webContext), lang) +
    '<p class="total"><small>' +
    esc(l[6]) +
    '</small>' +
    esc(n.conclusion) +
    cite(n.citations.conclusion) +
    '</p></body></html>'
  )
}
