import { useState } from 'react'
import { useI18n } from '../i18n'
import {
  VIEW_REASON_MAX,
  VIEW_TEXT_MAX,
  VIEW_VERSIONS_MAX,
  localDay,
  versionDay
} from '../../../shared/viewNotes.js'
import { getLanguageInfo } from '../../../shared/languages.js'

// Viewpoint memo with version tabs. The parent owns the draft and saves it.
export default function ViewNotes({ versions, saved, onChange }) {
  const { t, lang } = useI18n()
  const [picked, setPicked] = useState(null)
  const [editingDate, setEditingDate] = useState(false)
  const last = versions.length - 1
  const index = picked == null ? last : Math.min(picked, last)
  const version = versions[index] || { text: '', reason: '', date: null }
  const isLatest = index === last || last < 0
  const today = localDay(new Date())

  const dayOf = (item) => {
    if (!item) return null
    const before = saved.find((s) => s.id === item.id)
    const edited = !before || before.text !== item.text || before.reason !== item.reason
    // An edited draft will be dated today when it is saved.
    return item.date || (edited ? today : versionDay(before))
  }
  const update = (fields) => {
    if (last < 0) return onChange([{ text: '', reason: '', date: null, ...fields }])
    onChange(versions.map((v, i) => (i === index ? { ...v, ...fields } : v)))
  }
  const select = (i) => {
    setPicked(i)
    setEditingDate(false)
  }
  const add = () => {
    onChange([...versions, { text: versions[last].text, reason: '', date: null }])
    select(null)
  }
  const day = dayOf(version)
  const shownDay = new Date(day + 'T00:00:00').toLocaleDateString(getLanguageInfo(lang).locale, {
    dateStyle: 'medium',
    calendar: 'gregory',
    numberingSystem: 'latn'
  })

  return (
    <div className="view-notes">
      <div className="view-head">
        <label className="form-label" htmlFor="view-text">
          {t('view.label')}
        </label>
        {last >= 0 && versions[last].text.trim() && versions.length < VIEW_VERSIONS_MAX && (
          <button
            type="button"
            className="view-tab"
            onClick={add}
            title={t('view.add')}
            aria-label={t('view.add')}
          >
            +
          </button>
        )}
      </div>
      {versions.length > 1 && (
        <div className="view-tabs" role="group" aria-label={t('view.versions')}>
          {versions.map((v, i) => (
            <button
              type="button"
              key={v.id || 'draft-' + i}
              className="view-tab"
              aria-pressed={i === index}
              onClick={() => select(i)}
            >
              v{i + 1}
            </button>
          ))}
        </div>
      )}
      <textarea
        id="view-text"
        className="modal-input view-text"
        rows={3}
        dir="auto"
        maxLength={VIEW_TEXT_MAX}
        placeholder={t('view.placeholder')}
        value={version.text}
        readOnly={!isLatest}
        onChange={(event) => update({ text: event.target.value })}
      />
      {versions.length > 1 && (isLatest || version.reason) && index > 0 && (
        <input
          className="modal-input"
          dir="auto"
          maxLength={VIEW_REASON_MAX}
          placeholder={t('view.reason')}
          aria-label={t('view.reason')}
          value={version.reason}
          readOnly={!isLatest}
          onChange={(event) => update({ reason: event.target.value })}
        />
      )}
      {version.text.trim() &&
        (editingDate ? (
          <div className="view-date">
            <input
              className="modal-input"
              type="date"
              aria-label={t('view.date')}
              min={dayOf(versions[index - 1]) || undefined}
              max={(!isLatest && dayOf(versions[index + 1])) || today}
              value={day}
              autoFocus
              onChange={(event) => event.target.value && update({ date: event.target.value })}
            />
            <button
              type="button"
              className="view-link"
              onClick={() => {
                update({ date: null })
                setEditingDate(false)
              }}
            >
              {t('view.autoDate')}
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="view-link view-day"
            title={t('view.changeDate')}
            onClick={() => setEditingDate(true)}
          >
            {shownDay}
            {version.date ? ` (${t('view.manual')})` : ''}
          </button>
        ))}
      {!isLatest && <p className="form-hint">{t('view.past')}</p>}
      {isLatest && version.used && <p className="form-hint">{t('view.used')}</p>}
    </div>
  )
}
