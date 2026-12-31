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
function contextOf({ sources = [], facts = [], memo = '' } = {}) {
  if (!Array.isArray(sources) || sources.length > 8 || !Array.isArray(facts) || facts.length > 250)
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
    factIds.add(f.id)
    return {
      id: f.id,
      label: text(f.label, 60),
      period: text(f.period, 30),
      value: f.value,
      unit: text(f.unit, 30),
      sourceId: f.sourceId,
      basis: f.basis,
      start: f.start,
      end: f.end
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
const locales = { ko: 'ko-KR', en: 'en-US', ja: 'ja-JP', ar: 'ar' }
function displayAmount(value, unit, lang, withUnit = true) {
  if (lang === 'ko' && unit === 'KRW' && Math.abs(value) >= 100000000)
    return (
      new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 1 }).format(value / 100000000) +
      (withUnit ? '억원' : '')
    )
  const notation = Math.abs(value) >= 1000000 ? 'compact' : 'standard'
  return (
    new Intl.NumberFormat(locales[lang], { notation, maximumFractionDigits: 2 }).format(value) +
    (withUnit ? ' ' + unit : '')
  )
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
export function comparableChanges(rows) {
  const current = rows.at(-1),
    c = current && quarterRange(current),
    day = 86400000
  if (!c) return { yoy: null, qoq: null }
  const candidates = rows
    .slice(0, -1)
    .filter((f) => f.unit === current.unit)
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
          sourceId: matches[0].f.sourceId
        }
      : null
  return { yoy: change(y), qoq: change(q) }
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
            esc(displayAmount(f.value, f.unit, lang, false)) +
            '</text>' +
            '<text x="' +
            x +
            '" y="' +
            (H - 2) +
            '" text-anchor="middle" font-size="10.3" fill="#5a606b">' +
            esc(f.period) +
            '</text>'
          )
        })
        .join('')
      const latest = rows.at(-1),
        source = ids.get(latest.sourceId)
      const unit =
        lang === 'ko' && latest.unit === 'KRW' && Math.abs(latest.value) >= 100000000
          ? '억원'
          : latest.unit
      return (
        '<div class="chart-block"><h4>' +
        esc(label) +
        ' <span>' +
        esc(unit) +
        '</span> <sup><a href="#src-' +
        source +
        '">[' +
        source +
        ']</a></sup></h4>' +
        '<svg viewBox="0 0 ' +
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
  if (!changes.length) return chart
  const pct = (v, currentSource) =>
    v == null
      ? '—'
      : (v.value > 0 ? '+' : '') +
        v.value.toFixed(1) +
        '%' +
        '<sup><a href="#src-' +
        ids.get(v.sourceId) +
        '">[' +
        ids.get(v.sourceId) +
        ']</a>' +
        (v.sourceId === currentSource
          ? ''
          : '<a href="#src-' + ids.get(currentSource) + '">[' + ids.get(currentSource) + ']</a>') +
        '</sup>'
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
          pct(r.yoy, r.rows.at(-1).sourceId) +
          '</td><td class="' +
          (r.qoq?.value < 0 ? 'down' : '') +
          '">' +
          pct(r.qoq, r.rows.at(-1).sourceId) +
          '</td></tr>'
      )
      .join('') +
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
          '<div><small>' +
          esc(String(h.version || '').slice(0, 12)) +
          ' ' +
          esc(h.date) +
          '</small><p>' +
          esc(h.text) +
          (typeof h.reason === 'string' && h.reason.length <= 40 && h.reason
            ? '<small>' + esc(h.reason) + '</small>'
            : '') +
          '</p></div>'
      )
      .join('') +
    '</div>'
  )
}

/** Editorial print layout. localContext is rendered locally only and must never
 * be passed to a model or server. Actual PDF page count is checked separately. */
export function renderTrialReport({
  company,
  asOf,
  locale = 'ko',
  memo = '',
  facts = [],
  sources = [],
  narrative,
  localContext = null
}) {
  const lang = Object.hasOwn(labels, locale) ? locale : 'ko',
    l = labels[lang],
    e = editorial[lang]
  const ctx = contextOf({ memo, facts, sources }),
    n = validateTrialNarrative(narrative, { memo, facts, sources })
  const ids = new Map([...ctx.byId.keys()].map((id, i) => [id, i + 1]))
  const cite = (c) =>
    '<sup><a href="#src-' + ids.get(c.sourceId) + '">[' + ids.get(c.sourceId) + ']</a></sup>'
  const quotes = (list) => list.map((c) => '<p>' + esc(c.quote) + cite(c) + '</p>').join('')
  const verdict = l[9 + opinions.indexOf(n.view.verdict)]
  const marked = markedMemo(ctx.memo, localContext?.memoMarks)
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
      '</p></div>'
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
    'body{font:400 9.8pt/1.65 "Pretendard","Malgun Gothic","Noto Sans CJK KR",sans-serif;color:#15171c;margin:0;word-break:keep-all;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}' +
    '.top,.key{display:flex;justify-content:space-between;align-items:baseline}.top{font-size:8pt;color:#5a606b;padding-bottom:5px;border-bottom:1px solid #15171c}' +
    '.company{font-size:11pt;font-weight:700;margin-top:12px}.company span,small{font-size:8pt;font-weight:400;color:#5a606b}' +
    'h1,.memo,.verdict,.total{font-family:"Noto Serif KR","Noto Serif CJK KR","Batang",serif}' +
    'h1{font-size:23pt;line-height:1.34;letter-spacing:-.035em;margin:3px 0 18px;font-weight:900}' +
    '.layout{display:table;width:100%;table-layout:fixed}.main,.side{display:table-cell;vertical-align:top}' +
    '.main{width:65%;padding-inline-end:8mm}.side{width:35%;border-inline-start:1px solid #cfd3d9;padding-inline-start:5mm}' +
    '.lead{margin:0 0 18px}.mine{border-top:2px solid #15171c;padding-top:8px}.key{font-size:8pt;color:#5a606b;gap:6px}' +
    '.memo{font-size:19pt;line-height:1.65;font-weight:700;letter-spacing:-.035em;margin:6px 0}.memo.mid{font-size:14pt}.memo.long{font-size:11pt}' +
    '.mark-supported{border-bottom:2px solid #1f4fd1}.mark-uncertain{border-bottom:2px dotted #1f4fd1}.legend span{margin-inline-start:8px}' +
    '.op{display:table;width:100%;margin-top:10px}.verdict,.why{display:table-cell;vertical-align:top}.verdict{width:29%;font-size:16pt;line-height:1.3;color:#1f4fd1;font-weight:900}' +
    '.fix{font:700 11.5pt/1.6 "Noto Serif KR","Noto Serif CJK KR","Batang",serif;color:#1f4fd1;margin-top:6px}.fix small{display:block;font:400 8pt/1.5 sans-serif}' +
    'h2{font-size:12.5pt;font-weight:700;line-height:1.4;margin:18px 0 4px;color:#15171c}h2 small{display:block;font-size:8pt;font-weight:400;line-height:1.35;margin-bottom:2px}p{margin:3px 0}' +
    '.history{border-top:1px solid #cfd3d9;margin-top:14px;padding-top:6px}.history-row,.checkpoint{display:table;width:100%;padding-top:5px}' +
    '.history-row small,.checkpoint small,.history-row div,.checkpoint div{display:table-cell;vertical-align:top}.history-row small,.checkpoint small{width:29%;color:#5a606b}' +
    '.ruled{margin:18px 0 4px;padding-top:8px;border-top:1px solid #15171c}' +
    '.total{border-top:2px solid #15171c;font-size:15pt;line-height:1.5;font-weight:700;margin-top:18px;padding-top:8px}.total small{display:block}' +
    '.side-block,.chart-block{margin:0 0 13px;break-inside:avoid}.side h4{font-size:10pt;margin:0;line-height:1.5}.side h4 span{font-weight:400;font-size:8pt;color:#5a606b}' +
    '.chart-block svg{display:block;width:100%;height:auto}table{width:100%;border-collapse:collapse;font-size:9pt;line-height:1.5}' +
    'td,th{border-top:1px solid #cfd3d9;padding:3px 0;text-align:end}td:first-child,th:first-child{text-align:start}th{font-size:8pt;color:#5a606b;font-weight:400}' +
    '.personal td{font-size:9pt}.down{color:#b3261e}.glossary,.sources{font-size:8pt;line-height:1.6;color:#5a606b}.glossary b{display:inline-block;min-width:15mm}' +
    '.sources ol{padding-inline-start:16px;margin:3px 0}.sources a{color:inherit;text-decoration:underline}sup{font-size:6pt;line-height:0;color:#5a606b}a{color:inherit}' +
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
    '<section class="mine">' +
    (ctx.memo
      ? '<div class="key"><span>' +
        esc(e.perspective) +
        '</span><span class="legend">' +
        legend +
        '</span></div>' +
        '<p class="memo ' +
        memoClass +
        '">' +
        marked.html +
        '</p>'
      : '') +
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
    (n.view.support.length
      ? '<h2><small>' + esc(e.excerpt) + '</small>' + esc(l[3]) + '</h2>' + quotes(n.view.support)
      : '') +
    (n.view.reconsider.length
      ? '<h2><small>' +
        esc(e.excerpt) +
        '</small>' +
        esc(l[4]) +
        '</h2>' +
        quotes(n.view.reconsider)
      : '') +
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
    '<div class="sources"><b>' +
    esc(e.sources) +
    '</b><ol>' +
    refs +
    '</ol></div></aside></div>' +
    '<p class="total"><small>' +
    esc(l[6]) +
    '</small>' +
    esc(n.conclusion) +
    cite(n.citations.conclusion) +
    '</p></body></html>'
  )
}
