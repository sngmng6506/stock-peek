// Local-only report context. Never spread this object into an HTTP request.
import { getMarket } from './markets.js'
import { getLanguageInfo, isSupportedLanguage } from './languages.js'
import { versionDay } from './viewNotes.js'
import { ANALYSIS_MARKETS } from './reportClient.js'
import { renderTrialReport } from './trialReport.js'
import { reportText, selectGlossary } from './glossary.js'

export const TRIAL_MAX_STOCKS = 4

function fail(code) {
  throw new Error(code)
}
const isKey = (item) => item.market + ':' + item.symbol
const cut = (s, n) => Array.from(s).slice(0, n).join('')

// The report providers support Korean six-digit equities and SEC-listed US
// symbols only; the quote widget also supports symbols outside that set.
export function canTrialStock(item) {
  const market = getMarket(item?.market)
  return (
    !!market &&
    ANALYSIS_MARKETS.includes(market.id) &&
    typeof item?.symbol === 'string' &&
    market.symbolPattern.test(item.symbol) &&
    (market.id === 'KR' ? /^\d{6}$/.test(item.symbol) : /^[A-Z][A-Z0-9.-]{0,9}$/.test(item.symbol))
  )
}

function observationDay(history, key) {
  if (history?.schemaVersion !== 1 || !Array.isArray(history.events)) return null
  const events = history.events
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (!Number.isFinite(Date.parse(e?.occurredAt))) continue
    if (e.type === 'watchlist_added' && e.stock && isKey(e.stock) === key)
      return { date: e.occurredAt, before: false }
    if (
      e.type === 'baseline_imported' &&
      Array.isArray(e.after) &&
      e.after.some((item) => item && isKey(item) === key)
    )
      return { date: e.occurredAt, before: true }
  }
  return null
}

function formatDay(raw, locale) {
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    calendar: 'gregory',
    numberingSystem: 'latn'
  }).format(new Date(raw))
}

function localContext(item, versions, index, history, locale, now) {
  const context = {}
  const number = new Intl.NumberFormat(locale, {
    numberingSystem: 'latn',
    maximumFractionDigits: 6
  })
  if (Number.isFinite(item.quantity) && item.quantity > 0)
    context.quantity = number.format(item.quantity)
  if (Number.isFinite(item.avgPrice) && item.avgPrice > 0) {
    const currency = getMarket(item.market)?.currency
    if (currency)
      context.avgPrice = new Intl.NumberFormat(locale, {
        style: 'currency',
        currency,
        numberingSystem: 'latn',
        maximumFractionDigits: 2
      }).format(item.avgPrice)
  }
  const observed = observationDay(history, isKey(item))
  if (observed)
    context.observedSince = formatDay(observed.date, locale) + (observed.before ? ' ≤' : '')
  if (index >= 0) {
    context.version = 'v' + (index + 1)
    context.memoDate = versionDay(versions[index])
    if (index < versions.length - 1) context.latestVersion = 'v' + versions.length
    context.history = versions
      .slice(0, index)
      .reverse()
      .slice(0, 2)
      .map((v, i) => ({
        version: 'v' + (index - i),
        date: versionDay(v),
        text: cut(v.text, 34) + (Array.from(v.text).length > 34 ? '…' : ''),
        reason: v.reason || ''
      }))
  }
  // A report is a snapshot; date/time is fixed before asking the server.
  context.snapshotAt = now
  return context
}

/**
 * selections = [{key, versionId: string|null}]. All values are revalidated from
 * the main-process store. No renderer-supplied text/holdings/history is trusted.
 */
export function buildTrialJobs({
  items,
  notes = {},
  history = null,
  selections,
  locale,
  now = new Date().toISOString()
}) {
  if (
    !Array.isArray(items) ||
    !Array.isArray(selections) ||
    selections.length < 1 ||
    selections.length > TRIAL_MAX_STOCKS ||
    !isSupportedLanguage(locale) ||
    !Number.isFinite(Date.parse(now))
  )
    fail('ERR_TRIAL_SELECTION')
  const byKey = new Map(items.map((item) => [isKey(item), item]))
  const used = new Set()
  const numberLocale = getLanguageInfo(locale).locale
  return selections.map((selection) => {
    const key = selection?.key
    const item = byKey.get(key)
    const market = getMarket(item?.market)
    if (!item || !market || !canTrialStock(item) || used.has(key)) fail('ERR_TRIAL_SELECTION')
    used.add(key)
    const versions = Array.isArray(notes[key]) ? notes[key] : []
    const index =
      selection.versionId == null ? -1 : versions.findIndex((v) => v.id === selection.versionId)
    if ((versions.length && index < 0) || (!versions.length && selection.versionId != null))
      fail('ERR_TRIAL_VERSION')
    const memo = index < 0 ? '' : versions[index].text
    if (typeof memo !== 'string' || Array.from(memo).length > 150) fail('ERR_TRIAL_VERSION')
    return {
      stock: { market: item.market, symbol: item.symbol, key },
      memo: { text: memo },
      locale,
      localContext: localContext(item, versions, index, history, numberLocale, now)
    }
  })
}

// Levels to try, in order, until the report prints on exactly one page.
export function renderLevels(report) {
  return report.narrative?.insight
    ? [0, 1, 2, 3, 4, 5, 6]
    : report.webContext
      ? [0, 1, 2, 3, 4, 5]
      : [0, 1, 2, 3, 4]
}

export function trialReportHtml(report) {
  if (report?.schemaVersion !== 3 || report.status !== 'generated_unbilled')
    fail('ERR_TRIAL_RESPONSE')
  const level = Number.isInteger(report.renderLevel) ? report.renderLevel : 0
  const localContext = { ...report.localContext }
  const narrative = { ...report.narrative }
  // Only optional local history and the third checkpoint can be removed to
  // fit the fixed A4 page. Never remove the verdict, evidence or conclusion.
  if (level >= 1 && Array.isArray(localContext.history))
    localContext.history = localContext.history.slice(0, 1)
  if (level >= 2 && Array.isArray(localContext.history))
    localContext.history = localContext.history.map((h) => ({ ...h, reason: '' }))
  if (level >= 3) localContext.history = []
  if (level >= 4 && Array.isArray(narrative.checkpoints))
    narrative.checkpoints = narrative.checkpoints.slice(0, 2)
  if (narrative.insight && level >= 2) {
    const { drivers, wording, breakers } = narrative.insight
    narrative.insight = {
      drivers: level >= 5 ? drivers.slice(0, 2) : drivers,
      wording: wording.slice(0, level >= 4 ? 1 : 2),
      breakers: level >= 6 ? breakers.slice(0, 1) : breakers
    }
  }
  // Reference-only web items yield space before filing evidence ever would.
  let webContext = report.webContext || null
  if (webContext && level >= (narrative.insight ? 6 : 5)) webContext = null
  else if (webContext) {
    const [news, peers] = [
      [3, 3],
      [2, 3],
      [2, 2],
      [1, 2],
      [1, 1]
    ][Math.min(level, 4)]
    webContext = {
      ...webContext,
      news: webContext.news.slice(0, news),
      peers: webContext.peers.slice(0, peers)
    }
  }
  // Only listed terms that remain on the page are explained.
  const glossary = narrative.insight
    ? selectGlossary(
        reportText({ narrative, comparison: report.comparison, webContext }),
        report.locale,
        [5, 4, 3, 2, 2, 0][Math.min(level, 5)]
      )
    : []
  return renderTrialReport({
    company: report.company,
    asOf: report.asOf,
    locale: report.locale,
    memo: report.memo.text,
    facts: report.facts,
    sources: report.sources,
    financialSources: report.financialSources || [],
    coverage: report.coverage,
    narrative,
    localContext,
    webContext,
    comparison: report.comparison || null,
    glossary
  })
}
