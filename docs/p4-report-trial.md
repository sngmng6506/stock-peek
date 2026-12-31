# Standalone report trial (not an app release)

This is an operator-only experiment for task B. It does not expose an API,
change the desktop UI, charge credits, deploy, or change the published app.
Use synthetic data first. A human must check the factual meaning and usefulness
of each report; exact quote and number matching do not establish entailment.

## Offline check

```sh
node scripts/p4-trial.mjs --fixture
npm test
npm run lint -- --max-warnings 0
python -m unittest discover -s tests -p 'test_p4_trial_pdf.py'
```

The fixture is fictional and writes a local `.private/synthetic-*.html`.
The tests use mocked responses, not paid model calls. To check the printed page:

```sh
python scripts/p4-trial-pdf.py .private/synthetic-....html .private/trial.pdf
```

Python Playwright with Chromium and either pypdf or pdfinfo is required. Use
`--chromium /path/to/chrome` if needed. JavaScript and network requests are
blocked. The tool refuses to save a PDF that is not exactly one page or to
overwrite an existing file. Install browser dependencies separately on your PC.

## Live operator trial

Only run after reviewing the input and accepting that selected company names,
selected memo and official document excerpts will be sent to OpenRouter.
Holdings, prices, older memos and activity history are not sent. Do not place
keys, private input, output or budget ledgers in Git. Set environment variables
on the operator PC, not in chat or in the app:

- `P4_TRIAL_LIVE=1`, `OPENROUTER_API_KEY`, `P4_MODEL`
- `P4_TRIAL_KRW_PER_USD`: your explicit exchange-rate assumption
- `P4_TRIAL_MAX_CALL_USD`: conservative upper reservation per model call;
  estimate from the chosen model's input/output prices and maximum token limits
- For Korea: `DART_API_KEY`, `DART_CORP_MAP_JSON` (verified ticker → 8-digit corp code)
- For the US: `SEC_USER_AGENT` with your contact email and `SEC_CIK_MAP_JSON`
  (verified ticker → 10-digit CIK). SEC access policies still apply.

Create `.private/jobs.json` locally. Example shape (replace placeholders with
verified identifiers and matching financial periods; no keys in this file):

```json
{
  "jobs": [{
    "company": "Example company",
    "stock": {"market": "US", "symbol": "TEST", "key": "US:TEST"},
    "locale": "en",
    "memo": "Revenue growth will continue.",
    "lastSuccessfulAt": null,
    "financialRequests": [{
      "periodStart": "2026-07-01", "periodEnd": "2026-09-30", "currency": "USD"
    }]
  }]
}
```

For KR, each financial request instead uses `year`, `reportCode` and
`statement` (`CFS` or `OFS`). Use official report codes. An omitted
`lastSuccessfulAt` uses the last 90 days. Supply the previous *successful*
review time for later runs; this CLI does not maintain that state. Up to
10 jobs, three full filings and two model attempts per report are allowed.
An optional `filingIds` list can restrict the selection to discovered IDs.

```sh
node scripts/p4-trial.mjs --live .private/jobs.json
```

The ledger reserves the configured amount before each request, records
provider-reported cost when available, and stops on an unknown charge or an
overrun. Its monthly ceiling is a **local USD estimate** of KRW 10,000 at the
supplied exchange rate, not a guaranteed provider billing cap. Configure a
provider-side key limit as well. The 45 KRW/report figure is a target, not a
promise. The reported KRW amount is an estimate and may differ from billing.
After a crash, inspect any existing lock and reconcile provider charges before
manually removing it. No live request is made by the offline tests.

## Boundaries and review

- The trial uses official SEC/OpenDART sources only; no web search, IR
  scraping, licensed news, production authentication, credit charging or release.
- Financial values are included only when their filing accession matches a
  selected source. Missing or ambiguous values are omitted. DART reported
  terms are not assumed to be comparable quarters. Five quarters, YoY/QoQ,
  localized font fidelity and full one-page layouts are not yet guaranteed.
- The source excerpt is bounded to 30,000 normalized characters per filing.
  Relevant passages outside that excerpt may be missed. Quote matches and
  number checks cannot verify that a claim logically follows from a passage.
- Review all 10 reports manually for factual errors, usefulness, complete
  source links, appropriate abstention, language and actual page count. Record
  provider usage and compare actual cost to the target. Do not claim the
  live trial passed from mocked tests.

## Offline design preview

Run `node scripts/p4-trial-demo.mjs .private/design-preview.html` to create a
fictional, two-column preview without contacting any API. The preview separates
the assessment reason, quoted evidence, unknowns limited to the supplied
sources, and conditional checkpoints. It is not a real company report.
