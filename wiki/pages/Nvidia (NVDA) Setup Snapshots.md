---
tags: [research, stock-setup-snapshot, nvda]
created: 2026-08-01
updated: 2026-08-01
status: active
benchmark: SOXX
cadence: weekly-and-material-events
---

# Nvidia (NVDA) Setup Snapshots

Companion dataset for [[Nvidia (NVDA)]]. Research only; this is not a buy/sell
model. Field definitions live in the `setup-snapshot` workflow.

## Field contract

- Benchmark: `SOXX` total-return equivalent where available; do not change it
  within the page history.
- Estimate source: unavailable; no authorized consensus provider is configured.
- Price and valuation source: unavailable; no authorized market-data provider is
  configured.
- Event rows use the first regular-session close after the event; weekly rows
  use the stated US market close.

## Snapshot history

| Snapshot ID | As-of | Type | Driver read | Evidence trend / freshness | Panel trend / thresholds | Forward revenue revision 30d / 90d | Forward EPS revision 30d / 90d | Expectation delta | Forward valuation / historical percentile | Relative strength 20d / 60d vs SOXX | Trend regime / 20d vol / 52w drawdown | Next catalyst | Risk / invalidation state | Sources & notes | 5d return / rel. | 20d return / rel. | 60d return / rel. | 120d return / rel. | Outcome notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| NVDA-20260731-01 | 2026-07-31 close | weekly test | `D1 Strengthening; D2 Stable/tight; D3 Weakening; D4 Contested; D5 Contested` | `mixed; latest verified demand datapoint 1d old` | `unavailable in this run; sheet session was unavailable` | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | NVDA Q2 FY27 earnings, late Aug | `watch: D2 Rubin Ultra/Kyber timing remains Contested; D4 assumes ~$0 China DC compute` | [[Nvidia (NVDA)]]; [[Weekly X Research Intake 2026-08-01]] | pending | pending | pending | pending | First workflow test. Contemporaneous fields frozen; outcomes fill only after their windows mature. |

## Data-quality notes

- Missing fields: estimates, valuation, and price behavior await an authorized
  provider.
- Source changes: none.
- Corrections: none.
