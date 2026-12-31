// Versioned viewpoint notes per stock (v1, v2, ...). Pure logic: no Electron, no network.
// Only the latest version can be rewritten; earlier ones keep their text and accept a date change.
import { localDateKey } from './usagePing.js'

export const VIEW_SCHEMA_VERSION = 1
export const VIEW_TEXT_MAX = 150
export const VIEW_REASON_MAX = 40
export const VIEW_VERSIONS_MAX = 50

const DATE = /^\d{4}-\d{2}-\d{2}$/
const ID = /^[A-Za-z0-9-]{1,64}$/

function fail(code) {
  throw new Error(code)
}

export const localDay = (value) => localDateKey(new Date(value))

function isDay(value) {
  if (typeof value !== 'string' || !DATE.test(value)) return false
  const time = Date.parse(value + 'T00:00:00Z')
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}

// The date shown for a version: typed by the user, otherwise the day it was last edited.
export function versionDay(version) {
  return version.date || localDay(version.editedAt)
}

function cleanText(value, max) {
  if (value == null) return ''
  if (typeof value !== 'string') fail('ERR_VIEW_TEXT')
  const text = value.trim()
  if (text.length > max) fail('ERR_VIEW_TEXT')
  return text
}

function cleanDate(value) {
  if (value == null || value === '') return null
  if (!isDay(value)) fail('ERR_VIEW_DATE')
  return value
}

// Dates typed by the user may not be in the future or pass a neighbouring version.
function checkDates(versions, today) {
  versions.forEach((version, i) => {
    if (!version.date) return
    const before = versions[i - 1]
    const after = versions[i + 1]
    if (
      version.date > today ||
      (before && versionDay(before) > version.date) ||
      (after && versionDay(after) < version.date)
    )
      fail('ERR_VIEW_DATE')
  })
}

export function applyDraft(stored, draft, { now, newId }) {
  if (!Array.isArray(draft)) fail('ERR_VIEW_TEXT')
  const at = now()
  const known = new Map(draft.filter((v) => v?.id).map((v) => [v.id, v]))
  const next = []
  stored.forEach((version, i) => {
    const input = known.get(version.id)
    // A version missing from the draft was not on screen: keep it as it is.
    if (!input) return next.push(version)
    const date = cleanDate(input.date)
    if (i < stored.length - 1) return next.push({ ...version, date })
    const text = cleanText(input.text, VIEW_TEXT_MAX)
    const reason = cleanText(input.reason, VIEW_REASON_MAX)
    // A version already used for a report is an immutable snapshot. Editing
    // it creates a new version; clearing it must not erase the old report's
    // basis. The user can still adjust the displayed date.
    if (version.used) {
      next.push({ ...version, date })
      if (text && (text !== version.text || reason !== version.reason)) {
        next.push({ id: newId(), text, reason, date: null, editedAt: at })
      }
      return
    }
    if (!text) return
    const changed = text !== version.text || reason !== version.reason
    next.push({ ...version, text, reason, date, editedAt: changed ? at : version.editedAt })
  })
  for (const input of draft) {
    if (input?.id) continue
    const text = cleanText(input?.text, VIEW_TEXT_MAX)
    // Blank, or a copy that was never changed: there is nothing to record.
    if (!text || text === next.at(-1)?.text) continue
    next.push({
      id: newId(),
      text,
      reason: cleanText(input.reason, VIEW_REASON_MAX),
      date: cleanDate(input.date),
      editedAt: at
    })
  }
  if (next.length > VIEW_VERSIONS_MAX) fail('ERR_VIEW_LIMIT')
  checkDates(next, localDay(at))
  return next
}

// Strict check for versions that come from a file.
export function normalizeVersions(raw, now) {
  if (!Array.isArray(raw) || raw.length > VIEW_VERSIONS_MAX) fail('ERR_BACKUP_FILE')
  const seen = new Set()
  return raw.map((v) => {
    const time = Date.parse(v?.editedAt)
    if (
      typeof v?.id !== 'string' ||
      !ID.test(v.id) ||
      seen.has(v.id) ||
      typeof v.text !== 'string' ||
      !v.text.trim() ||
      v.text.length > VIEW_TEXT_MAX ||
      (v.reason != null && (typeof v.reason !== 'string' || v.reason.length > VIEW_REASON_MAX)) ||
      (v.date != null && !isDay(v.date)) ||
      !Number.isFinite(time)
    )
      fail('ERR_BACKUP_FILE')
    seen.add(v.id)
    const today = localDay(now)
    return {
      id: v.id,
      text: v.text.trim(),
      reason: (v.reason || '').trim(),
      date: v.date && v.date <= today ? v.date : null,
      ...(v.used === true ? { used: true } : {}),
      // A PC with a wrong clock must not put a version in the future.
      editedAt: new Date(Math.min(time, Date.parse(now))).toISOString()
    }
  })
}

// Two PCs: keep every version. The same version on both keeps the later edit.
export function mergeVersions(mine, theirs) {
  const byId = new Map(mine.map((v) => [v.id, v]))
  for (const v of theirs) {
    const own = byId.get(v.id)
    if (!own || v.editedAt > own.editedAt)
      byId.set(v.id, own?.used || v.used ? { ...v, used: true } : v)
    else if (v.used && !own.used) byId.set(v.id, { ...own, used: true })
  }
  const merged = [...byId.values()].sort(
    (a, b) => versionDay(a).localeCompare(versionDay(b)) || a.editedAt.localeCompare(b.editedAt)
  )
  if (merged.length > VIEW_VERSIONS_MAX) fail('ERR_VIEW_LIMIT')
  return merged
}

export function createViewRepository({ read, write, newId, now = () => new Date().toISOString() }) {
  const keyOf = (market, symbol) => `${market}:${symbol}`
  function all() {
    const data = read()
    if (data == null) return {}
    // Never overwrite notes this version cannot read.
    if (data.schemaVersion !== VIEW_SCHEMA_VERSION || !data.notes || typeof data.notes !== 'object')
      fail('ERR_VIEW_STORE')
    return data.notes
  }
  const save = (notes) => write({ schemaVersion: VIEW_SCHEMA_VERSION, notes })
  const get = (market, symbol) => all()[keyOf(market, symbol)] || []

  function saveDraft(market, symbol, draft) {
    const notes = all()
    const key = keyOf(market, symbol)
    const current = notes[key] || []
    const next = applyDraft(current, draft, { now, newId })
    if (JSON.stringify(current) === JSON.stringify(next)) return current
    const rest = { ...notes }
    delete rest[key]
    save(next.length ? { ...rest, [key]: next } : rest)
    return next
  }

  function remove(market, symbol) {
    const notes = { ...all() }
    const key = keyOf(market, symbol)
    if (!notes[key]) return
    delete notes[key]
    save(notes)
  }

  function markUsed(market, symbol, id) {
    if (!id) return
    const notes = all()
    const key = keyOf(market, symbol)
    const versions = notes[key] || []
    if (!versions.some((v) => v.id === id)) fail('ERR_TRIAL_VERSION')
    if (versions.find((v) => v.id === id).used) return
    save({ ...notes, [key]: versions.map((v) => (v.id === id ? { ...v, used: true } : v)) })
  }

  // Works out the merged result without writing, so a bad file changes nothing.
  function prepareMerge(incoming) {
    const notes = { ...all() }
    for (const [key, versions] of Object.entries(incoming)) {
      if (versions.length) notes[key] = mergeVersions(notes[key] || [], versions)
    }
    return () => save(notes)
  }

  return { all, get, saveDraft, remove, markUsed, prepareMerge }
}
