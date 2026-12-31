// Only per-install beta credentials are stored, protected with the OS keychain.
// Never expose either the token or ciphertext through IPC.
import { safeStorage } from 'electron'
import Store from 'electron-store'
import { randomBytes } from 'node:crypto'
import { activateTrialSession } from '../shared/trialClient.js'

const store = new Store({ name: 'trial-session' })
const TOKEN = /^[A-Za-z0-9_-]{43}$/
const INVITE = /^[A-Za-z0-9_-]{32,256}$/
let activating = false

function available() {
  try {
    return (
      safeStorage.isEncryptionAvailable() &&
      (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')
    )
  } catch {
    return false
  }
}
function read() {
  const state = store.get('data')
  if (state == null) return null
  if (
    state.schemaVersion !== 1 ||
    typeof state.encrypted !== 'string' ||
    typeof state.active !== 'boolean' ||
    !available()
  )
    throw new Error('ERR_TRIAL_STORAGE')
  try {
    const token = safeStorage.decryptString(Buffer.from(state.encrypted, 'base64'))
    if (!TOKEN.test(token)) throw new Error()
    return { token, active: state.active }
  } catch {
    throw new Error('ERR_TRIAL_STORAGE')
  }
}
function save(token, active) {
  if (!available()) throw new Error('ERR_TRIAL_STORAGE')
  try {
    const encrypted = safeStorage.encryptString(token).toString('base64')
    store.set('data', { schemaVersion: 1, encrypted, active })
  } catch {
    throw new Error('ERR_TRIAL_STORAGE')
  }
}

export function getTrialAccess(config) {
  if (config?.token) return config.token
  const session = read()
  return session?.active ? session.token : null
}
export function trialSessionStatus(config) {
  try {
    const session = config?.token ? null : read()
    return {
      active: !!config?.token || !!session?.active,
      canActivate: !!config && available(),
      canReset: !!session,
      storageError: false
    }
  } catch {
    return {
      active: !!config?.token,
      canActivate: false,
      canReset: !config?.token && store.has('data'),
      storageError: true
    }
  }
}
// Local logout only. It does not revoke the invite or server-side session.
export function resetTrialSession(config) {
  if (activating || config?.token) throw new Error('ERR_TRIAL_BUSY')
  store.delete('data')
  return trialSessionStatus(config)
}
export async function activateTrialInvite({ config, fetchImpl, invite }) {
  if (!config || !available() || typeof invite !== 'string' || !INVITE.test(invite.trim()))
    throw new Error('ERR_TRIAL_INVITE')
  if (activating) throw new Error('ERR_TRIAL_BUSY')
  const current = read()
  if (current?.active || config.token) return trialSessionStatus(config)
  // Write before redeeming. If the server redeems the invite but the network
  // fails, retrying with the same device token and invite is idempotent.
  const token = current?.token || randomBytes(32).toString('base64url')
  if (!current) save(token, false)
  activating = true
  try {
    await activateTrialSession({
      fetchImpl,
      endpoint: config.sessionEndpoint,
      invite: invite.trim(),
      deviceToken: token
    })
    save(token, true)
    return trialSessionStatus(config)
  } finally {
    activating = false
  }
}
