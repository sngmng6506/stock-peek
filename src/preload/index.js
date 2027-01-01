import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'

const api = {
  startPanelResize: (axis) => ipcRenderer.send('panel:resize-start', axis),
  endPanelResize: () => ipcRenderer.send('panel:resize-end'),
  resetPanelSize: () => ipcRenderer.invoke('panel:reset-size'),
  onPanelResizeEnded: (cb) => {
    const handler = () => cb()
    ipcRenderer.on('panel:resize-ended', handler)
    return () => ipcRenderer.off('panel:resize-ended', handler)
  },
  getAlerts: () => ipcRenderer.invoke('alerts:list'),
  createAlert: (input) => ipcRenderer.invoke('alerts:create', input),
  removeAlert: (id) => ipcRenderer.invoke('alerts:remove', id),
  getStocks: () => ipcRenderer.invoke('stocks:get-cache'),
  refreshStocks: () => ipcRenderer.invoke('stocks:refresh'),
  onStocksUpdate: (cb) => {
    const handler = (_e, data) => cb(data)
    ipcRenderer.on('stocks:update', handler)
    return () => ipcRenderer.off('stocks:update', handler)
  },
  checkWelcome: () => ipcRenderer.invoke('welcome:check'),
  dismissWelcome: () => ipcRenderer.invoke('welcome:dismiss'),
  panelLock: () => ipcRenderer.send('panel:lock'),
  panelUnlock: () => ipcRenderer.send('panel:unlock'),
  setPanelHeight: (h) => ipcRenderer.send('panel:set-height', h),
  addStock: (market, symbol, holding) =>
    ipcRenderer.invoke('watchlist:add', { market, symbol, ...(holding || {}) }),
  updateHolding: (market, symbol, holding) =>
    ipcRenderer.invoke('watchlist:update-holding', {
      market,
      symbol,
      ...(holding || {})
    }),
  getViews: (market, symbol) => ipcRenderer.invoke('views:get', { market, symbol }),
  saveViews: (market, symbol, versions) =>
    ipcRenderer.invoke('views:save', { market, symbol, versions }),
  exportBackup: () => ipcRenderer.invoke('backup:export'),
  importBackup: () => ipcRenderer.invoke('backup:import'),
  searchStocks: (market, keyword) => ipcRenderer.invoke('search:stocks', { market, keyword }),
  removeStock: (market, symbol) => ipcRenderer.invoke('watchlist:remove', { market, symbol }),
  reorderStocks: (items) => ipcRenderer.invoke('watchlist:reorder', items),
  getProStatus: () => ipcRenderer.invoke('pro:get-status'),
  requestProCode: (email) => ipcRenderer.invoke('pro:request-code', email),
  verifyProCode: (email, code) => ipcRenderer.invoke('pro:verify-code', { email, code }),
  logoutPro: () => ipcRenderer.invoke('pro:logout'),
  openProCheckout: () => ipcRenderer.invoke('pro:checkout'),
  createProDevice: () => ipcRenderer.invoke('pro:device'),
  getAiContext: () => ipcRenderer.invoke('ai:get-context'),
  getAiProgress: () => ipcRenderer.invoke('ai:get-progress'),
  activateAiReports: (invite) => ipcRenderer.invoke('ai:activate', invite),
  resetAiSession: () => ipcRenderer.invoke('ai:reset-session'),
  runAiReports: (options) => ipcRenderer.invoke('ai:run', options),
  acknowledgeAiReports: () => ipcRenderer.invoke('ai:ack-results'),
  abandonAiPending: (key) => ipcRenderer.invoke('ai:abandon-pending', key),
  resetAiCheckpoint: (key) => ipcRenderer.invoke('ai:reset-checkpoint', key),
  openAiSample: () => ipcRenderer.invoke('ai:open-sample'),
  applyAiRevision: (id) => ipcRenderer.invoke('ai:apply-revision', id),
  onAiProgress: (cb) => {
    const handler = (_e, data) => cb(data)
    ipcRenderer.on('ai:trial-progress', handler)
    return () => ipcRenderer.off('ai:trial-progress', handler)
  },
  listAiReports: () => ipcRenderer.invoke('ai:list-reports'),
  openAiReport: (id) => ipcRenderer.invoke('ai:open-report', id),
  saveAiReportPdf: (id) => ipcRenderer.invoke('ai:save-pdf', id),
  deleteAiReport: (id) => ipcRenderer.invoke('ai:delete-report', id),
  getActivitySummary: () => ipcRenderer.invoke('activity:get-summary'),
  exportActivity: () => ipcRenderer.invoke('activity:export'),
  clearActivity: () => ipcRenderer.invoke('activity:clear'),
  getUpdate: () => ipcRenderer.invoke('app:get-update'),
  checkUpdate: () => ipcRenderer.invoke('app:check-update'),
  installUpdate: () => ipcRenderer.send('app:install-update'),
  onUpdateAvailable: (cb) => {
    const handler = (_e, data) => cb(data)
    ipcRenderer.on('app:update-available', handler)
    return () => ipcRenderer.off('app:update-available', handler)
  },
  onUpdateReady: (cb) => {
    const handler = (_e, data) => cb(data)
    ipcRenderer.on('app:update-ready', handler)
    return () => ipcRenderer.off('app:update-ready', handler)
  },
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setAutoStart: (enabled) => ipcRenderer.invoke('settings:set-autostart', enabled),
  setUsageStats: (enabled) => ipcRenderer.invoke('settings:set-usage-stats', enabled),
  openExternal: (url) => ipcRenderer.send('shell:open-external', url),
  quitApp: () => ipcRenderer.send('app:quit'),
  pinPanel: () => ipcRenderer.send('panel:pin'),
  unpinPanel: () => ipcRenderer.send('panel:unpin'),
  getPanelPinned: () => ipcRenderer.invoke('panel:get-pinned'),
  onPanelPinnedChanged: (cb) => {
    const handler = (_e, pinned) => cb(pinned)
    ipcRenderer.on('panel:pinned-changed', handler)
    return () => ipcRenderer.off('panel:pinned-changed', handler)
  },
  getDockEdge: () => ipcRenderer.invoke('dock:get-edge'),
  getLanguage: () => ipcRenderer.invoke('lang:get'),
  setLanguage: (lang) => ipcRenderer.invoke('lang:set', lang),
  onDockEdgeChanged: (cb) => {
    const handler = (_e, edge) => cb(edge)
    ipcRenderer.on('dock:edge-changed', handler)
    return () => ipcRenderer.off('dock:edge-changed', handler)
  }
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  window.electron = electronAPI
  window.api = api
}
