import { useEffect, useState } from 'react'
import { useI18n } from '../i18n'

// Shown at the top of the panel once the user can act: installer downloaded (Windows)
// or a new version to download by hand (Mac). Closing hides it for that version until restart.
export default function UpdateNotice() {
  const { t } = useI18n()
  const [available, setAvailable] = useState(null)
  const [ready, setReady] = useState(null)
  const [closedVersion, setClosedVersion] = useState(null)

  useEffect(() => {
    const offAvailable = window.api.onUpdateAvailable(setAvailable)
    const offReady = window.api.onUpdateReady(setReady)
    window.api
      .getUpdate()
      .then((update) => {
        if (update?.available) setAvailable(update.available)
        if (update?.ready) setReady(update.ready)
      })
      .catch(() => {})
    return () => {
      offAvailable()
      offReady()
    }
  }, [])

  const update = ready || (available?.manual ? available : null)
  if (!update || update.version === closedVersion) return null

  return (
    <div className="update-notice">
      <button
        type="button"
        className="update-banner ready"
        onClick={() => window.api.installUpdate()}
      >
        <span>{t(ready ? 'app.updateReady' : 'app.updateDownload', { v: update.version })}</span>
        <span aria-hidden="true">{ready ? '↻' : '↓'}</span>
      </button>
      <button
        type="button"
        className="update-notice-close"
        onClick={() => setClosedVersion(update.version)}
        title={t('settings.close')}
        aria-label={t('settings.close')}
      >
        ×
      </button>
    </div>
  )
}
