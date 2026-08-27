---
name: ai-infrastructure-analysis-agent
description: Analyze approved AI-infrastructure research into per-stock signals, conviction assessments, and detailed decision-support summaries without executing trades.
---

# AI Infrastructure Analysis Agent

Run only the Analysis Agent pipeline. It operates downstream of the Research
Agent and never scrapes sources, changes research judgments, calls a broker, or
places an order.

## Required delegation

Every non-empty run must use three distinct sub-agents in this order:

1. Signal Sub-agent — follow `subagents/signal.md` and write `signal-judgments.json`.
2. Conviction Sub-agent — after Signal validation, follow `subagents/conviction.md` and write `conviction-judgments.json`.
3. Summary Sub-agent — after Conviction validation, follow `subagents/summary.md` and write `summary-judgments.json`.

Do not merge these responsibilities. Deterministic code owns input normalization,
schema validation, identity parity, report rendering, and filesystem writes.

## Run procedure

1. Run `npm run analysis -- collect`. By default it reads every row from the
   configured `Approved Posts` Google Sheet. `--research-run <id>` replays one
   Research Agent run, and `--input <path>` is for fixtures or tests.
2. Spawn the Signal Sub-agent for every item in `input.json`.
3. Run `npm run analysis -- signals --run <run-id>` to validate Signal judgments.
4. Spawn the Conviction Sub-agent for every stock impact in `signal-results.json`.
5. Run `npm run analysis -- conviction --run <run-id>` to validate Conviction judgments.
6. Spawn the Summary Sub-agent with both validated result files.
7. Run `npm run analysis -- finalize --run <run-id>` to validate summaries and
   write `analysis-report.json` plus `analysis-report.md`.
8. Report items analyzed, stock impacts, conviction outcomes, ticker summaries,
   and final BUY / SELL / NO ACTION decisions.

## Decision boundary

- BUY and SELL are research decision-support labels for the user, not orders.
- NO ACTION is required when evidence is insufficient; never force a trade.
- Never choose size, entry, timing, target, stop, account, or order type.
- Never call a broker or create an order intent.
- Never invent a disclosed investment, amount, customer, supplier, or causal link.
- Preserve bullish, bearish, neutral, contradictory, and missing evidence.
- Every factual claim in the report must trace to supplied post IDs and URLs.

## Failure behavior

- Never invent a missing judgment.
- Stop if item, ticker, or impact identity parity fails.
- Do not summarize unvalidated Signal or Conviction output.
- An empty run may finalize without spawning sub-agents and should state that no
  approved research evidence was available.
