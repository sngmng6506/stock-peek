// Standalone operator tool, never an app endpoint. See docs/p4-report-trial.md.
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { resolve, join, relative, sep } from 'node:path'
import { createOfficialFilingProvider } from '../server/p4/filings.js'
import { createOfficialContentProvider } from '../server/p4/officialSources.js'
import { createFilingTextProvider } from '../server/p4/filingText.js'
import { createTrialNarrator } from '../server/p4/trialNarrator.js'
import { runTrialReport } from '../server/p4/trialRunner.js'
import { openTrialBudget } from '../server/p4/trialBudget.js'

const fail = (code) => {
  throw new Error(code)
}
const privateRoot = resolve('.private')
function privatePath(path) {
  const dest = resolve(path),
    rel = relative(privateRoot, dest)
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || rel.startsWith(sep))
    fail('ERR_PRIVATE_PATH')
  return dest
}
async function save(path, content) {
  await writeFile(privatePath(path), content, { flag: 'wx', mode: 0o600 })
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let lastSec = 0
async function limitedFetch(input, options = {}) {
  const u = new URL(input)
  if (
    u.protocol !== 'https:' ||
    u.username ||
    u.password ||
    u.port ||
    ![
      'www.sec.gov',
      'data.sec.gov',
      'opendart.fss.or.kr',
      'dart.fss.or.kr',
      'openrouter.ai'
    ].includes(u.hostname)
  )
    fail('ERR_FETCH_HOST')
  if (u.hostname.endsWith('.sec.gov')) {
    const wait = Math.max(0, 150 - (Date.now() - lastSec))
    if (wait) await sleep(wait)
    lastSec = Date.now()
  }
  const res = await fetch(u, { ...options, redirect: 'error', signal: AbortSignal.timeout(30000) })
  const limit = 25_000_000
  if (Number(res.headers.get('content-length') || 0) > limit) fail('ERR_FETCH_SIZE')
  if (!res.body) return res
  const reader = res.body.getReader(),
    chunks = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      fail('ERR_FETCH_SIZE')
    }
    chunks.push(value)
  }
  return new Response(Buffer.concat(chunks), { status: res.status, headers: res.headers })
}
async function fetchJson(url, opts = {}) {
  const res = await limitedFetch(url, opts)
  if (!res.ok) fail('ERR_SOURCE_HTTP')
  try {
    return await res.json()
  } catch {
    fail('ERR_SOURCE_JSON')
  }
}
function fixture() {
  const sources = [
    {
      id: 'synthetic:1',
      title: 'Synthetic example, not a real filing',
      url: 'https://www.sec.gov/example',
      publishedAt: '2026-12-01',
      text: 'Revenue increased. Operating income declined. This is synthetic test data.'
    }
  ]
  const facts = ['Revenue', 'Operating income'].flatMap((label, j) =>
    Array.from({ length: 5 }, (_, i) => ({
      id: `f${j}-${i}`,
      label,
      period: `Q${i + 1}`,
      value: 100 + i * 10 + j * 15,
      unit: 'USD',
      sourceId: 'synthetic:1'
    }))
  )
  const draft = {
    title: 'Synthetic report',
    summary: 'Revenue increased, but operating income declined.',
    view: {
      verdict: 'revise',
      support: [{ sourceId: 'synthetic:1', quote: 'Revenue increased.' }],
      reconsider: [{ sourceId: 'synthetic:1', quote: 'Operating income declined.' }],
      supportNote: {
        headline: 'Revenue is growing',
        body: 'The filing reports higher revenue.',
        evidence: { sourceId: 'synthetic:1', quote: 'Revenue increased.' }
      },
      reconsiderNote: {
        headline: 'Profit moved the other way',
        body: 'The filing reports lower operating income.',
        evidence: { sourceId: 'synthetic:1', quote: 'Operating income declined.' }
      },
      comment: 'Review the profit trend alongside revenue.',
      revision: 'Track revenue and profit together.'
    },
    checkpoints: [],
    conclusion: 'Check both revenue and profit.',
    citations: Object.fromEntries(
      ['title', 'summary', 'comment', 'conclusion', 'revision'].map((k) => [
        k,
        { sourceId: 'synthetic:1', quote: 'Revenue increased.' }
      ])
    )
  }
  return {
    company: 'Synthetic example',
    locale: 'en',
    memo: 'Revenue and profit will increase.',
    asOf: '2026-12-31',
    sources,
    facts,
    narrate: async () => ({ draft, usage: { costUsd: 0 } })
  }
}
async function live(configPath) {
  if (process.env.P4_TRIAL_LIVE !== '1') fail('ERR_LIVE_OPT_IN')
  const cfg = JSON.parse(await readFile(privatePath(configPath), 'utf8'))
  if (!Array.isArray(cfg.jobs) || cfg.jobs.length < 1 || cfg.jobs.length > 10)
    fail('ERR_TRIAL_JOBS')
  const rate = Number(process.env.P4_TRIAL_KRW_PER_USD)
  const maxCallUsd = Number(process.env.P4_TRIAL_MAX_CALL_USD)
  if (
    !Number.isFinite(rate) ||
    rate <= 0 ||
    !Number.isFinite(maxCallUsd) ||
    maxCallUsd <= 0 ||
    !process.env.OPENROUTER_API_KEY ||
    !process.env.P4_MODEL
  )
    fail('ERR_LIVE_CONFIG')
  const dartCorpMap = JSON.parse(process.env.DART_CORP_MAP_JSON || '{}')
  const secCikMap = JSON.parse(process.env.SEC_CIK_MAP_JSON || '{}')
  const filings = createOfficialFilingProvider({
    fetchJson,
    secUserAgent: process.env.SEC_USER_AGENT,
    dartApiKey: process.env.DART_API_KEY,
    dartCorpMap
  })
  const content = createFilingTextProvider({
    fetchImpl: limitedFetch,
    dartApiKey: process.env.DART_API_KEY,
    secUserAgent: process.env.SEC_USER_AGENT
  })
  const financials = createOfficialContentProvider({
    fetchJson,
    dartApiKey: process.env.DART_API_KEY,
    dartCorpMap,
    secUserAgent: process.env.SEC_USER_AGENT,
    secCikMap
  })
  const narrate = createTrialNarrator({
    fetchImpl: limitedFetch,
    apiKey: process.env.OPENROUTER_API_KEY,
    model: process.env.P4_MODEL
  })
  await mkdir(privateRoot, { recursive: true, mode: 0o700 })
  const budget = await openTrialBudget(join(privateRoot, 'p4-trial-budget.jsonl'), {
    maxCallUsd,
    monthlyUsd: 10000 / rate
  })
  const asOf = new Date().toISOString(),
    results = []
  try {
    for (const [index, job] of cfg.jobs.entries()) {
      try {
        const stock = job.stock
        if (
          !stock ||
          !['KR', 'US'].includes(stock.market) ||
          typeof stock.symbol !== 'string' ||
          !/^[A-Z0-9.&-]{1,20}$/.test(stock.symbol) ||
          stock.key !== stock.market + ':' + stock.symbol ||
          typeof job.company !== 'string' ||
          job.company.length > 100 ||
          typeof (job.memo ?? '') !== 'string' ||
          (job.memo ?? '').length > 150
        )
          fail('ERR_TRIAL_INPUT')
        // First review: 90 days. Subsequent reviews must supply the last successful time.
        const since =
          job.lastSuccessfulAt || new Date(Date.parse(asOf) - 90 * 86400000).toISOString()
        if (!Number.isFinite(Date.parse(since)) || Date.parse(since) >= Date.parse(asOf))
          fail('ERR_TRIAL_WINDOW')
        const all = await filings.collect(stock, { since, asOf })
        const eligible = all
          .filter((f) => Date.parse(f.publishedAt) > Date.parse(since))
          .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
        if (!eligible.length) {
          results.push({ index, status: 'no_new_filings' })
          continue
        }
        const chosen = job.filingIds
          ? eligible.filter((f) => job.filingIds.includes(f.id))
          : eligible
        const selected = chosen.slice(0, 3)
        if (!selected.length) fail('ERR_TRIAL_SELECTION')
        const sources = []
        for (const f of selected) {
          const src = await content.collect(f)
          const u = new URL(src.url)
          if (
            !['www.sec.gov', 'dart.fss.or.kr'].includes(u.hostname) ||
            u.protocol !== 'https:' ||
            u.username ||
            u.password
          )
            fail('ERR_TRIAL_SOURCE')
          // The model and validator see the same bounded, normalized excerpt.
          sources.push({
            ...src,
            text: src.text.normalize('NFKC').replace(/\s+/gu, ' ').trim().slice(0, 30000)
          })
        }
        const facts = []
        for (const opt of (job.financialRequests || []).slice(0, 5)) {
          const rows = await financials.collectFinancials(stock, {
            ...opt,
            availableBefore: asOf.slice(0, 10)
          })
          for (const f of rows.filter((x) => ['revenue', 'operatingIncome'].includes(x.metric))) {
            const src = sources.find(
              (s) => s.id === (stock.market === 'KR' ? 'dart:' : 'sec:') + f.accession
            )
            if (!src) continue
            const reportOrder = { 11013: '1Q', 11012: 'H1', 11014: '3Q', 11011: 'FY' }
            const period = f.periodEnd || f.year + ' ' + reportOrder[f.reportCode]
            const metricLabels = {
              ko: { revenue: '매출액', operatingIncome: '영업이익' },
              en: { revenue: 'Revenue', operatingIncome: 'Operating income' },
              ja: { revenue: '売上高', operatingIncome: '営業利益' },
              ar: { revenue: 'الإيرادات', operatingIncome: 'الربح التشغيلي' }
            }
            const label = (metricLabels[job.locale || 'ko'] || metricLabels.ko)[f.metric]
            const id = f.metric + ':' + period
            if (!facts.some((x) => x.id === id))
              facts.push({
                id,
                label,
                period,
                value: f.value,
                unit: f.currency,
                sourceId: src.id,
                ...(f.periodKind === 'duration' && f.periodStart && f.periodEnd
                  ? { basis: 'quarter', start: f.periodStart, end: f.periodEnd }
                  : {})
              })
          }
        }
        const periodOrder = { '1Q': 1, H1: 2, '3Q': 3, FY: 4 }
        const order = (p) => {
          const match = /^(\d{4}) (1Q|H1|3Q|FY)$/.exec(p)
          return match ? Number(match[1]) * 10 + periodOrder[match[2]] : Date.parse(p)
        }
        facts.sort((a, b) => order(a.period) - order(b.period))
        const result = await runTrialReport({
          company: job.company,
          locale: job.locale || 'ko',
          memo: job.memo || '',
          sources,
          facts,
          asOf: asOf.slice(0, 10),
          narrate,
          beforeAttempt: () => budget.reserve(),
          afterAttempt: (_, usage) => budget.settle(usage)
        })
        const name = 'trial-' + Date.now() + '-' + index + '.html'
        await save(join(privateRoot, name), result.html)
        const usd = result.attempts.every((a) => a.usage?.costUsd != null)
          ? result.attempts.reduce((s, a) => s + a.usage.costUsd, 0)
          : null
        results.push({
          index,
          status: 'html_ready',
          file: name,
          attempts: result.attempts.length,
          costUsd: usd,
          estimatedKrw: usd === null ? null : usd * rate
        })
      } catch (e) {
        const code = /^ERR_[A-Z_]+$/.test(e.message || '') ? e.message : 'ERR_TRIAL_FAILED'
        results.push({ index, status: 'failed', code })
        // Stop when billing or budget status is uncertain.
        if (code.startsWith('ERR_BUDGET') || code.startsWith('ERR_MODEL')) break
      }
    }
  } finally {
    await budget.close()
  }
  return results
}
try {
  const [mode, config] = process.argv.slice(2)
  if (mode === '--fixture') {
    await mkdir(privateRoot, { recursive: true, mode: 0o700 })
    const r = await runTrialReport(fixture())
    const name = 'synthetic-' + Date.now() + '.html'
    await save(join(privateRoot, name), r.html)
    process.stdout.write(JSON.stringify({ status: 'synthetic_html_ready', file: name }) + '\n')
  } else if (mode === '--live' && config) {
    process.stdout.write(JSON.stringify(await live(config), null, 2) + '\n')
  } else {
    process.stderr.write('Usage: node scripts/p4-trial.mjs --fixture | --live .private/jobs.json\n')
    process.exitCode = 2
  }
} catch (e) {
  process.stderr.write(
    (/^ERR_[A-Z_]+$/.test(e.message || '') ? e.message : 'ERR_TRIAL_FAILED') + '\n'
  )
  process.exitCode = 1
}
