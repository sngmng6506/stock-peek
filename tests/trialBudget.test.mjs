import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openTrialBudget } from '../server/p4/trialBudget.js'

test('reservation, settlement, unknown charge and lock are conservative', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stockpeek-budget-'))
  const path = join(dir, 'ledger.jsonl'),
    opts = { maxCallUsd: 0.02, monthlyUsd: 0.05 }
  let b = await openTrialBudget(path, opts)
  try {
    await assert.rejects(openTrialBudget(path, opts), /ERR_BUDGET_LOCK/)
    await b.reserve()
    await b.settle({ costUsd: 0.01 })
    await b.reserve()
    await b.settle(null)
    assert.equal(b.total(), 0.03)
    await assert.rejects(b.reserve(), /ERR_BUDGET_STATE/)
    await b.close()
    b = await openTrialBudget(path, opts)
    assert.equal(b.total(), 0.03)
  } finally {
    await b.close()
    await rm(dir, { recursive: true, force: true })
  }
})
