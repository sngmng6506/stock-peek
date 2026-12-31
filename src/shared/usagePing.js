// 익명 사용 통계 — 최신 릴리즈의 1바이트 파일을 받아 GitHub 다운로드 수로 집계 (순수 로직).
// 식별자는 만들지도 보내지도 않음. 기기별 중복 방지 기록과 처음 쓴 날은 이 PC에만 저장.
//   매일:  ping-win | ping-mac
//   매주:  ping-week-<사용 기간>, ping-lang-<앱 언어>
//   매월:  ping-month
// 날짜는 모두 사용자 PC의 현지 날짜. UTC를 쓰면 한국은 오전 9시에 날짜가 바뀌어 월요일이 두 번 세짐.
import { LANGUAGES } from './languages.js'

export const TENURES = ['new', '1w', '4w', 'before']

export const PING_ASSETS = [
  'ping-win',
  'ping-mac',
  ...TENURES.map((tenure) => `ping-week-${tenure}`),
  ...LANGUAGES.map(({ code }) => `ping-lang-${code}`),
  'ping-month'
]

const pad = (n) => String(n).padStart(2, '0')

export function localDateKey(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

// 그 주 월요일의 날짜
export function localWeekKey(date) {
  const sinceMonday = (date.getDay() + 6) % 7
  return localDateKey(new Date(date.getFullYear(), date.getMonth(), date.getDate() - sinceMonday))
}

const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000)

// before: 이 기능이 생기기 전부터 쓰던 기기 (실제 설치일을 모름). 4주가 지나면 4w로 합침
export function tenureOf(firstSeen, today) {
  const days = daysBetween(firstSeen.date, today)
  if (days >= 28) return '4w'
  if (firstSeen.legacy) return 'before'
  return days >= 7 ? '1w' : 'new'
}

export function dueSignals({ now, sent, firstSeen, platform, lang }) {
  const day = localDateKey(now)
  const week = localWeekKey(now)
  return [
    { slot: 'day', period: day, asset: `ping-${platform}` },
    { slot: 'week', period: week, asset: `ping-week-${tenureOf(firstSeen, day)}` },
    { slot: 'lang', period: week, asset: `ping-lang-${lang}` },
    { slot: 'month', period: day.slice(0, 7), asset: 'ping-month' }
  ].filter(({ slot, period }) => sent[slot] !== period)
}

// 응답을 기다리는 동안 다시 불려도(앱 시작 직후 패널 열기 등) 한 번만 보냄. 실패하면 다음 확인 때 재시도
export function createUsagePing({ isEnabled, getState, markSent, send, now = () => new Date() }) {
  let running = false
  return async function ping() {
    if (running || !isEnabled()) return
    running = true
    try {
      for (const { slot, period, asset } of dueSignals({ now: now(), ...getState() })) {
        if (!isEnabled()) return
        if (await send(asset)) markSent(slot, period)
      }
    } catch {
      // 오프라인·사내망 차단 등은 조용히 넘어감
    } finally {
      running = false
    }
  }
}
