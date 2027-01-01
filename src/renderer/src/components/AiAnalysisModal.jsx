import { useEffect, useRef, useState } from 'react'
import ProAccount from './ProAccount.jsx'
import { useI18n } from '../i18n'
import { displayName } from '../lib/format'
import { errorText } from '../lib/errors'
import { getLanguageInfo } from '../../../shared/languages.js'
import { TRIAL_MAX_STOCKS } from '../../../shared/trialLocal.js'

const keyOf = (stock) => stock.market + ':' + stock.symbol

export default function AiAnalysisModal({ quotes, onClose }) {
  const { t, lang } = useI18n()
  const closeRef = useRef(null)
  const [context, setContext] = useState(null)
  const [selected, setSelected] = useState([])
  const [versions, setVersions] = useState({})
  const [consent, setConsent] = useState(false)
  const [invite, setInvite] = useState('')
  const [reports, setReports] = useState([])
  const [progress, setProgress] = useState({ running: false, items: [] })
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')

  async function reload(initial = false) {
    const [ctx, archive] = await Promise.all([
      window.api.getAiContext(),
      window.api.listAiReports()
    ])
    setContext(ctx)
    setProgress(ctx.progress)
    setReports(archive)
    if (initial) {
      const available = ctx.stocks.filter((s) => s.supported)
      setSelected(available.slice(0, TRIAL_MAX_STOCKS).map(keyOf))
      setVersions(
        Object.fromEntries(available.map((s) => [keyOf(s), s.versions.at(-1)?.id || null]))
      )
    }
  }

  useEffect(() => {
    closeRef.current?.focus()
    let active = true
    window.api
      .getAiContext()
      .then((ctx) => {
        if (!active) return
        setContext(ctx)
        setProgress(ctx.progress)
        const available = ctx.stocks.filter((s) => s.supported)
        setSelected(available.slice(0, TRIAL_MAX_STOCKS).map(keyOf))
        setVersions(
          Object.fromEntries(available.map((s) => [keyOf(s), s.versions.at(-1)?.id || null]))
        )
        // Opening the panel acknowledges the badge, not the reports themselves.
        window.api.acknowledgeAiReports().catch(() => {})
      })
      .catch((error) => active && setNotice(errorText(error, t)))
    window.api
      .listAiReports()
      .then((list) => active && setReports(list))
      .catch((error) => active && setNotice(errorText(error, t)))
    const unsub = window.api.onAiProgress((p) => active && setProgress(p))
    return () => {
      active = false
      unsub()
    }
    // The active language is fixed for this opening of the panel.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const name = (key) => {
    const quote = quotes.find((s) => keyOf(s) === key)
    return quote ? displayName(quote, lang) : key.slice(key.indexOf(':') + 1)
  }
  const showError = (error) => setNotice(errorText(error, t))
  async function action(task) {
    if (busy) return
    setBusy(true)
    setNotice('')
    try {
      await task()
    } catch (error) {
      showError(error)
    } finally {
      setBusy(false)
    }
  }
  function choose(key) {
    setConsent(false)
    setNotice('')
    setSelected((current) =>
      current.includes(key)
        ? current.filter((k) => k !== key)
        : current.length < TRIAL_MAX_STOCKS
          ? [...current, key]
          : current
    )
  }
  function chooseVersion(key, id) {
    setVersions((current) => ({ ...current, [key]: id }))
    setConsent(false)
    setNotice('')
  }
  function activate() {
    return action(async () => {
      const code = invite.trim()
      setInvite('')
      await window.api.activateAiReports(code)
      await reload()
      setNotice(t('trial.activated'))
    })
  }
  function generate() {
    if (!context || !consent || !selected.length || progress.running) return
    const selections = selected.map((key) => {
      const stock = context.stocks.find((s) => keyOf(s) === key)
      const versionId = versions[key] || null
      const version = stock?.versions.find((v) => v.id === versionId)
      return { key, versionId, expectedText: version?.text || '' }
    })
    return action(async () => {
      setConsent(false)
      await window.api.runAiReports({
        consent: true,
        selections,
        ...(context.pro ? { creditConsent: true, accountId: context.pro.account?.id } : {})
      })
      await reload()
    })
  }
  function openReport(id) {
    return action(() => window.api.openAiReport(id))
  }
  function savePdf(id) {
    return action(async () => {
      if ((await window.api.saveAiReportPdf(id))?.status === 'saved')
        setNotice(t('ai.status.pdfSaved'))
    })
  }
  function deleteReport(id) {
    if (!window.confirm(t('trial.deleteConfirm'))) return
    return action(async () => {
      setReports(await window.api.deleteAiReport(id))
      setNotice(t('ai.status.deleted'))
    })
  }
  function applyRevision(id) {
    if (!window.confirm(t('trial.applyConfirm'))) return
    return action(async () => {
      const result = await window.api.applyAiRevision(id)
      await reload(true)
      setConsent(false)
      setNotice(
        t(result.status === 'unchanged' ? 'trial.revisionUnchanged' : 'trial.revisionSaved')
      )
    })
  }
  function abandon(key) {
    if (!window.confirm(t('trial.abandonConfirm'))) return
    return action(async () => {
      await window.api.abandonAiPending(key)
      await reload()
      setNotice(t('trial.pendingCleared'))
    })
  }
  function resetCheckpoint(key) {
    if (!window.confirm(t('trial.resetConfirm'))) return
    return action(async () => {
      await window.api.resetAiCheckpoint(key)
      await reload()
      setNotice(t('trial.checkpointReset'))
    })
  }
  function resetSession() {
    if (!window.confirm(t('trial.resetSessionConfirm'))) return
    return action(async () => {
      await window.api.resetAiSession()
      await reload()
      setNotice(t('trial.sessionReset'))
    })
  }

  const dateFormat = new Intl.DateTimeFormat(getLanguageInfo(lang).locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    calendar: 'gregory',
    numberingSystem: 'latn'
  })
  const locked = busy || progress.running
  return (
    <div
      className="modal-backdrop"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          onClose()
        }
      }}
    >
      <div
        className="modal ai-analysis-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-title"
      >
        <header className="ai-modal-header">
          <h2 id="ai-title">{t('ai.title')}</h2>
          <button ref={closeRef} type="button" onClick={onClose} aria-label={t('settings.close')}>
            ×
          </button>
        </header>
        <p className="ai-hint">{t('trial.description')}</p>
        <div className="modal-actions ai-sample-actions">
          <button
            type="button"
            className="ai-secondary"
            disabled={busy}
            onClick={() => action(() => window.api.openAiSample())}
          >
            {t('trial.sample')}
          </button>
        </div>
        {context?.pro &&
          (context.pro.offline ? (
            <p role="alert">{t('error.ERR_PRO_NETWORK')}</p>
          ) : (
            <ProAccount
              pro={context.pro}
              busy={locked}
              setBusy={setBusy}
              onChange={(pro) => {
                setConsent(false)
                if (context.pro.account?.id !== pro.account?.id) {
                  reload().catch(showError)
                  return
                }
                setContext((c) => ({
                  ...c,
                  pro,
                  analysis: { active: !!(pro.reports && pro.account?.id) }
                }))
              }}
            />
          ))}
        {context && !context.pro && !context.analysis.active && (
          <section className="ai-section">
            <strong>{t('trial.activation')}</strong>
            <p className="ai-hint">
              {t(context.analysis.storageError ? 'trial.storageError' : 'trial.activationHint')}
            </p>
            {context.analysis.canActivate && (
              <>
                <input
                  className="modal-input"
                  type="password"
                  autoComplete="off"
                  spellCheck="false"
                  value={invite}
                  onChange={(e) => setInvite(e.target.value)}
                  aria-label={t('trial.invite')}
                  placeholder={t('trial.invite')}
                  maxLength={256}
                />
                <button
                  type="button"
                  className="ai-secondary"
                  disabled={busy || !invite.trim()}
                  onClick={activate}
                >
                  {t('trial.activate')}
                </button>
              </>
            )}
          </section>
        )}
        {context?.analysis.canReset && (
          <button
            className="ai-link"
            type="button"
            disabled={busy || progress.running}
            onClick={resetSession}
          >
            {t('trial.resetSession')}
          </button>
        )}
        {context && (
          <>
            <section className="ai-section">
              <strong>{t('ai.stocks')}</strong>
              <p className="ai-hint">{t('ai.stockLimit')}</p>
              {context.stocks.map((stock) => {
                const key = keyOf(stock)
                const chosen = selected.includes(key)
                const version = stock.versions.find((v) => v.id === versions[key])
                const pending = context.pendingKeys.includes(key)
                return (
                  <div className="ai-stock-block" key={key}>
                    <label className="ai-stock-row">
                      <input
                        type="checkbox"
                        checked={chosen}
                        onChange={() => choose(key)}
                        disabled={
                          locked ||
                          !stock.supported ||
                          (!chosen && selected.length >= TRIAL_MAX_STOCKS)
                        }
                      />
                      <span>
                        <bdi>{name(key)}</bdi> <small className="ai-muted">{stock.symbol}</small>
                      </span>
                    </label>
                    {!stock.supported && (
                      <p className="ai-hint ai-indent">{t('ai.unsupportedMarket')}</p>
                    )}
                    {chosen && (
                      <div className="ai-indent">
                        {stock.versions.length > 1 && (
                          <div className="view-tabs" role="group" aria-label={t('view.versions')}>
                            {stock.versions.map((v, i) => (
                              <button
                                key={v.id}
                                type="button"
                                className="view-tab"
                                aria-pressed={versions[key] === v.id}
                                disabled={locked}
                                onClick={() => chooseVersion(key, v.id)}
                              >
                                v{i + 1}
                              </button>
                            ))}
                          </div>
                        )}
                        {version ? (
                          <p className="ai-memo">
                            <small>
                              v{stock.versions.findIndex((v) => v.id === version.id) + 1} ·{' '}
                              {version.date}
                            </small>
                            <br />
                            <bdi>{version.text}</bdi>
                          </p>
                        ) : (
                          <p className="ai-hint">{t('trial.noMemo')}</p>
                        )}
                        {pending && !locked && (
                          <button
                            className="ai-secondary"
                            type="button"
                            onClick={() => abandon(key)}
                          >
                            {t('trial.abandon')}
                          </button>
                        )}
                        {context.checkedKeys.includes(key) && !locked && (
                          <button
                            className="ai-link"
                            type="button"
                            onClick={() => resetCheckpoint(key)}
                          >
                            {t('trial.resetCheckpoint')}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
              {!context.stocks.length && <p className="ai-hint">{t('ai.noStocks')}</p>}
            </section>
            <section className="ai-section">
              <p className="ai-hint">{t('trial.privacy')}</p>
              <label className="ai-stock-row ai-consent">
                <input
                  type="checkbox"
                  checked={consent}
                  disabled={locked}
                  onChange={(e) => setConsent(e.target.checked)}
                />
                <span>
                  {t('trial.consent')} {context.pro && t('pro.charge', { n: selected.length })}
                </span>
              </label>
              <button
                className="primary"
                type="button"
                disabled={locked || !context.analysis.active || !consent || !selected.length}
                onClick={generate}
              >
                {t('trial.generate', { n: selected.length })}
              </button>
            </section>
          </>
        )}
        {!!progress.items?.length && (
          <section className="ai-section" aria-live="polite">
            <strong>{t('trial.progress')}</strong>
            <ul className="ai-progress-list">
              {progress.items.map((item) => (
                <li key={item.key}>
                  <bdi>{name(item.key)}</bdi>: {t('trial.state.' + item.status)}
                  {item.error && <p className="ai-hint">{t('error.' + item.error)}</p>}
                </li>
              ))}
            </ul>
          </section>
        )}
        {notice && (
          <p className="ai-hint" role="status">
            {notice}
          </p>
        )}
        {!!reports.length && (
          <section className="ai-section">
            <strong>{t('ai.reports')}</strong>
            <ul className="ai-report-list">
              {reports.map((item) => (
                <li key={item.id}>
                  <span className="ai-report-meta">
                    {dateFormat.format(new Date(item.createdAt))}
                  </span>
                  <span className="ai-report-stocks">{item.stocks.map(name).join(' · ')}</span>
                  {item.summary && (
                    <p className="ai-memo">
                      <bdi>{item.summary}</bdi>
                    </p>
                  )}
                  <span className="ai-report-actions">
                    <button
                      className="ai-secondary"
                      type="button"
                      disabled={busy}
                      onClick={() => openReport(item.id)}
                    >
                      {t('ai.openReport')}
                    </button>
                    <button
                      className="ai-secondary"
                      type="button"
                      disabled={busy}
                      onClick={() => savePdf(item.id)}
                    >
                      {t('ai.savePdf')}
                    </button>
                    {item.canApplyRevision && (
                      <button
                        className="ai-secondary"
                        type="button"
                        disabled={busy}
                        onClick={() => applyRevision(item.id)}
                      >
                        {t('trial.applyRevision')}
                      </button>
                    )}
                    <button
                      className="ai-secondary"
                      type="button"
                      disabled={busy}
                      onClick={() => deleteReport(item.id)}
                    >
                      {t('ai.deleteReport')}
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <button className="ai-secondary" type="button" onClick={onClose}>
          {t('settings.close')}
        </button>
      </div>
    </div>
  )
}
