// Small durable local journal. An uncertain request must reuse its original ID;
// never silently allocate a new billable request after a timeout or restart.
const VERSION = 1
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const KEY = /^(KR:[0-9A-Z]{6}|US:[A-Z][A-Z0-9.-]{0,9})$/
const validDate = (s) => typeof s === 'string' && Number.isFinite(Date.parse(s))
const fail = (code) => {
  throw new Error(code)
}

export function createTrialState({ read, write, makeId, now = () => new Date().toISOString() }) {
  function load() {
    const state = read()
    if (state == null) return { schemaVersion: VERSION, checked: {}, pending: {} }
    if (
      state.schemaVersion !== VERSION ||
      !state.checked ||
      !state.pending ||
      typeof state.checked !== 'object' ||
      typeof state.pending !== 'object'
    )
      fail('ERR_TRIAL_STATE')
    return state
  }
  const save = (state) => write(state)
  function get() {
    return load()
  }
  function begin(key, fingerprint) {
    if (!KEY.test(key) || typeof fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(fingerprint))
      fail('ERR_TRIAL_STATE')
    const s = load()
    const prior = s.pending[key]
    if (prior) {
      if (!UUID.test(prior.id) || !validDate(prior.createdAt)) fail('ERR_TRIAL_STATE')
      if (prior.fingerprint !== fingerprint) fail('ERR_TRIAL_PENDING_OTHER')
      // Server retains idempotent responses for 24 h; after that a repeat is unsafe.
      if (Date.parse(now()) - Date.parse(prior.createdAt) >= 23 * 3600000)
        fail('ERR_TRIAL_PENDING_EXPIRED')
      return prior.id
    }
    const id = makeId()
    if (!UUID.test(id)) fail('ERR_TRIAL_STATE')
    save({ ...s, pending: { ...s.pending, [key]: { id, fingerprint, createdAt: now() } } })
    return id
  }
  function finish(key, id, asOf, complete) {
    if (!KEY.test(key) || !validDate(asOf) || typeof complete !== 'boolean') fail('ERR_TRIAL_STATE')
    const s = load()
    if (s.pending[key]?.id !== id) fail('ERR_TRIAL_STATE')
    const pending = { ...s.pending }
    delete pending[key]
    // A partial collection must not move the checkpoint past missing filings.
    const checked = { ...s.checked }
    if (complete && (!checked[key] || Date.parse(asOf) > Date.parse(checked[key])))
      checked[key] = asOf
    save({ ...s, pending, checked })
  }
  function abandon(key) {
    if (!KEY.test(key)) fail('ERR_TRIAL_STATE')
    const s = load()
    const pending = { ...s.pending }
    delete pending[key]
    save({ ...s, pending })
  }
  function resetCheckpoint(key) {
    if (!KEY.test(key)) fail('ERR_TRIAL_STATE')
    const s = load()
    if (s.pending[key]) fail('ERR_TRIAL_PENDING_OTHER')
    const checked = { ...s.checked }
    delete checked[key]
    save({ ...s, checked })
  }
  return { get, begin, finish, abandon, resetCheckpoint }
}
