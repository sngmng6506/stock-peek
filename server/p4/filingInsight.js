// Deterministic analysis of official filing text, done before any model call.
// The model only explains these findings; it never supplies a quote or a diff.
const normalize = (s) => s.normalize('NFKC').replace(/\s+/gu, ' ').trim()
// Must survive NFKC unchanged; an ellipsis character would not.
export const GAP = ' [...] '

// Language that explains why results moved. Tables and boilerplate score low.
const CAUSES =
  /때문|기인|영향으로|힘입어|따라|증가|감소|확대|축소|개선|악화|상승|하락|due to|driven by|primarily|resulted|attributable|offset|increase|decrease|decline|higher|lower/giu
const TOPICS =
  /매출|영업이익|원가|비용|판가|가격|수요|공급|재고|가동률|환율|부문|수주|고객|투자|위험|revenue|operating income|margin|cost|pric|demand|supply|inventor|segment|customer|capacity|backlog|risk/giu
const RISKS =
  /위험|불확실|수요|공급|경쟁|규제|소송|원가|가격|환율|재고|투자|고객|감소|증가|지연|중단|risk|uncertain|demand|supply|compet|regulat|litigation|tariff|cost|inventor|customer|delay|declin|adverse|weakness|export/giu

const hits = (s, pattern) => new Set((s.match(pattern) || []).map((m) => m.toLowerCase())).size
const digitShare = (s) => (s.match(/[\d,.%()-]/gu) || []).length / Math.max(1, s.length)
export const causeScore = (s) =>
  hits(s, CAUSES) * 2 + hits(s, TOPICS) - (digitShare(s) > 0.3 ? 6 : 0)

export function sentences(raw) {
  return normalize(raw)
    .split(GAP.trim())
    .flatMap((part) => part.split(/(?<=[.!?。]|다\.)\s+(?=\S)/u))
    .map((s) => s.trim())
    .filter(Boolean)
}

// Group whole sentences into bounded, verbatim chunks. A long run without
// punctuation (usually a table) is cut at a space.
export function chunkSentences(raw, limit) {
  const chunks = []
  for (const part of normalize(raw).split(GAP.trim())) {
    let current = ''
    const push = () => {
      if (current.trim()) chunks.push(current.trim())
      current = ''
    }
    for (const sentence of sentences(part)) {
      let rest = sentence
      while (rest.length > limit) {
        push()
        const space = rest.lastIndexOf(' ', limit)
        const end = space > limit / 2 ? space : limit
        chunks.push(rest.slice(0, end).trim())
        rest = rest.slice(end).trim()
      }
      if (current && current.length + 1 + rest.length > limit) push()
      current += (current ? ' ' : '') + rest
    }
    push()
  }
  return chunks
}

// Read the whole document and keep its most explanatory passages, instead of
// one contiguous window that may miss the discussion of results entirely.
export function selectPassages(raw, limit = 30000) {
  const text = normalize(raw)
  if (text.length <= limit) return text
  const size = 1400
  const ranked = chunkSentences(text, size)
    .map((s, index) => ({ s, index, score: causeScore(s) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
  const picked = []
  let used = 0
  for (const item of ranked) {
    if (used + item.s.length + GAP.length > limit) break
    picked.push(item)
    used += item.s.length + GAP.length
  }
  picked.sort((a, b) => a.index - b.index)
  return picked
    .map((p, i) => (i && picked[i - 1].index + 1 !== p.index ? GAP : i ? ' ' : '') + p.s)
    .join('')
}

const mask = (s) => s.toLowerCase().replace(/\d[\d,.]*/gu, '#')
// Character n-grams tolerate Korean and Japanese particles and verb endings,
// which defeat whole-word comparison. Latin text needs longer grams.
function grams(raw) {
  const s = mask(raw).replace(/[^\p{L}#]+/gu, ' ')
  const n = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/u.test(s) ? 2 : 4
  const set = new Set()
  for (let i = 0; i + n <= s.length; i++) set.add(s.slice(i, i + n))
  return set
}
const SAME = 0.45
function similarity(a, b) {
  let common = 0
  for (const g of a) if (b.has(g)) common++
  return (2 * common) / (a.size + b.size || 1)
}
// Expectations and exposures matter more than another period's results, which
// are new in every filing by definition.
const OUTLOOK =
  /수 있|예상|전망|계획|불확실|위험|의존|대부분|우려|may|might|could|expect|anticipat|believe|uncertain|depend|substantial/giu
const RESULT =
  /(?:증가|감소|상승|하락|기록)(?:하였|했|한 것)|기인|(?:increased|decreased|declined|rose|fell)\b/giu
const wordingScore = (s) => hits(s, RISKS) + 2 * hits(s, OUTLOOK) - 3 * hits(s, RESULT)

/**
 * Sentence-level differences between two filings of the same type. Changes in
 * numbers or dates alone are ignored. Output is verbatim filing text.
 */
export function compareWording(currentRaw, previousRaw, { max = 14 } = {}) {
  const usable = (raw) => {
    const seen = new Map()
    for (const s of sentences(raw)) {
      if (s.length < 25 || s.length > 240 || digitShare(s) > 0.25) continue
      const key = mask(s)
      if (!seen.has(key)) seen.set(key, s)
    }
    return seen
  }
  const current = usable(currentRaw),
    previous = usable(previousRaw)
  if (!current.size || !previous.size) return []
  const only = (a, b) =>
    [...a]
      .filter(([key]) => !b.has(key))
      .map(([, text], index) => ({ text, index, score: wordingScore(text), grams: grams(text) }))
  const added = only(current, previous),
    dropped = only(previous, current)
  const best = (item, pool) => {
    let match = null,
      value = 0
    for (const other of pool) {
      const s = similarity(item.grams, other.grams)
      if (s > value) {
        value = s
        match = other
      }
    }
    return { match, value }
  }
  const rank = (list) =>
    list
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .slice(0, 150)
  const out = { changed: [], new: [], removed: [] },
    used = new Set()
  for (const item of rank(added)) {
    const { match, value } = best(item, dropped)
    if (value >= SAME && !used.has(match)) {
      used.add(match)
      out.changed.push({ kind: 'changed', before: match.text, after: item.text })
    } else if (value < SAME) out.new.push({ kind: 'new', before: null, after: item.text })
  }
  for (const item of rank(dropped)) {
    if (used.has(item)) continue
    if (best(item, added).value < SAME)
      out.removed.push({ kind: 'removed', before: item.text, after: null })
  }
  return [...out.changed.slice(0, 6), ...out.new.slice(0, 5), ...out.removed.slice(0, 3)]
    .slice(0, max)
    .map((c, i) => ({ id: 'w' + i, ...c }))
}
