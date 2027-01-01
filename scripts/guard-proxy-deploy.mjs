// Deployment safety: a main branch without P6 must never replace a live Pro beta Worker.
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const REMOTE_CONFIG = 'https://stockpeek-proxy.sngmng.workers.dev/v1/config'

export async function assertNoProDowngrade({ hasLocalPro, fetchImpl = fetch }) {
  if (hasLocalPro) return
  let response
  try {
    response = await fetchImpl(REMOTE_CONFIG, { signal: AbortSignal.timeout(10_000) })
  } catch {
    throw new Error('Cannot verify current Worker routes; refusing deployment (fail closed)')
  }
  await response.body?.cancel()
  // Legacy Worker returns 404. Any other response means unknown or Pro API behavior.
  if (response.status !== 404) {
    throw new Error(
      `Deployment blocked: current Worker /v1/config is HTTP ${response.status}, but local source has no Pro router. Use the P6 source or explicitly plan a rollback.`
    )
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const hasLocalPro = existsSync(new URL('../stockpeek-proxy/pro/router.js', import.meta.url))
  await assertNoProDowngrade({ hasLocalPro })
  process.stdout.write('PASS: deployment will not remove the live Pro router.\n')
}
