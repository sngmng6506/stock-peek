import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n'
import { errorText } from '../lib/errors'
import { LANGUAGES } from '../../../shared/languages.js'

const CONTACT_EMAIL = 'sngmng6506@gmail.com'
const SUPPORT_URL = 'https://ko-fi.com/sngmng'

function SettingsModal({ onClose }) {
  const { t, lang, setLang } = useI18n()
  const closeRef = useRef(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [autoStart, setAutoStart] = useState(false)
  const [usageStats, setUsageStats] = useState(true)
  const [version, setVersion] = useState('')
  const [updateAvailable, setUpdateAvailable] = useState(null)
  const [updateReady, setUpdateReady] = useState(null)
  const [check, setCheck] = useState(null) // null | 'checking' | 'latest' | 'available' | 'ready' | 'error'
  const [activity, setActivity] = useState(null)
  const [activityBusy, setActivityBusy] = useState(false)
  const [activityNotice, setActivityNotice] = useState('')
  const [backupBusy, setBackupBusy] = useState(false)
  const [backupNotice, setBackupNotice] = useState('')

  useEffect(() => {
    window.api
      .getSettings()
      .then((s) => {
        setAutoStart(!!s.autoStart)
        setUsageStats(s.usageStats !== false)
        setVersion(s.version || '')
      })
      .catch(() => {})
    window.api
      .getUpdate()
      .then((u) => {
        if (u?.available) setUpdateAvailable(u.available)
        if (u?.ready) setUpdateReady(u.ready)
      })
      .catch(() => {})
    window.api
      .getActivitySummary()
      .then(setActivity)
      .catch(() => {
        setActivityNotice('error')
      })
    const u1 = window.api.onUpdateAvailable(setUpdateAvailable)
    const u2 = window.api.onUpdateReady(setUpdateReady)
    return () => {
      u1()
      u2()
    }
  }, [])

  useEffect(() => {
    const previous = document.activeElement
    closeRef.current?.focus()
    return () => previous?.focus()
  }, [])

  const toggleAutoStart = async () => {
    setBusy(true)
    try {
      setAutoStart(!!(await window.api.setAutoStart(!autoStart)))
      setNotice('')
    } catch {
      setNotice(t('settings.actionFailed'))
    } finally {
      setBusy(false)
    }
  }

  const toggleUsageStats = async () => {
    setBusy(true)
    try {
      setUsageStats(!!(await window.api.setUsageStats(!usageStats)))
      setNotice('')
    } catch {
      setNotice(t('settings.actionFailed'))
    } finally {
      setBusy(false)
    }
  }

  const resetSize = async () => {
    try {
      await window.api.resetPanelSize()
      setNotice(t('settings.sizeReset'))
    } catch {
      setNotice(t('settings.actionFailed'))
    }
  }

  const checkUpdate = async () => {
    setCheck('checking')
    try {
      const r = await window.api.checkUpdate()
      setCheck(r?.status || 'error')
    } catch {
      setCheck('error')
    }
  }
  const checkLabel = {
    checking: t('settings.checking'),
    latest: t('settings.upToDate'),
    error: t('settings.checkFailed')
  }[check]

  const exportHistory = async () => {
    if (activityBusy) return
    setActivityBusy(true)
    setActivityNotice('')
    try {
      const result = await window.api.exportActivity()
      if (result?.status === 'saved') setActivityNotice('exported')
    } catch {
      setActivityNotice('error')
    } finally {
      setActivityBusy(false)
    }
  }

  const clearHistory = async () => {
    if (activityBusy || !window.confirm(t('settings.activityConfirm'))) return
    setActivityBusy(true)
    setActivityNotice('')
    try {
      setActivity(await window.api.clearActivity())
      setActivityNotice('cleared')
    } catch {
      setActivityNotice('error')
    } finally {
      setActivityBusy(false)
    }
  }

  const moveData = (action, done) => async () => {
    if (backupBusy) return
    setBackupBusy(true)
    setBackupNotice('')
    try {
      const result = await action()
      if (result?.status !== 'cancelled') setBackupNotice(done(result))
    } catch (err) {
      setBackupNotice(errorText(err, t))
    } finally {
      setBackupBusy(false)
    }
  }
  const exportBackup = moveData(window.api.exportBackup, () => t('backup.exported'))
  const importBackup = moveData(window.api.importBackup, ({ count }) =>
    t('backup.imported', { v: count })
  )

  const openExternal = (url) => () => window.api.openExternal(url)

  return (
    <div
      className="modal-backdrop settings-backdrop"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          onClose()
        }
        if (event.key === 'Tab') {
          const items = [
            ...event.currentTarget.querySelectorAll('button:not(:disabled), select, input, summary')
          ].filter((el) => el.getClientRects().length)
          const first = items[0],
            last = items[items.length - 1]
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault()
            last?.focus()
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault()
            first?.focus()
          }
        }
      }}
    >
      <div
        className="modal settings-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
      >
        <header className="settings-header">
          <h2 id="settings-title">{t('settings.title')}</h2>
          <button
            ref={closeRef}
            className="settings-close"
            type="button"
            onClick={onClose}
            aria-label={t('settings.close')}
          >
            ×
          </button>
        </header>
        <div className="settings-body">
          {updateReady && (
            <button
              type="button"
              className="update-banner ready"
              onClick={() => window.api.installUpdate()}
            >
              <span>
                v{updateReady.version} {t('settings.updateReady')}
              </span>
              <span>↻</span>
            </button>
          )}
          {!updateReady && updateAvailable?.manual && (
            <button
              type="button"
              className="update-banner ready"
              onClick={() => window.api.installUpdate()}
            >
              <span>
                v{updateAvailable.version} {t('settings.updateManual')}
              </span>
              <span>↓</span>
            </button>
          )}
          {!updateReady && updateAvailable && !updateAvailable.manual && (
            <div className="update-banner downloading">
              <span>
                v{updateAvailable.version} {t('settings.updateDownloading')}
              </span>
            </div>
          )}

          <section className="settings-section" aria-labelledby="settings-general">
            <h3 id="settings-general">{t('settings.general')}</h3>
            <label className="setting-row">
              <span>{t('settings.autostart')}</span>
              <input
                className="settings-switch"
                type="checkbox"
                role="switch"
                checked={autoStart}
                disabled={busy}
                onChange={toggleAutoStart}
              />
            </label>
            <label className="setting-row">
              <span>{t('settings.language')}</span>
              <select
                className="lang-select"
                value={lang}
                onChange={(e) => setLang(e.target.value)}
              >
                {LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="setting-row setting-action reset-panel-size"
              onClick={resetSize}
            >
              <span>{t('settings.resetSize')}</span>
              <span aria-hidden="true">↺</span>
            </button>
            <label className="setting-row">
              <span>{t('settings.usageStats')}</span>
              <input
                className="settings-switch"
                type="checkbox"
                role="switch"
                aria-describedby="usage-stats-hint"
                checked={usageStats}
                disabled={busy}
                onChange={toggleUsageStats}
              />
            </label>
            <p id="usage-stats-hint" className="settings-status">
              {t('settings.usageStatsHint')}
            </p>
            {notice && (
              <p className="settings-status" role="status">
                {notice}
              </p>
            )}
          </section>
          <section className="settings-section" aria-labelledby="settings-backup">
            <h3 id="settings-backup">{t('backup.title')}</h3>
            <p className="settings-status">{t('backup.hint')}</p>
            <button
              type="button"
              className="setting-row setting-action"
              disabled={backupBusy}
              onClick={exportBackup}
            >
              <span>{t('backup.export')}</span>
              <span aria-hidden="true">↓</span>
            </button>
            <button
              type="button"
              className="setting-row setting-action"
              disabled={backupBusy}
              onClick={importBackup}
            >
              <span>{t('backup.import')}</span>
              <span aria-hidden="true">↑</span>
            </button>
            {backupNotice && (
              <p className="settings-status" role="status">
                {backupNotice}
              </p>
            )}
          </section>
          <section className="settings-section" aria-labelledby="settings-activity">
            <h3 id="settings-activity">{t('settings.activity')}</h3>
            <p className="settings-status">{t('settings.activityHint')}</p>
            <div className="setting-row">
              <span>{t('settings.activityCount')}</span>
              <span className="settings-value">{activity?.count ?? '—'}</span>
            </div>
            {activity?.recent?.map((event) => (
              <div className="setting-row" key={event.eventId}>
                <span>
                  {t('activity.' + event.type)} {event.stock?.symbol || ''}
                </span>
                <span className="settings-value">
                  {new Date(event.occurredAt).toLocaleDateString(lang)}
                </span>
              </div>
            ))}
            <button
              type="button"
              className="setting-row setting-action"
              disabled={activityBusy || !activity}
              onClick={exportHistory}
            >
              <span>{t('settings.activityExport')}</span>
              <span aria-hidden="true">↓</span>
            </button>
            <button
              type="button"
              className="setting-row setting-action"
              disabled={activityBusy || !activity?.count}
              onClick={clearHistory}
            >
              <span>{t('settings.activityClear')}</span>
              <span aria-hidden="true">×</span>
            </button>
            {activityNotice && (
              <p className="settings-status" role="status">
                {activityNotice === 'error'
                  ? t('settings.actionFailed')
                  : t(
                      'settings.activity' + (activityNotice === 'exported' ? 'Exported' : 'Cleared')
                    )}
              </p>
            )}
          </section>

          <section className="settings-section" aria-labelledby="settings-about">
            <h3 id="settings-about">{t('settings.about')}</h3>
            <div className="setting-row">
              <span>{t('settings.version')}</span>
              <span className="settings-value">{version || '—'}</span>
            </div>
            <button
              type="button"
              className="setting-row setting-action check-update"
              onClick={checkUpdate}
              disabled={check === 'checking'}
            >
              <span>{t('settings.checkUpdate')}</span>
              <span aria-hidden="true">↻</span>
            </button>
            {checkLabel && (
              <p className="settings-status" role="status">
                {checkLabel}
              </p>
            )}
            <button
              type="button"
              className="setting-row setting-action"
              onClick={openExternal(`mailto:${CONTACT_EMAIL}`)}
              title={t('settings.contactTitle')}
            >
              <span>{t('settings.contact')}</span>
              <span aria-hidden="true">↗</span>
            </button>
          </section>
          <section className="settings-section" aria-labelledby="settings-support">
            <h3 id="settings-support">{t('settings.support')}</h3>
            <button
              type="button"
              className="setting-row setting-action"
              onClick={openExternal(SUPPORT_URL)}
            >
              <span>{t('settings.supportKofi')}</span>
              <span aria-hidden="true">↗</span>
            </button>
          </section>
        </div>
      </div>
    </div>
  )
}

export default SettingsModal
