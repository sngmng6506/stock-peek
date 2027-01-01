// This optional D1 layer bridges Worker locations without learning which
// stocks users request. Only a scheduled job may populate the fixed slots.
const HOUR = 3600000
export const PREPARE_CRON = '*/10 * * * *'

export function preparedStocks(env) {
  if (
    env.REPORTS_ENABLED !== '1' ||
    env.REPORT_PUBLIC_CACHE === '0' ||
    !env.REPORT_WARM_STOCKS ||
    !env.ANALYSIS_DB?.prepare
  )
    return []
  const keys = [
    ...new Set(
      String(env.REPORT_WARM_STOCKS)
        .split(',')
        .map((k) => k.trim())
    )
  ]
  if (keys.length > 5 || keys.some((k) => !/^(KR:[A-Z0-9]{6}|US:[A-Z][A-Z0-9.&-]{0,9})$/.test(k)))
    return []
  return keys
}

export function preparedReader(env, maxAge = HOUR) {
  const stocks = preparedStocks(env)
  if (!stocks.length) return null
  return {
    accepts: (key, locale) => locale === 'ko' && stocks.includes(key),
    async read(key, fingerprint, asOf) {
      if (!stocks.includes(key)) return null
      const row = await env.ANALYSIS_DB.prepare(
        'SELECT evidence FROM report_public_evidence WHERE stock_key=? AND fingerprint=? AND collected_ms>? AND collected_ms<=?'
      )
        .bind(key, fingerprint, asOf - maxAge, asOf)
        .first()
      return row ? JSON.parse(row.evidence) : null
    }
  }
}

export async function prepareScheduledEvidence(event, env, createCollector) {
  const stocks = preparedStocks(env)
  if (!stocks.length || event.cron !== PREPARE_CRON || !Number.isSafeInteger(event.scheduledTime))
    return
  const db = env.ANALYSIS_DB,
    time = event.scheduledTime
  const key = stocks[Math.floor(time / 600000) % stocks.length]
  const [market, symbol] = key.split(':')
  // Remove abandoned slots and protect against a late run replacing newer data.
  await db
    .prepare('DELETE FROM report_public_evidence WHERE collected_ms<=?')
    .bind(time - HOUR)
    .run()
  const collector = createCollector({
    // Re-check the live filing index on every visit. Reuse an unchanged
    // slot if it will still be fresh on the next rotation.
    ...preparedReader(env, HOUR - stocks.length * 600000),
    async write(ticker, fingerprint, asOf, evidence) {
      if (ticker !== key || asOf !== time || evidence.coverage.status !== 'ok')
        throw Error('ERR_REPORT_PREPARE')
      const { company, sources, financialSources, facts, comparison, coverage } = evidence
      const payload = JSON.stringify({
        company,
        sources,
        financialSources,
        facts,
        comparison,
        coverage
      })
      await db
        .prepare(
          'INSERT INTO report_public_evidence (stock_key,fingerprint,collected_ms,evidence) VALUES (?,?,?,?) ' +
            'ON CONFLICT(stock_key) DO UPDATE SET fingerprint=excluded.fingerprint,collected_ms=excluded.collected_ms,evidence=excluded.evidence ' +
            'WHERE excluded.collected_ms>report_public_evidence.collected_ms'
        )
        .bind(key, fingerprint, time, payload)
        .run()
    }
  })
  await collector.collect(
    { market, symbol, key },
    {
      asOf: new Date(time).toISOString(),
      since: new Date(time - 90 * 24 * HOUR).toISOString(),
      locale: 'ko'
    }
  )
}
