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
      sourceId: f.sourceId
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

const extra = {
  ko: {
    reason: '판단 이유',
    revision: '수정안',
    unknown: '이 자료로 확인되지 않은 점',
    selected: '선택한 관점',
    evidence: '공시 원문',
    question: '확인할 질문',
    meaning: '관점에 주는 의미',
    noEvidence: '확인된 근거가 부족합니다.',
    latest: '최근',
    source: '원문 보기'
  },
  en: {
    reason: 'Reason for assessment',
    revision: 'Suggested revision',
    unknown: 'Not established by these sources',
    selected: 'Selected perspective',
    evidence: 'Filing excerpt',
    question: 'Question to check',
    meaning: 'Implication for the perspective',
    noEvidence: 'Insufficient evidence.',
    latest: 'Latest',
    source: 'Open source'
  },
  ja: {
    reason: '判断理由',
    revision: '修正案',
    unknown: 'この資料では確認できない点',
    selected: '選択した見方',
    evidence: '開示原文',
    question: '確認する問い',
    meaning: '見方への意味',
    noEvidence: '根拠が不足しています。',
    latest: '最新',
    source: '原文を見る'
  },
  ar: {
    reason: 'سبب التقييم',
    revision: 'التعديل المقترح',
    unknown: 'ما لم تثبته هذه المصادر',
    selected: 'المنظور المختار',
    evidence: 'مقتطف من الإفصاح',
    question: 'سؤال للتحقق',
    meaning: 'دلالته للمنظور',
    noEvidence: 'الأدلة غير كافية.',
    latest: 'الأحدث',
    source: 'فتح المصدر'
  }
}
function displayAmount(value, unit, lang) {
  if (lang === 'ko' && unit === 'KRW' && Math.abs(value) >= 100000000)
    return (
      new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 1 }).format(value / 100000000) +
      '억원'
    )
  const locale = { ko: 'ko-KR', en: 'en-US', ja: 'ja-JP', ar: 'ar' }[lang]
  const size = Math.abs(value) >= 1000000 ? 'compact' : 'standard'
  return (
    new Intl.NumberFormat(locale, { notation: size, maximumFractionDigits: 2 }).format(value) +
    ' ' +
    unit
  )
}

// Render up to two financial series, in chronological order supplied by the
// official-data adapter. Values and labels never come from the language model.
function financialPanels(facts, ids, lang) {
  const groups = new Map()
  for (const fact of facts) {
    const group = groups.get(fact.label) || []
    if (group.length && group[0].unit !== fact.unit) fail('FACT_UNIT')
    if (group.some((f) => f.period === fact.period)) fail('FACT_PERIOD')
    group.push(fact)
    groups.set(fact.label, group)
  }
  if (groups.size > 2) fail('FACT_SERIES')
  return [...groups.entries()]
    .map(([label, all]) => {
      const rows = all.slice(-5)
      const lo = Math.min(0, ...rows.map((f) => f.value))
      const hi = Math.max(0, ...rows.map((f) => f.value))
      const span = hi - lo || 1
      const y = (v) => 6 + (40 * (hi - v)) / span
      const zero = y(0)
      const bars = rows
        .map((f, i) => {
          const x = 10 + 38 * i,
            pos = y(f.value)
          return `<rect x="${x}" y="${Math.min(pos, zero).toFixed(2)}" width="23" height="${Math.abs(pos - zero).toFixed(2)}" fill="${i === rows.length - 1 ? '#1f3a5f' : '#92a4b8'}"/>`
        })
        .join('')
      const table = rows
        .map(
          (f, i) =>
            `<tr class="${i === rows.length - 1 ? 'latest' : ''}"><td>${esc(f.period)}</td><td title="${esc(f.value + ' ' + f.unit)}">${esc(displayAmount(f.value, f.unit, lang))}</td><td><a href="#src-${ids.get(f.sourceId)}">[${ids.get(f.sourceId)}]</a></td></tr>`
        )
        .join('')
      return `<div class="panel"><strong>${esc(label)}</strong><svg viewBox="0 0 200 50" role="img" aria-label="${esc(label)}"><line x1="4" y1="${zero.toFixed(2)}" x2="196" y2="${zero.toFixed(2)}" stroke="#4b5768" stroke-width="0.7"/>${bars}</svg><table>${table}</table></div>`
    })
    .join('')
}

/** Safe, static print HTML. Actual PDF page count must still be checked. */
export function renderTrialReport({
  company,
  asOf,
  locale = 'ko',
  memo = '',
  facts = [],
  sources = [],
  narrative
}) {
  const lang = Object.hasOwn(labels, locale) ? locale : 'ko'
  const l = labels[lang],
    e = extra[lang],
    ctx = contextOf({ memo, facts, sources })
  const n = validateTrialNarrative(narrative, { memo, facts, sources })
  const ids = new Map([...ctx.byId.keys()].map((id, i) => [id, i + 1]))
  const cite = (c) =>
    `<sup><a href="#src-${ids.get(c.sourceId)}">[${ids.get(c.sourceId)}]</a></sup>`
  const quotes = (list) =>
    list
      .map(
        (c) =>
          `<blockquote><small>${esc(e.evidence)}</small><p>“${esc(c.quote)}”${cite(c)}</p></blockquote>`
      )
      .join('')
  const verdict = l[9 + opinions.indexOf(n.view.verdict)]
  const f = financialPanels(ctx.facts, ids, lang)
  const checkpoints = n.checkpoints
    .map(
      (c) =>
        `<div class="checkpoint"><small>${esc(c.when)}</small><p><b>${esc(c.check)}</b>${cite(c.evidence)}</p><small>${esc(e.meaning)}</small><p>${esc(c.meaning)}</p></div>`
    )
    .join('')
  const refs = [...ctx.byId.values()]
    .map(
      (s) =>
        `<li id="src-${ids.get(s.id)}"><a href="${esc(s.url)}">${esc(s.title)}</a> · ${esc(s.publishedAt)}</li>`
    )
    .join('')
  const unknown = n.view.unverified
    ? `<h2>${esc(e.unknown)}</h2><p>${esc(n.view.unverified)}${cite(n.citations.unverified)}</p>`
    : ''
  return `<!doctype html><html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${esc(text(company, 100))}</title><style>
@page{size:A4;margin:12mm}*{box-sizing:border-box}
body{font:10.5pt/1.42 Arial,"Noto Sans CJK KR",sans-serif;color:#1c2330;margin:0}
header{border-bottom:2px solid #1f3a5f;padding-bottom:8px;margin-bottom:8px}
h1{font:700 20pt/1.15 Arial,"Noto Sans CJK KR",sans-serif;color:#1c2330;margin:5px 0}
h3{font-size:14pt;line-height:1.25;color:#1f3a5f;margin:5px 0}
h2{font-size:11pt;color:#1f3a5f;margin:10px 0 3px}
p{margin:3px 0}small{font-size:8pt;color:#4b5768}
.layout{display:table;width:100%;table-layout:fixed}
.main,.side{display:table-cell;vertical-align:top}
.main{width:67%;padding-inline-end:12px}.side{width:33%;border-inline-start:1px solid #c8d0db;padding-inline-start:12px}
.opinion{display:inline-block;background:#1f3a5f;color:white;padding:2px 7px;font-weight:bold}
.reason{border-inline-start:3px solid #1f3a5f;padding-inline-start:7px;margin:5px 0}
blockquote{margin:5px 0;padding:4px 7px;background:#f3f5f8;border-inline-start:2px solid #92a4b8;overflow-wrap:anywhere}
table{border-collapse:collapse;width:100%;font-size:9pt}td{border-bottom:1px solid #dce2e8;padding:2px}
td:nth-child(2){text-align:end}.latest{font-weight:bold;color:#1f3a5f}
.panel{margin:0 0 9px;break-inside:avoid}.panel svg{display:block;width:100%;height:auto}
sup{font-size:7pt}a{color:#1f3a5f;text-decoration:underline}
.checkpoint{border-top:1px solid #c8d0db;padding:4px 0;break-inside:avoid}
section{break-inside:auto}ol{padding-inline-start:16px;margin:3px 0}
li{font-size:8pt;color:#4b5768;overflow-wrap:anywhere;margin:3px 0}
</style></head><body><header><small>${esc(l[0])} · ${esc(text(asOf, 40))}</small>
<h1>${esc(text(company, 100))}</h1><h3>${esc(n.title)}${cite(n.citations.title)}</h3>
<p>${esc(n.summary)}${cite(n.citations.summary)}</p></header>
<div class="layout"><main class="main">
<section><h2>${esc(l[2])} <span class="opinion">${esc(verdict)}</span></h2>
${ctx.memo ? `<small>${esc(e.selected)}</small><p>${esc(ctx.memo)}</p>` : ''}
<div class="reason"><small>${esc(e.reason)}</small><p>${esc(n.view.comment)}${cite(n.citations.comment)}</p></div>
${n.view.support.length ? `<h2>${esc(l[3])}</h2>${quotes(n.view.support)}` : ''}
${n.view.reconsider.length ? `<h2>${esc(l[4])}</h2>${quotes(n.view.reconsider)}` : ''}
${unknown}
${n.view.revision ? `<small>${esc(e.revision)}</small><p>${esc(n.view.revision)}${cite(n.citations.revision)}</p>` : ''}</section>
${checkpoints ? `<section><h2>${esc(l[5])}</h2>${checkpoints}</section>` : ''}
<section><h2>${esc(l[6])}</h2><p>${esc(n.conclusion)}${cite(n.citations.conclusion)}</p></section>
</main><aside class="side"><section><h2>${esc(l[1])}</h2>${f || `<small>${esc(e.noEvidence)}</small>`}</section>
<section><h2>${esc(l[7])}</h2><ol>${refs}</ol></section></aside></div></body></html>`
}
