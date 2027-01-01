// File used to move the watchlist, holdings and viewpoint notes to another PC. Pure logic.
import { getMarket } from './markets.js'
import { normalizeVersions } from './viewNotes.js'

export const BACKUP_KIND = 'stock-peek-backup'
export const BACKUP_VERSION = 1
export const BACKUP_MAX_BYTES = 5 * 1024 * 1024
const MAX_STOCKS = 1000

export function createBackup({ items, notes, now }) {
  return {
    kind: BACKUP_KIND,
    schemaVersion: BACKUP_VERSION,
    exportedAt: now,
    stocks: items.map(({ market, symbol, quantity, avgPrice }) => ({
      market,
      symbol,
      ...(quantity != null ? { quantity } : {}),
      ...(avgPrice != null ? { avgPrice } : {}),
      views: notes[`${market}:${symbol}`] || []
    }))
  }
}

export function parseBackup(text, now) {
  const fail = () => {
    throw new Error('ERR_BACKUP_FILE')
  }
  let data
  try {
    data = JSON.parse(String(text).replace(/^\uFEFF/, ''))
  } catch {
    fail()
  }
  if (
    data?.kind !== BACKUP_KIND ||
    data.schemaVersion !== BACKUP_VERSION ||
    !Array.isArray(data.stocks) ||
    data.stocks.length > MAX_STOCKS
  )
    fail()
  const seen = new Set()
  const items = []
  const notes = {}
  for (const raw of data.stocks) {
    const market = getMarket(raw?.market)
    if (!market || typeof raw.symbol !== 'string') fail()
    const symbol = market.normalizeSymbol(raw.symbol.trim())
    const key = `${market.id}:${symbol}`
    if (!market.symbolPattern.test(symbol) || seen.has(key)) fail()
    seen.add(key)
    const item = { market: market.id, symbol }
    for (const field of ['quantity', 'avgPrice']) {
      if (raw[field] == null) continue
      if (typeof raw[field] !== 'number' || !Number.isFinite(raw[field]) || raw[field] <= 0) fail()
      item[field] = raw[field]
    }
    items.push(item)
    notes[key] = normalizeVersions(raw.views ?? [], now)
  }
  return { items, notes }
}
