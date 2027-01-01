// Restricted Cloudflare D1 beta ledger. D1's single-statement INSERT ... SELECT
// serializes budget/quota reservation across Worker instances. Raw credentials,
// memo and report text never appear in the ledger: replay responses are AES-GCM
// encrypted with a server secret and expire after 24 hours.
const enc = new TextEncoder()
const dec = new TextDecoder()
const hex = (bytes) =>
  Array.from(new Uint8Array(bytes), (x) => x.toString(16).padStart(2, '0')).join('')
export async function sha256(value) {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(value)))
}
function keyBytes(hexKey) {
  if (typeof hexKey !== 'string' || !/^[a-fA-F0-9]{64}$/.test(hexKey))
    throw new Error('ERR_REPORT_CONFIG')
  return Uint8Array.from(hexKey.match(/../g), (s) => parseInt(s, 16))
}
function b64(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 8192)
    s += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(s)
}
function unb64(s) {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
}
function boundedInt(n, min, max) {
  const value = Number(n)
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw new Error('ERR_REPORT_CONFIG')
  return value
}
export function createD1ReportLedger({
  db,
  cacheKey,
  maxCallMicroUsd,
  monthlyMicroUsd,
  monthlyReports = 3,
  dailyRequests = 20,
  globalRequests = null,
  reservedCalls = 2,
  now = () => new Date()
}) {
  if (!db?.prepare) throw new Error('ERR_REPORT_CONFIG')
  const rawKey = keyBytes(cacheKey)
  const maxCall = boundedInt(maxCallMicroUsd, 1, 10_000_000)
  const calls = boundedInt(reservedCalls, 2, 6)
  const monthly = boundedInt(monthlyMicroUsd, maxCall * calls, 1_000_000_000)
  const quota = boundedInt(monthlyReports, 1, 100)
  const globalRate = globalRequests === null ? null : boundedInt(globalRequests, 1, 100000)
  const rate = boundedInt(dailyRequests, 1, 1000)
  // One draft, at most one validation retry, plus optional web-search calls.
  const reserve = maxCall * calls
  // Domain-separated keys: an HMAC fingerprint cannot be reused as an
  // encryption key (or vice versa) if this protocol is extended later.
  const cryptoKeys = (async () => {
    const material = await crypto.subtle.importKey('raw', rawKey, 'HKDF', false, ['deriveKey'])
    const derive = (label, algorithm, usages) =>
      crypto.subtle.deriveKey(
        { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode(label) },
        material,
        algorithm,
        false,
        usages
      )
    return Promise.all([
      derive('stockpeek-report-cache-v1', { name: 'AES-GCM', length: 256 }, ['encrypt', 'decrypt']),
      derive('stockpeek-report-fingerprint-v1', { name: 'HMAC', hash: 'SHA-256', length: 256 }, [
        'sign'
      ])
    ])
  })()
  const stamp = () => now().toISOString()
  async function keyed(value) {
    const [, hmac] = await cryptoKeys
    return hex(await crypto.subtle.sign('HMAC', hmac, enc.encode(value)))
  }
  async function encrypt(value, aad) {
    const [key] = await cryptoKeys
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const ct = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: enc.encode(aad) },
      key,
      enc.encode(JSON.stringify(value))
    )
    return b64(iv) + '.' + b64(new Uint8Array(ct))
  }
  async function decrypt(value, aad) {
    const [key] = await cryptoKeys
    const [iv, ct] = value.split('.')
    const clear = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: unb64(iv), additionalData: enc.encode(aad) },
      key,
      unb64(ct)
    )
    return JSON.parse(dec.decode(clear))
  }
  const aad = (subject, id, hash) => [subject, id, hash].join(':')
  async function existing(subject, id, hash, time) {
    const row = await db
      .prepare(
        'SELECT payload_hash, state, response_cipher, cache_expires_at FROM report_requests WHERE subject_hash = ? AND request_id = ?'
      )
      .bind(subject, id)
      .first()
    if (!row) return null
    if (row.payload_hash !== hash) throw new Error('ERR_REPORT_CONFLICT')
    if (row.state === 'running') throw new Error('ERR_REPORT_RUNNING')
    if (row.state !== 'done' || !row.response_cipher || row.cache_expires_at <= time)
      throw new Error('ERR_REPORT_ALREADY_PROCESSED')
    try {
      return { kind: 'replay', result: await decrypt(row.response_cipher, aad(subject, id, hash)) }
    } catch {
      throw new Error('ERR_REPORT_ALREADY_PROCESSED')
    }
  }
  async function incrementAttempt(day, identity, limit) {
    const row = await db
      .prepare(
        `INSERT INTO report_auth_attempts(day, identity, attempts) VALUES (?, ?, 1)
        ON CONFLICT(day, identity) DO UPDATE SET attempts = attempts + 1
        WHERE attempts < ? RETURNING attempts`
      )
      .bind(day, identity, limit)
      .first()
    if (!row) throw new Error('ERR_REPORT_RATE')
  }
  return {
    maxCallMicroUsd: maxCall,
    reservedCalls: calls,
    async betaSubject(token) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(token || '')) return null
      const hash = await sha256(token)
      const row = await db
        .prepare(
          'SELECT token_hash FROM report_beta_invites WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?'
        )
        .bind(hash, stamp())
        .first()
      return row ? 'beta:' + hash : null
    },
    async redeem(invite, token, ip) {
      if (
        !/^[A-Za-z0-9_-]{43}$/.test(invite || '') ||
        !/^[A-Za-z0-9_-]{43}$/.test(token || '') ||
        invite === token
      )
        throw new Error('ERR_REPORT_INVITE')
      if (typeof ip !== 'string' || !ip || ip.length > 80) throw new Error('ERR_REPORT_INVITE')
      const time = stamp()
      const day = time.slice(0, 10)
      // The global counter prevents unbounded database growth even when an
      // attacker rotates addresses. Only a keyed daily IP digest is stored.
      await incrementAttempt(day, 'global', 100)
      await incrementAttempt(day, 'ip:' + (await keyed(day + ':' + ip)), 10)
      const [inviteHash, tokenHash] = await Promise.all([sha256(invite), sha256(token)])
      let row
      try {
        row = await db
          .prepare(
            `UPDATE report_beta_invites SET token_hash = ?, redeemed_at = COALESCE(redeemed_at, ?)
            WHERE invite_hash = ? AND revoked_at IS NULL AND expires_at > ?
              AND (token_hash IS NULL OR token_hash = ?) RETURNING expires_at`
          )
          .bind(tokenHash, time, inviteHash, time, tokenHash)
          .first()
      } catch {
        throw new Error('ERR_REPORT_INVITE')
      }
      if (!row) throw new Error('ERR_REPORT_INVITE')
      return { expiresAt: row.expires_at }
    },
    async claim(subject, requestId, payload) {
      const time = stamp(),
        month = time.slice(0, 7),
        day = time.slice(0, 10)
      const hash = await keyed(JSON.stringify(payload))
      // Expired ciphertext is removed opportunistically. Run the documented
      // maintenance query on a schedule for installations with no traffic.
      await db
        .prepare(
          'UPDATE report_requests SET response_cipher = NULL WHERE cache_expires_at <= ? AND response_cipher IS NOT NULL'
        )
        .bind(time)
        .run()
      await db
        .prepare(
          "UPDATE report_requests SET state = 'unknown', updated_at = ? WHERE state = 'running' AND updated_at < ?"
        )
        .bind(time, new Date(Date.parse(time) - 15 * 60_000).toISOString())
        .run()
      const prior = await existing(subject, requestId, hash, time)
      if (prior) return prior
      // Atomic reservation covers running requests and only successful reports
      // consume the monthly free quota. No-new and failed requests are refunded.
      const row = await db
        .prepare(
          `
        INSERT INTO report_requests
          (subject_hash, request_id, payload_hash, month, day, state, generated, cost_microusd, created_at, updated_at)
        SELECT ?, ?, ?, ?, ?, 'running', 0, ?, ?, ?
        WHERE (SELECT COALESCE(SUM(cost_microusd), 0) FROM report_requests WHERE month = ?) + ? <= ?
          AND NOT EXISTS (SELECT 1 FROM report_requests WHERE month = ? AND cost_microusd > ?)
          AND (SELECT COUNT(*) FROM report_requests WHERE subject_hash = ? AND month = ?
            AND (state = 'running' OR (state = 'done' AND generated = 1))) < ?
          AND (SELECT COUNT(*) FROM report_requests WHERE subject_hash = ? AND day = ?) < ?
        ${globalRate ? "AND (SELECT COUNT(*) FROM report_requests WHERE day = ? AND subject_hash LIKE 'pro:%') < ?" : ''}
        ON CONFLICT(subject_hash, request_id) DO NOTHING RETURNING request_id
      `
        )
        .bind(
          subject,
          requestId,
          hash,
          month,
          day,
          reserve,
          time,
          time,
          month,
          reserve,
          monthly,
          month,
          reserve,
          subject,
          month,
          quota,
          subject,
          day,
          rate,
          ...(globalRate ? [day, globalRate] : [])
        )
        .first()
      if (row) return { kind: 'new', payloadHash: hash }
      // A concurrent request may have won the INSERT.
      const raced = await existing(subject, requestId, hash, time)
      if (raced) return raced
      throw new Error('ERR_REPORT_LIMIT')
    },
    async finish(
      subject,
      requestId,
      payloadHash,
      { state, generated = false, costMicroUsd, result = null }
    ) {
      if (
        !['done', 'failed', 'unknown'].includes(state) ||
        !Number.isSafeInteger(costMicroUsd) ||
        costMicroUsd < 0
      )
        throw new Error('ERR_REPORT_LEDGER')
      const time = stamp()
      const expires = new Date(Date.parse(time) + 24 * 60 * 60_000).toISOString()
      const cipher =
        state === 'done' && result
          ? await encrypt(result, aad(subject, requestId, payloadHash))
          : null
      const row = await db
        .prepare(
          `UPDATE report_requests
        SET state = ?, generated = ?, cost_microusd = ?, response_cipher = ?, cache_expires_at = ?, updated_at = ?
        WHERE subject_hash = ? AND request_id = ? AND payload_hash = ? AND state = 'running'
        RETURNING request_id`
        )
        .bind(
          state,
          generated ? 1 : 0,
          costMicroUsd,
          cipher,
          cipher ? expires : null,
          time,
          subject,
          requestId,
          payloadHash
        )
        .first()
      if (!row) throw new Error('ERR_REPORT_LEDGER')
    }
  }
}
