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

The report carries **no BUY / SELL / NO ACTION label**. That call will belong to
Jev, which is not built yet (`docs/jev-plan.md`). Until then neither code nor a
sub-agent picks a label, a lean, or a call/put direction, and the options swing
workflow is paused (`npm run swing -- screen` refuses to run).

## Run procedure

1. Run `npm run analysis -- collect`. By default it reads every row from the
   configured `Approved Posts` Google Sheet. `--research-run <id>` replays one
   Research Agent run, and `--input <path>` is for fixtures or tests.
2. Spawn the Signal Sub-agent for every item in `input.json`.
3. Run `npm run analysis -- signals --run <run-id>` to validate Signal judgments.
4. Spawn the Summary Sub-agent with `signal-results.json`.
5. Run `npm run analysis -- finalize --run <run-id> --discord` to validate
   summaries, write `analysis-report.json` plus `analysis-report.md`, and send
   the combined ticker report through Hermes to one new Discord thread named
   `Daily Trading Summary — <date>`. The daily thread includes every ticker's
   exact news and what happened, canonical source-post links, each signal's
   direction, strength, and confirmed flag, and the evidence assessment. Omit
   `--discord` only for local validation or replay runs that must not post
   externally.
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
