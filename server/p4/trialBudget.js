// Local operator budget ledger. Reserve a conservative maximum BEFORE each paid
// request. Unknown charges retain the reservation. Set provider-side limits too:
// a local estimate cannot enforce the provider's actual billing.
import { mkdir, readFile, appendFile, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

export async function openTrialBudget(path, { maxCallUsd, monthlyUsd, now = () => new Date() }) {
  if (
    ![maxCallUsd, monthlyUsd].every((n) => Number.isFinite(n) && n > 0) ||
    maxCallUsd > monthlyUsd
  )
    throw new Error('ERR_BUDGET_CONFIG')
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const lock = path + '.lock'
  // An existing lock requires manual investigation, never silently discard it.
  await mkdir(lock, { mode: 0o700 }).catch(() => {
    throw new Error('ERR_BUDGET_LOCK')
  })
  try {
    let raw = ''
    try {
      raw = await readFile(path, 'utf8')
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
    const events = raw
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
    const reserved = new Map()
    const month = now().toISOString().slice(0, 7)
    for (const e of events) {
      if (e.month !== month) continue
      if (e.kind === 'reserve' && Number.isFinite(e.usd) && e.usd > 0) reserved.set(e.id, e.usd)
      if (e.kind === 'settle' && reserved.has(e.id) && Number.isFinite(e.usd) && e.usd >= 0)
        reserved.set(e.id, e.usd)
    }
    const total = () => [...reserved.values()].reduce((a, b) => a + b, 0)
    const write = async (e) =>
      appendFile(path, JSON.stringify({ month, ...e }) + '\n', { mode: 0o600 })
    let active = null,
      stopped = false
    return {
      async reserve() {
        if (stopped || active || now().toISOString().slice(0, 7) !== month)
          throw new Error('ERR_BUDGET_STATE')
        if (total() + maxCallUsd > monthlyUsd + 1e-12) throw new Error('ERR_BUDGET_LIMIT')
        const id = randomUUID()
        await write({ kind: 'reserve', id, usd: maxCallUsd })
        reserved.set(id, maxCallUsd)
        active = id
      },
      async settle(usage) {
        if (!active) throw new Error('ERR_BUDGET_STATE')
        const cost = usage?.costUsd
        if (typeof cost === 'number' && Number.isFinite(cost) && cost >= 0) {
          await write({ kind: 'settle', id: active, usd: cost })
          reserved.set(active, cost)
          if (cost > maxCallUsd) stopped = true
        } else stopped = true // unknown charge remains reserved; do not retry
        active = null
      },
      total,
      async close() {
        await rm(lock, { recursive: true, force: true })
      }
    }
  } catch (e) {
    await rm(lock, { recursive: true, force: true })
    throw e
  }
}
