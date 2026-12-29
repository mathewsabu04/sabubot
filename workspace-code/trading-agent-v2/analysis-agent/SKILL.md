---
name: ai-infrastructure-analysis-agent
description: Analyze approved AI-infrastructure research into per-stock signals and detailed, source-backed summaries without executing trades. It sets no BUY / SELL / NO ACTION label.
---

# AI Infrastructure Analysis Agent

Run only the Analysis Agent pipeline. It operates downstream of the Research
Agent and never scrapes sources, changes research judgments, calls a broker, or
places an order.

## Required delegation

Every non-empty run must use two distinct sub-agents in this order:

1. Signal Sub-agent — follow `subagents/signal.md` and write `signal-judgments.json`.
2. Summary Sub-agent — after Signal validation, follow `subagents/summary.md` and write `summary-judgments.json`.

Do not merge these responsibilities. Deterministic code owns input normalization,
schema validation, identity parity, report rendering, and filesystem writes.

## No label

The report carries **no BUY / SELL / NO ACTION label**. That call belongs to Jev,
run afterwards by the separate Jev Label Grok Bot agent (`grok-bot/jev.md`,
`docs/jev-plan.md`), which saves its labels in the run folder's `jev/` folder.
Neither this skill's code nor its sub-agents pick a label, a lean, or a trade
direction. The swing CLI takes the direction from Jev's saved label (BUY screens a
bull call spread, SELL a bear put spread; debit spreads only) and refuses NO_ACTION
(`npm run swing -- screen`).

## Swing quotes

`screen` and `propose` take their option quotes only from a Robinhood snapshot
file (`--snapshot`). The
Grok Bot Trading Analysis agent (`grok-bot/analysis.md`) saves the Robinhood MCP's
raw replies (`get_option_chains`, `get_option_instruments`, `get_option_quotes`,
`get_equity_quotes`, `get_equity_historicals`) exactly as they came back in
`outputs/robinhood-raw/<capture-id>/`, and `npm run swing -- snapshot <capture-id>`
builds `outputs/robinhood-snapshots/<capture-id>.json` from them, so no number is
retyped. It passes the same path to both commands; `propose` names the spread's
long and short contracts. The proposal `feed` is `Robinhood, quote as of <ISO timestamp>`
from the older leg's quote. If the snapshot is missing, wasn't built from raw replies,
or a quote is stale, the CLI prints `BLOCKED`. This skill still does not call a
broker or place an order.

## Run procedure

1. Run `npm run analysis -- collect --research-run <id>` to read one finalized
   local Research run, plus approved posts from earlier live runs that no
   finished analysis has used yet (`carried_runs`). There is no Google Sheet. `--input <path>` is for
   fixtures or tests.
2. Spawn the Signal Sub-agent for every item in `input.json`.
3. Run `npm run analysis -- signals --run <run-id>` to validate Signal judgments.
4. Spawn the Summary Sub-agent with `signal-results.json`.
5. Run `npm run analysis -- finalize --run <run-id>` to validate summaries and
   write `analysis-report.json`, `analysis-report.md`, and one file per ticker
   in `ticker-reports/`. Each ticker shows its exact news and what happened,
   source-post links, each signal's direction, strength, and confirmed flag,
   and the evidence assessment. Nothing is posted or sent anywhere: no Discord,
   no Hermes.
6. Report items analyzed, stock impacts, and ticker summaries.

## Decision boundary

- The report organizes evidence for the user. It never says buy, sell, or hold.
- Never choose size, entry, timing, target, stop, account, or order type.
- Never call a broker or create an order intent.
- Never invent a disclosed investment, amount, customer, supplier, or causal link.
- Preserve bullish, bearish, neutral, contradictory, and missing evidence.
- Every factual claim in the report must trace to supplied post IDs and URLs.

## Failure behavior

- Never invent a missing judgment.
- Stop if item, ticker, or impact identity parity fails.
- Do not summarize unvalidated Signal output.
- An empty run may finalize without spawning sub-agents and should state that no
  approved research evidence was available.
