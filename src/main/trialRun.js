// Main-process orchestration. The renderer provides a selection and an exact
// preview of the memo the user consented to send, never the report payload.
import { createHash } from 'node:crypto'
import { errorCodeOf } from '../shared/errors.js'
import { buildTrialJobs, renderLevels, trialReportHtml } from '../shared/trialLocal.js'
import { countPdfPages } from '../shared/trialPdf.js'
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
  async function onePage(report) {
    // Never shrink fonts or discard the verdict/evidence/conclusion. If even
    // optional history and the third checkpoint cannot be removed safely, fail.
    for (const level of renderLevels(report)) {
      const candidate = { ...report, renderLevel: level }
      const pdf = await printPdf(trialReportHtml(candidate))
      const count = countPdfPages(pdf)
      if (count === 1) return candidate
      if (count == null) throw new Error('ERR_TRIAL_PDF')
    }
    throw new Error('ERR_TRIAL_PAGE_LIMIT')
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
    const selectedKeys = new Set(selections.map((s) => s?.key))
    const notes = {}
    for (const item of items) {
      const key = item.market + ':' + item.symbol
      if (selectedKeys.has(key)) notes[key] = views.get(item.market, item.symbol)
    }
    const jobs = buildTrialJobs({
      items,
      notes,
      history: getHistory(),
      selections,
      locale,
      now: now()
    })
    if (jobs.some((job, i) => selections[i].expectedText !== job.memo.text))
      throw new Error('ERR_TRIAL_MEMO_CHANGED')
    // Lock the exact version that was used for this request before the first
    // await, so editing the memo while it runs cannot rewrite its history.
    jobs.forEach((job, i) =>
      views.markUsed(job.stock.market, job.stock.symbol, selections[i].versionId)
    )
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
          memo: job.memo,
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
        const report = await onePage({ ...result, requestId, localContext: job.localContext })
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
