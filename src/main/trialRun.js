// Only the local report snapshot can contain the optional note.
import { versionDay } from '../shared/viewNotes.js'
import { createHash } from 'node:crypto'
import { errorCodeOf } from '../shared/errors.js'
import { buildTrialJobs } from '../shared/trialLocal.js'
import { renderTrialPdf } from '../shared/trialPdf.js'
import { requestTrial } from '../shared/trialClient.js'

export function createTrialRunner({
  getItems,
  views,
  getHistory,
  reports,
  state: defaultState,
  getState = () => defaultState,
  printPdf,
  fetchImpl,
  getConfig,
  getAccess,
  notify = () => {},
  now = () => new Date().toISOString()
}) {
  let progress = { running: false, items: [], unread: false }
  const publish = () => {
    try {
      notify(structuredClone(progress))
    } catch {
      /* a closed window is harmless */
    }
  }
  function status() {
    return structuredClone(progress)
  }
  function acknowledge() {
    progress = { ...progress, unread: false }
    publish()
    return status()
  }
  async function run(input, locale) {
    if (progress.running) throw new Error('ERR_TRIAL_BUSY')
    if (input?.consent !== true || !Array.isArray(input.selections))
      throw new Error('ERR_TRIAL_CONSENT')
    const state = getState()
    const config = getConfig()
    const token = getAccess(config)
    if (!config || !token) throw new Error('ERR_TRIAL_ACTIVATION')
    if (
      config.pro &&
      (input.creditConsent !== true || !config.accountId || input.accountId !== config.accountId)
    )
      throw new Error('ERR_TRIAL_CONSENT')
    const selections = input.selections
    const items = getItems()
    const jobs = buildTrialJobs({
      items,
      history: getHistory(),
      selections,
      locale,
      now: now()
    })
    // Snapshot before the first await, outside the wire payload and retry fingerprint.
    if (input.includeNote === true) {
      for (const { stock, localContext } of jobs) {
        const latest = views.get(stock.market, stock.symbol).at(-1)
        if (latest?.text) localContext.note = { text: latest.text, date: versionDay(latest) }
      }
    }
    progress = {
      running: true,
      unread: false,
      items: jobs.map((j) => ({ key: j.stock.key, status: 'waiting' }))
    }
    publish()
    for (let i = 0; i < jobs.length; i++) {
      const job = jobs[i],
        key = job.stock.key
      const set = (status, error) => {
        progress.items[i] = { key, status, ...(error ? { error } : {}) }
        publish()
      }
      try {
        const checked = state.get().checked[key]
        if (
          checked &&
          (!Number.isFinite(Date.parse(checked)) ||
            Date.parse(now()) - Date.parse(checked) > 2160 * 86400000 ||
            Date.parse(checked) >= Date.parse(now()))
        )
          throw new Error('ERR_TRIAL_PERIOD')
        const wire = {
          stock: job.stock,
          locale: job.locale,
          ...(checked ? { periodStart: checked } : {})
        }
        const fingerprint = createHash('sha256')
          .update(JSON.stringify(config.pro ? [config.endpoint, config.accountId, wire] : wire))
          .digest('hex')
        const requestId = state.begin(key, fingerprint)
        set('checking')
        const result = await requestTrial({
          fetchImpl,
          config: { ...config, token },
          request: { ...wire, requestId }
        })
        if (result.status === 'no_new_filings') {
          state.finish(key, requestId, result.asOf, true)
          set('no_new')
          continue
        }
        set('rendering')
        const { report } = await renderTrialPdf(
          { ...result, requestId, localContext: job.localContext },
          printPdf
        )
        reports.add(report)
        state.finish(key, requestId, result.asOf, result.coverage.status === 'ok')
        set(result.coverage.status === 'partial' ? 'partial' : 'generated')
      } catch (error) {
        // Retain the pending ID on any uncertain failure. A retry reuses it;
        // only an explicit local abandonment can allocate a new one.
        set('failed', errorCodeOf(error) || 'ERR_TRIAL_FAILED')
      }
    }
    progress = {
      ...progress,
      running: false,
      unread: progress.items.some((i) => ['generated', 'partial'].includes(i.status))
    }
    publish()
    return status()
  }
  function abandon(key) {
    if (progress.running) throw new Error('ERR_TRIAL_BUSY')
    getState().abandon(key)
    return true
  }
  function resetCheckpoint(key) {
    if (progress.running) throw new Error('ERR_TRIAL_BUSY')
    getState().resetCheckpoint(key)
    return true
  }
  return { run, status, acknowledge, abandon, resetCheckpoint }
}
