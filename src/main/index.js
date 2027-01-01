import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  dialog,
  screen,
  shell,
  Tray
} from 'electron'
import { join } from 'path'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { PANEL_BASE_WIDTH } from '../shared/panelSize.js'
import { panelGeometry, resizedPanelGeometry } from './panelGeometry.js'
import { electronApp, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'

function resourcePath(name) {
  if (is.dev) return join(process.cwd(), 'resources', name)
  return join(process.resourcesPath, 'app.asar.unpacked', 'resources', name)
}
import {
  startPolling,
  stopPolling,
  getCache,
  subscribe,
  refreshAll,
  reorderCache,
  setAlertPolling
} from './stockService.js'
import {
  addItem,
  removeItem,
  reorderWatchlist,
  updateHolding,
  mergeItems,
  getActivitySummary,
  exportActivity,
  clearActivity,
  getItems
} from './watchlist.js'
import { getProvider } from './markets/index.js'
import { alerts } from './alertStore.js'
import { views } from './viewStore.js'
import { BACKUP_MAX_BYTES, createBackup, parseBackup } from '../shared/backup.js'
import { renderReportHtml } from '../shared/reportHtml.js'
import { trialConfigFromEnv } from '../shared/trialClient.js'
import { trialReportHtml, canTrialStock } from '../shared/trialLocal.js'
import { countPdfPages } from '../shared/trialPdf.js'
import { versionDay } from '../shared/viewNotes.js'
import { apiOriginFromEnv, createProClient, isCheckoutUrl } from '../shared/proClient.js'
import { getSession, setSession, clearSession } from './proSession.js'
import { trialState, accountState } from './trialStateStore.js'
import {
  activateTrialInvite,
  getTrialAccess,
  resetTrialSession,
  trialSessionStatus
} from './trialSessionStore.js'
import { createTrialRunner } from './trialRun.js'
import { reports } from './reportStore.js'
import { openReportViewer, printReportPdf } from './reportWindow.js'
import { eFetch } from './markets/http.js'
import {
  isWelcomeShown,
  markWelcomeShown,
  getDockPosition,
  setDockPosition,
  getLanguage,
  setLanguage,
  isUsageStatsEnabled,
  setUsageStatsEnabled,
  getSentPings,
  markPingSent,
  ensureFirstSeen,
  getPanelSize,
  setPanelSize
} from './preferences.js'
import { createUsagePing, localDateKey } from '../shared/usagePing.js'
import electronUpdater from 'electron-updater'
import { detectLanguage, getLanguageInfo } from '../shared/languages.js'
import { translate } from '../shared/i18n/index.js'
import { codedError } from '../shared/errors.js'
const { autoUpdater } = electronUpdater

const PANEL_WIDTH = PANEL_BASE_WIDTH
const PANEL_HEIGHT_INITIAL = 180
const PANEL_HEIGHT_MIN = 120
const PANEL_HEIGHT_BOTTOM_MARGIN = 40
const TRIGGER_WIDTH = 8
const TRIGGER_HEIGHT = 500
const HOVER_DELAY = 300
const POLL_INTERVAL = 50
const ANIM_DURATION = 200
const INDICATOR_WIDTH = 6
const INDICATOR_HEIGHT = 50

let requestedPanelHeight = PANEL_HEIGHT_INITIAL // unscaled content height for automatic mode
let customPanelSize = getPanelSize()
let resizeSession = null
let resizeTimer = null
let displayChangeTimer = null
let mainWindow = null
let indicatorWindow = null
let tray = null
let pollTimer = null
let hoverEnterTime = null
let targetState = 'hidden' // 'hidden' | 'shown'
let cancelAnim = null
let panelLocked = false
let panelPinned = false
let isDragging = false
let dragDebounce = null
let updateInfo = null
let updateReady = null
let updateNotification = null
const alertNotifications = new Set()
let notifiedVersion = null

// Mac 빌드는 코드 서명이 없어 Squirrel.Mac 자동 설치가 불가 → 새 버전 알림 + 다운로드 페이지만
const IS_MAC = process.platform === 'darwin'

const UPDATE_CHECK_INTERVAL = 60 * 60 * 1000
const UPDATE_CHECK_ON_OPEN_GAP = 15 * 60 * 1000
let lastUpdateCheck = 0

// 익명 사용 통계: 최신 릴리즈의 1바이트 파일을 받음 (종류·주기는 shared/usagePing.js).
// 식별자는 보내지 않음. GitHub 다운로드 수의 증가분을 download-badge.yml이 집계
const PING_BASE_URL = 'https://github.com/sngmng6506/stock-peek/releases/latest/download/'

const usagePing = createUsagePing({
  isEnabled: () => !is.dev && isUsageStatsEnabled(),
  getState: () => ({
    sent: getSentPings(),
    firstSeen: ensureFirstSeen(localDateKey(new Date())),
    platform: IS_MAC ? 'mac' : 'win',
    lang: resolveLanguage()
  }),
  markSent: markPingSent,
  send: async (asset) => (await eFetch(PING_BASE_URL + asset, { cache: 'no-store' })).ok
})

function checkForUpdates() {
  usagePing()
  if (is.dev || updateReady) return
  lastUpdateCheck = Date.now()
  autoUpdater.checkForUpdates().catch(() => {})
}

// 패널을 열 때도 확인하되 15분에 한 번까지만
function checkForUpdatesOnOpen() {
  if (Date.now() - lastUpdateCheck >= UPDATE_CHECK_ON_OPEN_GAP) checkForUpdates()
}

// 저장된 언어 → 없으면 OS 언어 감지. renderer도 이 값을 받아 씀 (lang:get)
function resolveLanguage() {
  return getLanguage() || detectLanguage(app.getLocale())
}

const t = (key, vars) => translate(resolveLanguage(), key, vars)

// Report activation is per installation. Only main may read the OS-protected
// device token; the renderer sees a status, never a credential.

// Closed beta only. The legacy trial remains the default; never silently
// transfer a trial request to a credit-backed endpoint.
const proMode = process.platform === 'win32' && process.env.STOCKPEEK_PRO === '1'
const proOrigin = apiOriginFromEnv(process.env)
const pro = createProClient({
  fetchImpl: eFetch,
  origin: proOrigin,
  getToken: () => getSession()?.token || null
})
let proAccountId = null
const currentState = () => (proMode ? accountState(proOrigin, proAccountId) : trialState)
async function ensureSession() {
  if (!getSession()) setSession(await pro.device())
}
async function proStatus() {
  if (!proMode) return null
  const token = getSession()?.token
  const config = await pro.config()
  if (token !== getSession()?.token) throw new Error('ERR_SESSION_INVALID')
  let account = null
  if (getSession()) {
    try {
      account = await pro.me()
    } catch (error) {
      if (error.message === 'ERR_SESSION_INVALID' && token === getSession()?.token) clearSession()
      else throw error
    }
  }
  if (account && token !== getSession()?.token) throw new Error('ERR_SESSION_INVALID')
  proAccountId = account?.id || null
  return { ...config, account }
}
const trialConfig = trialConfigFromEnv(process.env)
const trialRunner = createTrialRunner({
  getItems,
  views,
  getHistory: () => exportActivity().activityHistory,
  reports,
  state: trialState,
  getState: currentState,
  printPdf: printReportPdf,
  fetchImpl: eFetch,
  getConfig: () =>
    proMode
      ? { endpoint: proOrigin + '/v1/reports/v3', pro: true, accountId: proAccountId }
      : trialConfig,
  getAccess: (config) => (config.pro ? getSession()?.token : getTrialAccess(config)),
  notify: (progress) => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed())
      mainWindow.webContents.send('ai:trial-progress', progress)
  }
})

function reportHtml(report) {
  return report.schemaVersion === 3
    ? trialReportHtml(report)
    : renderReportHtml(report, { lang: resolveLanguage() })
}

function downloadPageUrl() {
  return `https://stock-peek.com${getLanguageInfo(resolveLanguage()).sitePath}`
}

function installUpdate() {
  if (IS_MAC) {
    if (updateInfo) shell.openExternal(downloadPageUrl())
    return
  }
  // silent 설치 후 자동 재실행
  if (updateReady) autoUpdater.quitAndInstall(true, true)
}

function notifyUpdate(version) {
  if (!Notification.isSupported() || notifiedVersion === version) return
  notifiedVersion = version
  updateNotification = new Notification({
    title: t('notify.updateTitle', { v: version }),
    body: t(IS_MAC ? 'notify.updateDownload' : 'notify.updateInstall'),
    icon
  })
  updateNotification.on('click', installUpdate)
  updateNotification.show()
}

function refreshAlertMonitoring() {
  try {
    setAlertPolling(alerts.list().some((a) => a.status === 'waiting'))
  } catch (error) {
    // A corrupted or future store version must not prevent the entire app from launching.
    console.error('Price alert storage unavailable:', error)
    setAlertPolling(false)
  }
}

function notifyPriceAlert({ alert, price }) {
  if (!Notification.isSupported()) return
  const n = new Notification({
    title: t('notify.alertTitle', { v: alert.symbol }),
    body: t(alert.direction === 'above' ? 'notify.alertAbove' : 'notify.alertBelow', {
      v: String(price),
      n: String(alert.target)
    }),
    icon
  })
  alertNotifications.add(n)
  n.on('close', () => alertNotifications.delete(n))
  n.on('click', () => {
    if (mainWindow && !mainWindow.isDestroyed()) setTarget('shown')
  })
  n.show()
}

function evaluatePriceAlerts(results) {
  try {
    const triggered = alerts.process(results)
    if (triggered.length) {
      for (const result of triggered) notifyPriceAlert(result)
      refreshAlertMonitoring()
    }
  } catch (error) {
    console.error('Price alert processing failed:', error)
  }
}

function getDockedDisplay() {
  const dock = getDock()
  const displays = screen.getAllDisplays()
  // 저장된 displayId의 모니터를 찾되, 없으면(연결 해제 등) primary로 폴백
  if (dock.displayId != null) {
    const found = displays.find((d) => d.id === dock.displayId)
    if (found) return found
  }
  return screen.getPrimaryDisplay()
}

function getDisplayWorkArea() {
  return getDockedDisplay().workArea
}

function getDock() {
  return getDockPosition()
}

function currentGeometry() {
  return panelGeometry(
    getDisplayWorkArea(),
    getDock(),
    customPanelSize?.height ?? requestedPanelHeight,
    customPanelSize?.width ?? PANEL_WIDTH
  )
}

function getHiddenX() {
  return currentGeometry().hiddenX
}

function getShownX() {
  return currentGeometry().shownX
}

function getPanelY() {
  return currentGeometry().y
}

function getIndicatorX() {
  const wa = getDisplayWorkArea()
  const dock = getDock()
  if (dock.edge === 'left') return wa.x
  return wa.x + wa.width - INDICATOR_WIDTH
}

function getIndicatorY() {
  return getPanelY() + 30
}

function animate(from, to, duration, onUpdate, onDone) {
  // NaN 방지: from/to가 유효하지 않으면 즉시 완료
  if (!Number.isFinite(from) || !Number.isFinite(to)) {
    onDone && onDone()
    return () => {}
  }
  const start = Date.now()
  let canceled = false
  const tick = () => {
    if (canceled) return
    if (mainWindow && mainWindow.isDestroyed()) return
    const elapsed = Date.now() - start
    const t = Math.min(elapsed / duration, 1)
    const eased = 1 - Math.pow(1 - t, 3)
    onUpdate(Math.round(from + (to - from) * eased))
    if (t < 1) setTimeout(tick, 1000 / 60)
    else onDone && onDone()
  }
  tick()
  return () => {
    canceled = true
  }
}

function safeGetX() {
  try {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
      const x = mainWindow.getPosition()[0]
      if (Number.isFinite(x)) return x
    }
  } catch {
    // The native window may have closed between the check and the operation.
  }
  return getHiddenX()
}

function safeSetPosition(win, x, y) {
  try {
    if (win && !win.isDestroyed()) {
      win.setPosition(Math.round(x) || 0, Math.round(y) || 0)
    }
  } catch {
    // The native window may have closed between the check and the operation.
  }
}

function showIndicator() {
  if (!indicatorWindow || indicatorWindow.isDestroyed()) return
  safeSetPosition(indicatorWindow, getIndicatorX(), getIndicatorY())
  if (!indicatorWindow.isVisible()) indicatorWindow.show()
}

function hideIndicator() {
  if (!indicatorWindow || indicatorWindow.isDestroyed()) return
  if (indicatorWindow.isVisible()) indicatorWindow.hide()
}

function setTarget(state) {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (targetState === state && !cancelAnim) return
  const prev = targetState
  targetState = state
  if (state === 'shown' && prev !== 'shown') startPolling()
  if (state === 'hidden' && prev !== 'hidden') stopPolling()
  if (cancelAnim) cancelAnim()
  const y = getPanelY()

  if (state === 'shown') {
    checkForUpdatesOnOpen()
    hideIndicator()
    if (!mainWindow.isVisible()) {
      safeSetPosition(mainWindow, getHiddenX(), y)
      mainWindow.show()
    }
    const fromX = safeGetX()
    const toX = getShownX()
    if (fromX === toX) {
      cancelAnim = null
      return
    }
    cancelAnim = animate(
      fromX,
      toX,
      ANIM_DURATION,
      (x) => safeSetPosition(mainWindow, x, y),
      () => {
        cancelAnim = null
      }
    )
  } else {
    const fromX = safeGetX()
    const toX = getHiddenX()
    if (fromX === toX || !mainWindow.isVisible()) {
      mainWindow.hide()
      showIndicator()
      cancelAnim = null
      return
    }
    cancelAnim = animate(
      fromX,
      toX,
      ANIM_DURATION,
      (x) => safeSetPosition(mainWindow, x, y),
      () => {
        cancelAnim = null
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide()
        showIndicator()
      }
    )
  }
}

function getCurrentPanelHeight() {
  if (!mainWindow) return PANEL_HEIGHT_INITIAL
  return mainWindow.getSize()[1]
}

function isOnDockedDisplay(cursor) {
  const wa = getDisplayWorkArea()
  return (
    cursor.x >= wa.x &&
    cursor.x < wa.x + wa.width &&
    cursor.y >= wa.y &&
    cursor.y < wa.y + wa.height
  )
}

function isInTriggerZone(cursor) {
  if (!isOnDockedDisplay(cursor)) return false
  const wa = getDisplayWorkArea()
  const dock = getDock()
  const y = getPanelY()
  if (dock.edge === 'left') {
    return (
      cursor.x >= wa.x &&
      cursor.x < wa.x + TRIGGER_WIDTH &&
      cursor.y >= y &&
      cursor.y <= y + TRIGGER_HEIGHT
    )
  }
  return (
    cursor.x >= wa.x + wa.width - TRIGGER_WIDTH &&
    cursor.x < wa.x + wa.width &&
    cursor.y >= y &&
    cursor.y <= y + TRIGGER_HEIGHT
  )
}

function isInPanelArea(cursor) {
  if (!mainWindow) return false
  if (targetState !== 'shown') return false
  if (!isOnDockedDisplay(cursor)) return false
  const shownX = getShownX()
  return (
    cursor.x >= shownX &&
    cursor.x < shownX + mainWindow.getSize()[0] &&
    cursor.y >= getPanelY() &&
    cursor.y <= getPanelY() + getCurrentPanelHeight()
  )
}

function startHoverPolling() {
  pollTimer = setInterval(() => {
    if (!mainWindow) return
    if (isDragging || resizeSession) return

    const cursor = screen.getCursorScreenPoint()

    if (!isOnDockedDisplay(cursor)) {
      hoverEnterTime = null
      if (targetState === 'shown' && !panelPinned && !panelLocked) setTarget('hidden')
      return
    }

    const active = isInTriggerZone(cursor) || isInPanelArea(cursor) || panelLocked || panelPinned

    if (active) {
      if (targetState === 'shown') {
        hoverEnterTime = null
      } else {
        if (hoverEnterTime === null) hoverEnterTime = Date.now()
        if (Date.now() - hoverEnterTime >= HOVER_DELAY) {
          hoverEnterTime = null
          setTarget('shown')
        }
      }
    } else {
      hoverEnterTime = null
      if (targetState === 'shown') setTarget('hidden')
    }
  }, POLL_INTERVAL)
}

// 드래그 종료 시 커서가 위치한 모니터의 가장 가까운 좌/우 edge로 스냅
function snapToEdge() {
  if (!mainWindow || mainWindow.isDestroyed()) return
  const pos = mainWindow.getPosition()
  const wx = pos[0] || 0
  const wy = pos[1] || 0

  // 패널 중심점이 속한 모니터를 찾음 (멀티모니터 지원)
  const centerPoint = {
    x: wx + Math.round(mainWindow.getSize()[0] / 2),
    y: wy + 40
  }
  const display = screen.getDisplayNearestPoint(centerPoint)
  const wa = display.workArea

  const centerX = wx + mainWindow.getSize()[0] / 2
  const edge = centerX < wa.x + wa.width / 2 ? 'left' : 'right'
  const newY = Math.max(
    0,
    Math.min(wy - wa.y, wa.height - PANEL_HEIGHT_MIN - PANEL_HEIGHT_BOTTOM_MARGIN)
  )

  // displayId까지 저장 → 다음 실행 및 위치 계산에 사용
  setDockPosition({ edge, y: newY, displayId: display.id })

  // 스냅 위치로 이동
  const toX = getShownX()
  const toY = getPanelY()
  safeSetPosition(mainWindow, toX, toY)

  repositionForDisplays()

  // renderer에 edge 변경 알림
  if (mainWindow.webContents) {
    mainWindow.webContents.send('dock:edge-changed', edge)
  }
}

const INDICATOR_HTML = `<!DOCTYPE html>
<html><head><style>
  html, body { margin: 0; padding: 0; overflow: hidden; background: transparent; }
  .bar {
    width: ${INDICATOR_WIDTH}px;
    height: ${INDICATOR_HEIGHT}px;
    border-radius: 3px;
    background: rgba(120, 160, 220, 0.35);
    box-shadow: 0 0 8px rgba(120, 160, 220, 0.2);
    transition: background 150ms;
  }
  .bar:hover {
    background: rgba(120, 160, 220, 0.6);
  }
</style></head><body><div class="bar"></div></body></html>`

function createIndicatorWindow() {
  indicatorWindow = new BrowserWindow({
    width: INDICATOR_WIDTH,
    height: INDICATOR_HEIGHT,
    x: getIndicatorX(),
    y: getIndicatorY(),
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    focusable: false,
    hasShadow: false,
    show: false,
    webPreferences: { sandbox: true }
  })
  indicatorWindow.setAlwaysOnTop(true, 'screen-saver')
  indicatorWindow.setVisibleOnAllWorkspaces(true, {
    visibleOnFullScreen: false,
    // macOS: 기본값은 앱을 일반(Foreground) 앱으로 바꿔 Dock에 아이콘이 뜸 → LSUIElement 유지
    skipTransformProcessType: true
  })
  indicatorWindow.setIgnoreMouseEvents(false)
  indicatorWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(INDICATOR_HTML)}`)
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: currentGeometry().width,
    height: currentGeometry().height,
    x: getHiddenX(),
    y: getPanelY(),
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    show: false,
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  mainWindow.setAlwaysOnTop(true, 'screen-saver')
  mainWindow.setVisibleOnAllWorkspaces(true, {
    visibleOnFullScreen: false,
    // macOS: 기본값은 앱을 일반(Foreground) 앱으로 바꿔 Dock에 아이콘이 뜸 → LSUIElement 유지
    skipTransformProcessType: true
  })

  // 드래그 감지: will-move → 드래그 시작, 이동 멈추면 스냅
  mainWindow.on('will-move', () => {
    if (resizeSession) return
    if (!isDragging) {
      isDragging = true
      panelLocked = true
      hideIndicator()
    }
  })

  mainWindow.on('move', () => {
    if (!isDragging) return
    if (dragDebounce) clearTimeout(dragDebounce)
    dragDebounce = setTimeout(() => {
      isDragging = false
      panelLocked = false
      snapToEdge()
    }, 200)
  })

  mainWindow.on('blur', finishPanelResize)
  mainWindow.webContents.on('render-process-gone', finishPanelResize)

  mainWindow.on('ready-to-show', () => {
    startHoverPolling()
    if (!isWelcomeShown()) {
      panelLocked = true
      safeSetPosition(mainWindow, getHiddenX(), getPanelY())
      mainWindow.show()
      setTarget('shown')
    } else {
      // 일반 실행: show 없이 polling만 시작 → 에러 방지.
      // indicator만 표시하고 hover 시 패널 노출.
      showIndicator()
    }
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function repositionForDisplays() {
  if (!mainWindow || mainWindow.isDestroyed()) return
  finishPanelResize()
  if (cancelAnim) cancelAnim()
  cancelAnim = null
  if (dragDebounce) clearTimeout(dragDebounce)
  if (isDragging) panelLocked = false
  isDragging = false
  const display = getDockedDisplay()
  const dock = getDock()
  const geometry = currentGeometry()
  setDockPosition({ ...dock, y: geometry.offsetY, displayId: display.id })
  mainWindow.setBounds({
    x: targetState === 'shown' ? geometry.shownX : geometry.hiddenX,
    y: geometry.y,
    width: geometry.width,
    height: geometry.height
  })
  safeSetPosition(indicatorWindow, getIndicatorX(), getIndicatorY())
  hoverEnterTime = null
}

function resizePanelTick() {
  if (!resizeSession || !mainWindow || mainWindow.isDestroyed()) return
  const g = resizedPanelGeometry(
    getDisplayWorkArea(),
    getDock(),
    resizeSession,
    screen.getCursorScreenPoint(),
    resizeSession.axis
  )
  customPanelSize = { width: g.width, height: g.height }
  mainWindow.setBounds({ x: g.shownX, y: g.y, width: g.width, height: g.height })
}

function finishPanelResize() {
  if (!resizeSession) return
  clearInterval(resizeTimer)
  resizeTimer = null
  resizeSession = null
  setPanelSize(customPanelSize)
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send('panel:resize-ended')
  }
}

function beginPanelResize(axis) {
  if (!['width', 'height', 'both'].includes(axis) || !mainWindow || targetState !== 'shown') return
  finishPanelResize()
  if (cancelAnim) cancelAnim()
  cancelAnim = null
  if (dragDebounce) clearTimeout(dragDebounce)
  if (isDragging) panelLocked = false
  isDragging = false
  const g = currentGeometry()
  mainWindow.setBounds({ x: g.shownX, y: g.y, width: g.width, height: g.height })
  resizeSession = { ...mainWindow.getBounds(), cursor: screen.getCursorScreenPoint(), axis }
  customPanelSize = { width: resizeSession.width, height: resizeSession.height }
  resizeTimer = setInterval(resizePanelTick, 16)
}

function scheduleDisplayReposition() {
  clearTimeout(displayChangeTimer)
  displayChangeTimer = setTimeout(repositionForDisplays, 100)
}

function applyAutoStart(enabled) {
  app.setLoginItemSettings({
    openAtLogin: enabled,
    args: []
  })
}

function refreshTrayMenu() {
  if (!tray) return
  const isAuto = app.getLoginItemSettings().openAtLogin
  const template = []
  if (updateReady) {
    template.push({
      label: t('tray.updateApply', { v: updateReady.version }),
      click: installUpdate
    })
    template.push({ type: 'separator' })
  } else if (updateInfo && IS_MAC) {
    template.push({
      label: t('tray.updateOpenPage', { v: updateInfo.version }),
      click: installUpdate
    })
    template.push({ type: 'separator' })
  } else if (updateInfo) {
    template.push({
      label: t('tray.updateDownloading', { v: updateInfo.version }),
      enabled: false
    })
    template.push({ type: 'separator' })
  }
  template.push({
    label: t('tray.autostart'),
    type: 'checkbox',
    checked: isAuto,
    click: (item) => {
      applyAutoStart(item.checked)
      refreshTrayMenu()
    }
  })
  template.push({ type: 'separator' })
  template.push({ label: t('tray.quit'), click: () => app.quit() })
  tray.setContextMenu(Menu.buildFromTemplate(template))
}

function createTray() {
  let img
  if (IS_MAC) {
    // 메뉴 막대용 흑백 템플릿 (@2x는 같은 폴더에서 자동 로드)
    img = nativeImage.createFromPath(resourcePath('trayTemplate.png'))
    img.setTemplateImage(true)
  } else {
    img = nativeImage.createFromPath(icon).resize({ width: 16, height: 16 })
  }
  tray = new Tray(img)
  tray.setToolTip(t('app.name'))
  tray.on('click', () => {
    panelPinned = true
    setTarget('shown')
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('panel:pinned-changed', true)
    }
  })
  refreshTrayMenu()
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
}

app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    setTarget('shown')
  }
})

app.whenReady().then(() => {
  electronApp.setAppUserModelId('com.stockpeek.app')
  // 트레이 상주 앱: Mac Dock에 아이콘을 띄우지 않음
  if (IS_MAC) {
    app.dock?.hide()
    // 기본 메뉴(File·View·Window…) 대신 앱 이름·편집만: 입력칸의 복사·붙여넣기 단축키는 편집 메뉴가 있어야 동작
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }]))
  }

  subscribe(evaluatePriceAlerts)
  refreshAlertMonitoring()

  ipcMain.handle('alerts:list', () => alerts.list())
  ipcMain.handle('alerts:create', (_event, input) => {
    const created = alerts.add(input)
    refreshAlertMonitoring()
    return created
  })
  ipcMain.handle('alerts:remove', (_event, id) => {
    const next = alerts.remove(id)
    refreshAlertMonitoring()
    return next
  })

  ipcMain.handle('stocks:get-cache', () => getCache())
  ipcMain.handle('stocks:refresh', () => refreshAll({ force: true }))

  ipcMain.on('panel:lock', () => {
    panelLocked = true
  })
  ipcMain.on('panel:unlock', () => {
    panelLocked = false
  })

  ipcMain.on('panel:resize-start', (_e, axis) => beginPanelResize(axis))
  ipcMain.on('panel:resize-end', () => {
    resizePanelTick()
    finishPanelResize()
  })
  ipcMain.handle('panel:reset-size', () => {
    finishPanelResize()
    customPanelSize = null
    setPanelSize(null)
    repositionForDisplays()
  })

  ipcMain.on('panel:set-height', (_e, requested) => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    if (!Number.isFinite(requested)) return
    requestedPanelHeight = Math.max(PANEL_HEIGHT_MIN, Math.round(requested))
    if (customPanelSize || resizeSession) return
    const { height: h } = currentGeometry()
    const [w, current] = mainWindow.getSize()
    if (current === h) return
    mainWindow.setSize(w, h)
  })

  // 설정 화면의 "업데이트 확인" 버튼. 새 버전이면 평소처럼 이벤트(다운로드·알림)도 이어짐
  ipcMain.handle('app:check-update', async () => {
    if (updateReady) return { status: 'ready', version: updateReady.version }
    if (is.dev) return { status: 'latest', version: app.getVersion() }
    try {
      lastUpdateCheck = Date.now()
      const result = await autoUpdater.checkForUpdates()
      if (result?.isUpdateAvailable)
        return { status: 'available', version: result.updateInfo.version }
      return { status: 'latest', version: app.getVersion() }
    } catch {
      return { status: 'error' }
    }
  })

  ipcMain.handle('settings:get', () => ({
    autoStart: app.getLoginItemSettings().openAtLogin,
    usageStats: isUsageStatsEnabled(),
    version: app.getVersion()
  }))
  ipcMain.handle('settings:set-autostart', (_e, enabled) => {
    applyAutoStart(!!enabled)
    refreshTrayMenu()
    return app.getLoginItemSettings().openAtLogin
  })
  ipcMain.handle('settings:set-usage-stats', (_e, enabled) => {
    setUsageStatsEnabled(!!enabled)
    return isUsageStatsEnabled()
  })
  ipcMain.on('shell:open-external', (_e, url) => {
    if (typeof url === 'string' && /^(https?:\/\/|mailto:)/.test(url)) {
      shell.openExternal(url)
    }
  })

  // The renderer receives only the memo versions and stock keys needed for
  // selection. Holdings and prior notes are read and rendered only in main.

  let accountBusy = false
  function registerPro(channel, handler) {
    ipcMain.handle(channel, async (...args) => {
      if (!proMode) throw new Error('ERR_PRO_DISABLED')
      if (accountBusy || trialRunner.status().running) throw new Error('ERR_TRIAL_BUSY')
      accountBusy = true
      try {
        return await handler(...args)
      } catch (e) {
        throw codedError(e, 'ERR_PRO_FAILED')
      } finally {
        accountBusy = false
      }
    })
  }
  registerPro('pro:device', async () => {
    await ensureSession()
    return proStatus()
  })
  registerPro('pro:get-status', () => proStatus())
  registerPro('pro:request-code', async (_event, email) => {
    try {
      await pro.requestCode(String(email || ''), resolveLanguage())
    } catch (error) {
      throw codedError(error, 'ERR_PRO_FAILED')
    }
  })
  registerPro('pro:verify-code', async (_event, { email, code } = {}) => {
    try {
      proAccountId = null
      setSession(await pro.verifyCode(String(email || ''), String(code || '')))
    } catch (error) {
      throw codedError(error, 'ERR_PRO_FAILED')
    }
    return proStatus()
  })
  registerPro('pro:logout', async () => {
    try {
      await pro.logout()
    } catch {
      // The local session is dropped even when the server is unreachable.
    }
    clearSession()
    proAccountId = null
    return proStatus()
  })
  registerPro('pro:checkout', async () => {
    let url
    try {
      if (!(await proStatus()).payments) throw new Error('ERR_PAYMENTS_DISABLED')
      await ensureSession()
      ;({ url } = await pro.checkout())
    } catch (error) {
      throw codedError(error, 'ERR_PRO_FAILED')
    }
    // Only our own one-time payment page opens in the browser.
    if (!isCheckoutUrl(url, proOrigin)) throw new Error('ERR_PRO_FAILED')
    await shell.openExternal(url)
    return { status: 'opened' }
  })

  ipcMain.handle('ai:get-context', async () => {
    const status = proMode ? await proStatus().catch(() => ({ offline: true })) : null
    return {
      pro: status,
      stocks: getItems().map(({ market, symbol }) => ({
        market,
        symbol,
        supported: canTrialStock({ market, symbol }),
        versions: canTrialStock({ market, symbol })
          ? views
              .get(market, symbol)
              .map((v) => ({ id: v.id, text: v.text, date: versionDay(v), used: v.used === true }))
          : []
      })),
      analysis: status
        ? { active: !!(status.reports && status.account?.id) }
        : trialSessionStatus(trialConfig),
      progress: trialRunner.status(),
      pendingKeys: Object.keys(currentState().get().pending),
      checkedKeys: Object.keys(currentState().get().checked)
    }
  })
  ipcMain.handle('ai:activate', (_e, invite) =>
    activateTrialInvite({ config: trialConfig, fetchImpl: eFetch, invite })
  )
  ipcMain.handle('ai:get-progress', () => trialRunner.status())
  ipcMain.handle('ai:reset-session', () => {
    if (trialRunner.status().running || Object.keys(trialState.get().pending).length)
      throw new Error('ERR_TRIAL_PENDING_OTHER')
    return resetTrialSession(trialConfig)
  })
  ipcMain.handle('ai:run', (_e, input) => {
    if (accountBusy) throw new Error('ERR_TRIAL_BUSY')
    if (
      proMode &&
      (!proAccountId || proAccountId !== input?.accountId || input?.creditConsent !== true)
    )
      throw new Error('ERR_TRIAL_CONSENT')
    return trialRunner.run(input, resolveLanguage())
  })
  ipcMain.handle('ai:ack-results', () => trialRunner.acknowledge())
  ipcMain.handle('ai:abandon-pending', (_e, key) => trialRunner.abandon(key))
  ipcMain.handle('ai:reset-checkpoint', (_e, key) => trialRunner.resetCheckpoint(key))
  ipcMain.handle('ai:open-sample', async () => {
    const file = resourcePath('trial-sample-' + resolveLanguage() + '.pdf')
    try {
      await stat(file)
      const error = await shell.openPath(file)
      if (error) throw new Error()
      return true
    } catch {
      throw new Error('ERR_TRIAL_SAMPLE')
    }
  })
  ipcMain.handle('ai:list-reports', () => reports.list())
  ipcMain.handle('ai:open-report', async (_event, id) => {
    const { report } = reports.get(id)
    await openReportViewer(reportHtml(report), 'Stock Peek ' + t('report.title'))
  })
  ipcMain.handle('ai:save-pdf', async (_event, id) => {
    const entry = reports.get(id)
    let data
    try {
      data = await printReportPdf(reportHtml(entry.report))
      if (entry.report.schemaVersion === 3 && countPdfPages(data) !== 1)
        throw new Error('ERR_TRIAL_PAGE_LIMIT')
    } catch (error) {
      throw codedError(error, 'ERR_REPORT_PDF')
    }
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: 'Stock Peek ' + t('report.title'),
      defaultPath: 'stock-peek-report-' + entry.createdAt.slice(0, 10) + '.pdf',
      filters: [{ name: 'PDF', extensions: ['pdf'] }]
    })
    if (canceled || !filePath) return { status: 'cancelled' }
    try {
      await writeFile(filePath, data)
      return { status: 'saved' }
    } catch (error) {
      throw codedError(error, 'ERR_REPORT_PDF')
    }
  })
  ipcMain.handle('ai:apply-revision', (_event, id) => {
    const entry = reports.get(id)
    if (entry.report.schemaVersion !== 3) throw new Error('ERR_TRIAL_VERSION')
    // Revalidate the stored report before using its suggested text.
    reportHtml(entry.report)
    const { stock, narrative } = entry.report
    const revision = narrative?.view?.revision
    if (
      !['revise', 'reset'].includes(narrative?.view?.verdict) ||
      !revision ||
      !getItems().some((s) => s.market === stock.market && s.symbol === stock.symbol)
    )
      throw new Error('ERR_TRIAL_VERSION')
    const day = new Intl.DateTimeFormat(getLanguageInfo(resolveLanguage()).locale, {
      month: 'short',
      day: 'numeric',
      calendar: 'gregory',
      numberingSystem: 'latn'
    }).format(new Date(entry.createdAt))
    const reason = Array.from(t('view.reportReason', { v: day }))
      .slice(0, 40)
      .join('')
    if (views.get(stock.market, stock.symbol).at(-1)?.text === revision)
      return { status: 'unchanged' }
    views.saveDraft(stock.market, stock.symbol, [{ text: revision, reason }])
    return { status: 'saved' }
  })
  ipcMain.handle('ai:delete-report', (_event, id) => reports.remove(id))

  ipcMain.handle('activity:get-summary', () => getActivitySummary())
  ipcMain.handle('activity:export', async () => {
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: 'Stock Peek Activity History',
      defaultPath: 'stock-peek-activity.json',
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (canceled || !filePath) return { status: 'cancelled' }
    try {
      await writeFile(filePath, JSON.stringify(exportActivity(), null, 2) + '\n', 'utf8')
      return { status: 'saved' }
    } catch (error) {
      throw codedError(error, 'ERR_ACTIVITY_EXPORT')
    }
  })
  ipcMain.handle('activity:clear', () => clearActivity())

  ipcMain.handle('views:get', (_e, { market, symbol }) => views.get(market, symbol))
  ipcMain.handle('views:save', (_e, { market, symbol, versions }) => {
    if (!getItems().some((i) => i.market === market && i.symbol === symbol))
      throw new Error('ERR_NOT_FOUND')
    return views.saveDraft(market, symbol, versions)
  })

  ipcMain.handle('backup:export', async () => {
    const now = new Date()
    const data = createBackup({ items: getItems(), notes: views.all(), now: now.toISOString() })
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: t('backup.export'),
      defaultPath: `stock-peek-backup-${localDateKey(now)}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (canceled || !filePath) return { status: 'cancelled' }
    try {
      await writeFile(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8')
      return { status: 'saved' }
    } catch (error) {
      throw codedError(error, 'ERR_BACKUP_SAVE')
    }
  })
  ipcMain.handle('backup:import', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: t('backup.import'),
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (canceled || !filePaths?.[0]) return { status: 'cancelled' }
    let backup
    try {
      if ((await stat(filePaths[0])).size > BACKUP_MAX_BYTES) throw new Error('ERR_BACKUP_FILE')
      backup = parseBackup(await readFile(filePaths[0], 'utf8'), new Date().toISOString())
    } catch (error) {
      throw codedError(error, 'ERR_BACKUP_FILE')
    }
    // Everything is checked before the first write.
    const saveViews = views.prepareMerge(backup.notes)
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      message: t('backup.confirm', { v: backup.items.length }),
      detail: t('backup.confirmDetail'),
      buttons: [t('backup.import'), t('holding.cancel')],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    })
    if (response !== 0) return { status: 'cancelled' }
    mergeItems(backup.items)
    saveViews()
    refreshAll()
    return { status: 'imported', count: backup.items.length }
  })

  ipcMain.handle('watchlist:add', async (_e, { market, symbol, quantity, avgPrice }) => {
    const list = addItem(market, symbol, { quantity, avgPrice })
    refreshAll()
    return list
  })
  ipcMain.handle('watchlist:update-holding', async (_e, { market, symbol, quantity, avgPrice }) => {
    const list = updateHolding(market, symbol, { quantity, avgPrice })
    refreshAll()
    return list
  })
  ipcMain.handle('watchlist:remove', async (_e, { market, symbol }) => {
    const list = removeItem(market, symbol)
    views.remove(market, symbol)
    alerts.removeStock(market, symbol)
    refreshAlertMonitoring()
    refreshAll()
    return list
  })

  ipcMain.handle('watchlist:reorder', (_e, items) => {
    const next = reorderWatchlist(items)
    reorderCache(next)
    return next
  })

  ipcMain.handle('welcome:check', () => !isWelcomeShown())
  ipcMain.handle('welcome:dismiss', () => {
    markWelcomeShown()
    panelLocked = false
    return true
  })
  ipcMain.handle('search:stocks', async (_e, { market, keyword }) => {
    const kw = String(keyword || '').trim()
    if (!kw) return []
    const provider = getProvider(market)
    if (!provider) throw new Error('ERR_UNKNOWN_MARKET')
    try {
      return await provider.search(kw)
    } catch (e) {
      throw codedError(e, 'ERR_SEARCH_FAILED')
    }
  })

  ipcMain.handle('dock:get-edge', () => getDock().edge)

  ipcMain.handle('lang:get', () => resolveLanguage())
  ipcMain.handle('lang:set', (_e, lang) => {
    setLanguage(lang)
    refreshTrayMenu()
    if (tray) tray.setToolTip(t('app.name'))
    return resolveLanguage()
  })

  ipcMain.on('app:quit', () => {
    app.quit()
  })

  ipcMain.on('panel:pin', () => {
    panelPinned = true
    setTarget('shown')
  })
  ipcMain.on('panel:unpin', () => {
    panelPinned = false
  })
  ipcMain.handle('panel:get-pinned', () => panelPinned)

  ipcMain.handle('app:get-update', () => ({
    available: updateInfo,
    ready: updateReady
  }))
  ipcMain.on('app:install-update', installUpdate)

  createWindow()
  createIndicatorWindow()
  createTray()
  for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) {
    screen.on(event, scheduleDisplayReposition)
  }

  autoUpdater.autoDownload = !IS_MAC
  autoUpdater.autoInstallOnAppQuit = !IS_MAC
  autoUpdater.on('update-available', (info) => {
    updateInfo = { version: info.version, releaseDate: info.releaseDate, manual: IS_MAC }
    refreshTrayMenu()
    if (IS_MAC) notifyUpdate(info.version)
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('app:update-available', updateInfo)
    }
  })
  autoUpdater.on('update-downloaded', (info) => {
    updateReady = { version: info.version }
    refreshTrayMenu()
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('app:update-ready', updateReady)
    }
    notifyUpdate(info.version)
  })
  autoUpdater.on('error', (err) => {
    console.error('autoUpdater error:', err?.message || err)
  })
  if (!is.dev) {
    ensureFirstSeen(localDateKey(new Date()))
    checkForUpdates()
    setInterval(checkForUpdates, UPDATE_CHECK_INTERVAL)
  }

  subscribe((data) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('stocks:update', data)
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('will-quit', () => {
  finishPanelResize()
  clearTimeout(displayChangeTimer)
  if (pollTimer) clearInterval(pollTimer)
  if (cancelAnim) cancelAnim()
  if (dragDebounce) clearTimeout(dragDebounce)
  stopPolling()
})
