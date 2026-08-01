# Setup Snapshot Template

Use one page per ticker at `wiki/pages/<Company> (<TICKER>) Setup Snapshots.md`.
The page records frozen contemporaneous fields and later-filled outcomes. Do not
remove unavailable fields; the absence is itself useful data-quality information.

```markdown
---
tags: [research, stock-setup-snapshot, <ticker>]
created: YYYY-MM-DD
updated: YYYY-MM-DD
status: active
benchmark: SOXX
cadence: weekly-and-material-events
---

# <Company> (<TICKER>) Setup Snapshots

Companion dataset for [[<Company> (<TICKER>)]]. Research only; this is not a
buy/sell model. Field definitions live in the `setup-snapshot` workflow.

## Field contract

- Benchmark: `SOXX` total-return equivalent where available; do not change it
  within the page history.
- Estimate source: `<selected provider or unavailable>`.
- Price and valuation source: `<selected provider or unavailable>`.
- Event rows use the first regular-session close after the event; weekly rows
  use the stated US market close.

## Snapshot history

| Snapshot ID | As-of | Type | Driver read | Evidence trend / freshness | Panel trend / thresholds | Forward revenue revision 30d / 90d | Forward EPS revision 30d / 90d | Expectation delta | Forward valuation / historical percentile | Relative strength 20d / 60d vs SOXX | Trend regime / 20d vol / 52w drawdown | Next catalyst | Risk / invalidation state | Sources & notes | 5d return / rel. | 20d return / rel. | 60d return / rel. | 120d return / rel. | Outcome notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| <TICKER>-YYYYMMDD-01 | YYYY-MM-DD close | weekly | `D1 Strengthening; ...` | `broadening; 3 sources; 1d` | `TSMC-REV-M accelerating; no breach` | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | `<event, date>` | none | `[[<Company> (<TICKER>)]]; <source links>` | pending | pending | pending | pending | |

## Data-quality notes

- Missing fields:
- Source changes:
- Corrections:
```
