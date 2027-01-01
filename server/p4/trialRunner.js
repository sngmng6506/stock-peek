import { validateTrialNarrative, renderTrialReport } from './reportTrial.js'

// One company, at most three source documents and two model attempts. Validation
// is mechanical, not proof of factual entailment: a human must review the PDF.
export async function runTrialReport({
  company,
  locale = 'ko',
  memo = '',
  sources,
  facts = [],
  financialSources = [],
  coverage = null,
  comparison = null,
  asOf,
  localContext = null,
  narrate,
  beforeAttempt = async () => {},
  afterAttempt = async () => {}
}) {
  if (
    !Array.isArray(sources) ||
    sources.length < 1 ||
    sources.length > 3 ||
    typeof narrate !== 'function'
  )
    throw new Error('ERR_TRIAL_INPUT')
  const attempts = []
  let feedback = null
  for (let i = 0; i < 2; i++) {
    await beforeAttempt(i)
    let usage = null,
      result = null,
      failure = null
    try {
      const response = await narrate({
        company,
        locale,
        memo,
        sources,
        facts,
        comparison,
        feedback
      })
      usage = response.usage || null
      const narrative = validateTrialNarrative(response.draft, {
        sources,
        facts,
        memo,
        financialSources,
        comparison
      })
      const html = renderTrialReport({
        company,
        locale,
        memo,
        sources,
        facts,
        financialSources,
        coverage,
        asOf,
        narrative,
        comparison,
        localContext
      })
      result = { html, narrative }
    } catch (err) {
      usage ||= err?.usage || null
      failure = err
    }
    attempts.push({ valid: Boolean(result), usage })
    // Account once even if the validation failed. A ledger failure stops the run.
    await afterAttempt(i, usage)
    if (result) return { ...result, attempts }
    feedback = /^ERR_REPORT_[A-Z_]+$/.test(failure?.message || '') ? failure.message : null
    // Retry validation failures only, never an uncertain network/billing error.
    if (!/^ERR_REPORT_/.test(failure?.message || '') || i === 1) {
      const error = new Error(
        /^ERR_[A-Z_]+$/.test(failure?.message || '') ? failure.message : 'ERR_TRIAL_FAILED'
      )
      error.attempts = attempts
      throw error
    }
  }
  throw new Error('ERR_TRIAL_FAILED')
}
