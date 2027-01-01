import { createHash } from 'node:crypto'
import { apiOriginFromEnv, DEFAULT_API_ORIGIN } from '../shared/proClient.js'
import Store from 'electron-store'
import { safeStorage } from 'electron'

// Pro session token: encrypted at rest with the OS keychain (DPAPI on Windows).
// Require OS encryption before retaining an account.
const origin = apiOriginFromEnv(process.env)
const store = new Store({
  name:
    origin === DEFAULT_API_ORIGIN
      ? 'pro-account'
      : 'pro-account-' + createHash('sha256').update(origin).digest('hex')
})
let memory = null

export function getSession() {
  if (memory) return memory
  const saved = store.get('session')
  if (!saved?.token || !safeStorage.isEncryptionAvailable()) return null
  try {
    memory = {
      email: saved.email || null,
      token: safeStorage.decryptString(Buffer.from(saved.token, 'base64'))
    }
    return memory
  } catch {
    store.delete('session')
    return null
  }
}

export function setSession({ email, token }) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('ERR_TRIAL_STORAGE')
  store.set('session', {
    email: email || null,
    token: safeStorage.encryptString(token).toString('base64')
  })
  memory = { email, token }
}

export function clearSession() {
  memory = null
  store.delete('session')
}
