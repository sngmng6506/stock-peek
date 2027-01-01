import Store from 'electron-store'
import { normalizePanelSize } from '../shared/panelSize.js'
import { isSupportedLanguage } from '../shared/languages.js'

const store = new Store({
  name: 'preferences',
  defaults: {
    welcomeShown: false,
    dockPosition: { edge: 'right', y: 100, displayId: null },
    language: null, // null이면 OS 언어 자동 감지
    usageStats: true, // 익명 사용 통계 (설정에서 끌 수 있음)
    lastPingDate: null, // 하루 신호를 마지막으로 보낸 날 (현지 YYYY-MM-DD, v1.6.36까지는 UTC)
    pingPeriods: {}, // 주·월 신호를 마지막으로 보낸 기간 { week, lang, month }
    firstSeen: null // 이 PC에서 처음 쓴 날 { date, legacy } — 밖으로 보내지 않음
  }
})

export function isWelcomeShown() {
  return Boolean(store.get('welcomeShown'))
}

export function markWelcomeShown() {
  store.set('welcomeShown', true)
}

export function getDockPosition() {
  return store.get('dockPosition', { edge: 'right', y: 100, displayId: null })
}

export function setDockPosition(pos) {
  store.set('dockPosition', pos)
}

export function getLanguage() {
  const lang = store.get('language', null)
  return isSupportedLanguage(lang) ? lang : null
}

export function setLanguage(lang) {
  if (isSupportedLanguage(lang)) store.set('language', lang)
}

export function isUsageStatsEnabled() {
  return store.get('usageStats', true) !== false
}

export function setUsageStatsEnabled(enabled) {
  store.set('usageStats', Boolean(enabled))
}

export function getSentPings() {
  return { ...store.get('pingPeriods', {}), day: store.get('lastPingDate', null) }
}

export function markPingSent(slot, period) {
  if (slot === 'day') store.set('lastPingDate', period)
  else store.set('pingPeriods', { ...store.get('pingPeriods', {}), [slot]: period })
}

// 처음 불릴 때 한 번만 기록. 이미 쓰던 흔적이 있으면 실제 시작일을 모르므로 legacy로 구분
export function ensureFirstSeen(today) {
  const saved = store.get('firstSeen', null)
  if (saved?.date) return saved
  const firstSeen = {
    date: today,
    legacy: Boolean(store.get('lastPingDate', null)) || isWelcomeShown()
  }
  store.set('firstSeen', firstSeen)
  return firstSeen
}

export function getPanelSize() {
  return normalizePanelSize(store.get('panelSize', null))
}

export function setPanelSize(size) {
  store.set('panelSize', normalizePanelSize(size))
}
