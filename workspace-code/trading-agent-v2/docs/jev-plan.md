# Plan: Jev sets the BUY / SELL / NO ACTION label

Status: **plan only, nothing built.** Written 2026-12-02. Needs Mathew's go-ahead
and a TypeSafe Jev API key (waitlist) before any code changes.

## Goal

Let Jev, TypeSafe AI's decision model, choose each ticker's BUY / SELL / NO ACTION
label from two kinds of evidence: the news (approved posts plus Signal notes) and
the chart read from the existing **technical analysis agent** in Grok Bot.

The label stays decision-support. Jev never picks the contract, exit date,
invalidation price, size or timing, and never touches Robinhood. Every order still
needs Mathew's `place <ticket-id>` and his confirmation in the Robinhood app.

## Today (updated 2026-12-02)

> Research → Analysis (Signal, Summary; **no label**) → chart read for **every
> ticker** → report to Mathew. Options screen paused.

The old news-only rule (`src/analysis/decision.mjs`) has been **removed**, not kept
for comparison. Reports carry no BUY / SELL / NO ACTION label, `npm run swing --
screen` refuses to run, and nothing reaches Action until Jev supplies a call or put
direction. Step 9 below (recording the old rule's label next to Jev's) therefore no
longer applies; shadow mode would compare Jev against later price moves only.

## With Jev

> Research → Analysis (Signal) → **chart read for every ticker** → **Jev sets the
> label** → Summary → options screen → proposal → Action

### Trading Research (no change)
1. Collect from X and the official sites, filter, rank, approve posts scoring 70+.
2. Hand the run ID to Trading Analysis.

### Trading Analysis
3. `collect` the approved posts, grouped by ticker.
4. Signal sub-agent scores each post (direction, strength, confirmed), as now.
5. **New:** send **every** candidate ticker to the technical analysis agent, not
   just BUY/SELL ones.
6. **New:** the technical analysis agent saves its read as a file in a fixed format
   (below) under the analysis run folder, instead of only replying in chat.
7. **New:** code sends Jev, per ticker, the posts and links, the Signal notes and
   the chart-read file, and asks "BUY, SELL, or NO_ACTION?" with defined meanings.
   Jev returns a label and a confidence. The label, confidence, Jev version
   (pinned, for example `jev-1.13.0`, never `jev-latest`) and the exact inputs are
   saved in the run folder.
8. **New:** if Jev fails or returns anything malformed, the run stops. No fallback
   guess. If a ticker's chart read is missing, it is sent as "no chart data", and
   Jev's question says to lean NO_ACTION without it.
9. The old news-only rule (`src/analysis/decision.mjs`) still runs and is recorded
   next to Jev's label for comparison.
10. Summary sub-agent writes the report showing the news, the chart read and Jev's
    label with its confidence. Then `finalize`.
11. Options screen, proposal and hand-off to Action, unchanged.

### Trading Action (no change)
12. Ticket → Robinhood review → Mathew types `place <ticket-id>` → Mathew confirms
    in the Robinhood app → exit checks → weekly journal.
13. **New:** the weekly journal adds Jev's label, its confidence, the rule's label
    and the chart lean, so it shows over time whether Jev's calls hold up.

## Chart-read file (proposed format)

```json
{
  "ticker": "NVDA",
  "asOf": "2026-11-30T21:00:00Z",
  "ema9vs20": {
    "1h":    { "state": "above", "lastCross": "2026-11-30T15:00:00Z", "narrowing": false },
    "2h":    { "state": "below", "lastCross": null, "narrowing": true },
    "daily": { "state": "below", "lastCross": "2026-10-15", "narrowing": false }
  },
  "rsi": { "daily": { "value": 39, "direction": "up" } },
  "volume": { "vsAverage": 0.7, "confirmsMove": false },
  "pattern": "none clear",
  "support": [146.88],
  "resistance": [153.47, 160],
  "lean": "neutral",
  "caveats": []
}
```

Code validates this file the way it validates judgment files today, and the
numbers are copied from Robinhood, never estimated.

## Rollout

1. **Shadow mode (a few weeks).** Steps 5–9 run, but the rule's label still drives
   the options screen. Jev's label is only recorded.
2. **Review.** Compare Jev and the rule against how the journaled tickers moved.
   Check whether Jev's confidence numbers match how often it is right.
3. **Switch, if Mathew decides.** Jev's label drives the options screen; the rule
   stays as a recorded side note.

## What has to change

| Where | Change |
| --- | --- |
| `.env` | Jev API key |
| `src/analysis/` | Jev call, chart-read validation, saving inputs and answers |
| Analysis CLI | a stage between `signals` and Summary that runs Jev |
| `grok-bot/technicals.md` | write the chart read as a file in the format above |
| `grok-bot/analysis.md` | ask for the chart read on every ticker before the label; Jev sets the label |
| `analysis-agent/SKILL.md`, `README.md`, repo `CLAUDE.md` | they say code sets the label; update when switching |
| `src/swing/review.mjs` (journal) | Jev label, confidence, rule label, chart lean |
| `test/` | tests for the Jev stage, chart-read validation and the stop-on-failure rule |

## Open questions

- **Jev's API format.** Read TypeSafe's docs once access arrives, especially how
  answer definitions and confidence numbers work.
- **Robinhood load.** A chart read on every ticker means more calls. The indicators
  tool handles up to 10 tickers at once.
- **Hand-off timing.** Trading Analysis has to wait for the chart read before the
  label can be set, so it needs a time limit after which a missing read counts as
  "no chart data".
- **Stale Grok Bot descriptions.** Trading Analysis and Trading Action still say
  "Tradier" and "paper" in their app descriptions. Fix those in the app.
