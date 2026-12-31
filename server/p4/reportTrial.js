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
      comment: prose(draft.view.comment, 70, ctx),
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

// Render up to two financial series, in the chronological order supplied by the
// official-data adapter. Values and labels never come from the language model.
function financialPanels(facts, ids) {
  const groups = new Map()
  for (const fact of facts) {
    const key = fact.label
    const group = groups.get(key) || []
    if (group.length && group[0].unit !== fact.unit) fail('FACT_UNIT')
    if (group.some((f) => f.period === fact.period)) fail('FACT_PERIOD')
    group.push(fact)
    groups.set(key, group)
  }
  if (groups.size > 2) fail('FACT_SERIES')
  return [...groups.entries()]
    .map(([label, all]) => {
      const rows = all.slice(-5)
      const lo = Math.min(0, ...rows.map((f) => f.value))
      const hi = Math.max(0, ...rows.map((f) => f.value))
      const span = hi - lo || 1
      const y = (v) => 8 + (48 * (hi - v)) / span
      const zero = y(0)
      const bars = rows
        .map((f, i) => {
          const x = 12 + 58 * i,
            pos = y(f.value)
          return `<rect x="${x}" y="${Math.min(pos, zero).toFixed(2)}" width="32" height="${Math.abs(pos - zero).toFixed(2)}" fill="${i === rows.length - 1 ? '#1f3a5f' : '#92a4b8'}"/><text x="${x + 16}" y="68" text-anchor="middle">${esc(f.period)}</text>`
        })
        .join('')
      const table = rows
        .map(
          (f) =>
            `<tr><td>${esc(f.period)}</td><td>${esc(f.value)} ${esc(f.unit)} <sup>[${ids.get(f.sourceId)}]</sup></td></tr>`
        )
        .join('')
      return `<div class="panel"><strong>${esc(label)}</strong><svg viewBox="0 0 300 74" role="img" aria-label="${esc(label)}"><line x1="5" y1="${zero.toFixed(2)}" x2="295" y2="${zero.toFixed(2)}" stroke="#4b5768" stroke-width="0.7"/>${bars}</svg><table>${table}</table></div>`
    })
    .join('')
}

/** Safe, static print HTML. Caller must measure actual PDF pages; CSS alone
 * cannot guarantee one page in every language, font or print engine. */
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
    ctx = contextOf({ memo, facts, sources })
  const n = validateTrialNarrative(narrative, { memo, facts, sources })
  const ids = new Map([...ctx.byId.keys()].map((id, i) => [id, i + 1]))
  const cite = (e) => `<sup>[${ids.get(e.sourceId)}]</sup>`
  const q = (list) => list.map((e) => `<p>“${esc(e.quote)}”${cite(e)}</p>`).join('')
  const verdict = l[9 + opinions.indexOf(n.view.verdict)]
  const f = financialPanels(ctx.facts, ids)
  const checkpoints = n.checkpoints
    .map(
      (c) =>
        `<tr><td>${esc(c.when)}</td><td>${esc(c.check)}</td><td>${esc(c.meaning)}${cite(c.evidence)}</td></tr>`
    )
    .join('')
  const refs = [...ctx.byId.values()]
    .map((s) => `<li><a href="${esc(s.url)}">${esc(s.title)}</a> · ${esc(s.publishedAt)}</li>`)
    .join('')
  return `<!doctype html><html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${esc(text(company, 100))}</title><style>
@page{size:A4;margin:12mm}*{box-sizing:border-box}body{font:9.8pt/1.35 Arial,"Noto Serif KR",sans-serif;color:#1c2330;margin:0}h1{font-size:20pt;color:#1f3a5f;margin:0}h2{font-size:10.5pt;color:#1f3a5f;margin:8px 0 3px}h3{font-size:13pt;margin:4px 0}p{margin:3px 0}small,li{font-size:8pt;color:#4b5768}table{border-collapse:collapse;width:100%;font-size:9pt}td{border-bottom:1px solid #dce2e8;padding:3px}sup{font-size:7pt}a{color:#1f3a5f}.opinion{background:#1f3a5f;color:white;padding:2px 6px}section{break-inside:avoid}.panels{display:flex;gap:12px}.panel{flex:1;min-width:0}.panel svg{display:block;width:100%;height:58px;font:7px Arial;overflow:visible}ol{padding-inline-start:18px;margin:3px 0}
</style></head><body><header><small>${esc(l[0])} · ${esc(text(asOf, 40))}</small><h1>${esc(text(company, 100))}</h1><h3>${esc(n.title)}${cite(n.citations.title)}</h3><p>${esc(n.summary)}${cite(n.citations.summary)}</p></header>
<section><h2>${esc(l[1])}</h2><div class="panels">${f}</div></section>
<section><h2>${esc(l[2])} <span class="opinion">${esc(verdict)}</span></h2><p>${esc(ctx.memo)}</p><p>${esc(n.view.comment)}${cite(n.citations.comment)}</p><h2>${esc(l[3])}</h2>${q(n.view.support)}<h2>${esc(l[4])}</h2>${q(n.view.reconsider)}${n.view.revision ? '<p>' + esc(n.view.revision) + cite(n.citations.revision) + '</p>' : ''}</section>
<section><h2>${esc(l[5])}</h2><table>${checkpoints}</table></section>
<section><h2>${esc(l[6])}</h2><p>${esc(n.conclusion)}${cite(n.citations.conclusion)}</p></section>
<section><h2>${esc(l[7])}</h2><ol>${refs}</ol></section></body></html>`
}
