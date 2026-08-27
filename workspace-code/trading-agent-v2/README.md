# Trading Agent v2 — Research and Analysis

The implementation has two separate pipelines:

`official websites first → configured X accounts → Filtering Sub-agent → Ranker Sub-agent → approved Google Sheet rows`

`approved Google Sheet rows → Signal Sub-agent → Conviction Sub-agent → Summary Sub-agent → JSON and Markdown analysis report`

There is no Action Agent, broker connection, order sizing, or trade execution.

## Setup

1. Copy `config/accounts.example.json` to the ignored `config/accounts.json` and add X handles.
2. Log into X once in the dedicated research Chrome profile used by the shared Hermes scraper.
3. Create an `Approved Posts` tab in the destination Google Sheet.
4. Share the Sheet with a Google service-account email, then set:

```text
GOOGLE_SHEETS_ID=<spreadsheet id>
GOOGLE_SERVICE_ACCOUNT_JSON=<absolute path to service-account JSON>
```

`GOOGLE_ACCESS_TOKEN` can be used instead of a service-account file for a short-lived session.

## Research workflow

```text
npm run research -- collect
npm run research -- filter --run <run-id>
npm run research -- finalize --run <run-id>
```

The two judgment files are produced by the separate sub-agents described in `research-agent/SKILL.md`. Use `--dry-run` on `finalize` to write local JSON/TSV instead of calling Google Sheets. Dry runs do not update reviewed-post history or advance X watermarks.

On an account or website's first collection, the system establishes its watermark and exports no historical posts. Later runs collect only newer items. Website and X watermarks advance only after a successful finalization. If the same announcement appears on a website and X, the earliest publication is kept and the other source is recorded as supporting distribution.

## Analysis workflow

The Analysis Agent reads the configured `Approved Posts` Google Sheet by default:

```text
npm run analysis -- collect
npm run analysis -- signals --run <analysis-run-id>
npm run analysis -- conviction --run <analysis-run-id>
npm run analysis -- finalize --run <analysis-run-id>
```

To replay one local Research Agent run instead of reading the Sheet:

```text
npm run analysis -- collect --research-run <research-run-id>
```

Every non-empty run uses the three separate sub-agents defined in
`analysis-agent/SKILL.md`. They write `signal-judgments.json`,
`conviction-judgments.json`, and `summary-judgments.json` in that order.

The final artifacts are:

```text
outputs/analysis-runs/<run-id>/analysis-report.json
outputs/analysis-runs/<run-id>/analysis-report.md
```

Reports can label a stock BUY, SELL, or NO ACTION for decision support. The
system never chooses an account, size, entry, timing, order type, target, or
stop, and it never sends an order.

## Verification

```text
npm test
```
