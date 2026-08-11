---
name: run
description: >-
  Run the complete research-first trading-research workflow for one ticker or
  all active dossiers: X/feed intake, verification, dossier update, optional
  technical context, a final analysis packet, and a policy-gated Alpaca paper
  action. Use when the user invokes
  `/run`, asks to run the whole trading-research project, or asks for the full
  end-to-end workflow.
---

# Run

Run the pipeline in this order. Research is the hard gate; technical analysis is
an optional confidence enhancer and cannot override the research result.

## Scope

- `/run <TICKER> [focus]`: process the named dossier only.
- `/run [focus]`: process the current active dossiers listed in `wiki/index.md`.
- Treat the explicit `/run` invocation as authorization for the normal workflow
  writes, the paper-only action-agent evaluation, and execution of any orders
  the default policy authorizes for the selected ticker scope. Do not modify the
  Indicator Panel roster or ecosystem-map structure without separate approval.
- `/run` never uses a live broker endpoint. Its action step is constrained by
  `../action-agent/policy.default.json`; a research block produces `NO_ACTION`.

### Hermes Discord handoff

`!run` in Hermes is a transport for this same workflow. The bot may state that
it has already completed the authenticated X/feed intake and provide a path to
the triaged TSV it wrote to `Dossier Feed`. In that case, treat Step 3 as
complete: read the handoff file, preserve its earned Confidence labels, assess
its `Review` rows for emerging risks and new drivers, count `Ignored` rows
without deep analysis, and continue at Step 4. Do not re-scrape X, authenticate,
or write another copy of the feed rows. If the bot reports that feed intake
failed, stop as usual rather than updating dossiers from a stale feed.

## Workflow

1. Read `CLAUDE.md`, `wiki/index.md`, and the complete instructions for
   `twitter-research`, `company-research`, `technical-analysis`, and
   `analysis-agent`, and `action-agent` before acting.
2. Identify the requested ticker(s) and their existing dossiers. State the run
   scope and keep a short progress checklist for multi-ticker work.
3. Run the X/feed intake once for the batch, following `twitter-research`:
   scrape, triage every unique post as existing-driver, disconfirming/emerging,
   possible-new-driver, or irrelevant; verify material claims; add earned
   confidence labels; and write every triaged row to `Dossier Feed`. Stop if the
   feed collection fails rather than building a dossier update from an
   assumed-fresh feed.
4. For each selected ticker, run `company-research` using the new verified feed
   rows and a targeted disconfirming sweep. Update its dossier, wiki index, and
   wiki log according to that skill.
5. Run `technical-analysis` for each updated ticker using completed daily and
   two-hour adjusted OHLCV data. Use the local
   `scripts/fetch-alpaca-ohlcv.mjs` adapter followed by the local engine when
   Alpaca credentials are configured. If no
   configured source supplies enough clean OHLCV data, report
   `technical_state: unavailable` or `insufficient_data`; never estimate chart
   data or substitute another timeframe silently.
6. Run `analysis-agent` for each ticker and persist its packet to
   `wiki/pages/<Company> (TICKER) Analysis.md` so the next run has a technical
   comparison baseline. Apply the research gate before reading the chart packet:
   - Weakening, contested, stale, insufficient, or materially adverse verified
     research → `blocked_by_research`; charts cannot change it.
   - Fresh, strengthening research + supportive chart → add technical
     confirmation.
   - Fresh, strengthening research + mixed, negative, or unavailable chart →
     keep the research result unchanged and say no technical confirmation.
7. From the `trading-agent` directory, run the action agent against only the
   ticker(s) updated in this run:

   ```bash
   node scripts/action-agent.mjs --execute --symbols <TICKER[,TICKER...]>
   ```

   It must read the just-persisted analysis packets and use the paper endpoint
   only. Carry its audit-report path, all `NO_ACTION` blockers, and every
   `order_result` into the final read. Never call `--execute` for a ticker not
   in the requested run scope. If the account check or broker call fails, report
   `paper action unavailable`; preserve the completed research work and do not
   claim an order was placed.
8. Return one concise end-of-run read: what increased conviction (fresh,
   verified driver evidence only), what reduced or blocked conviction, the
   research state, driver changes, research gate, daily/two-hour technical
   state, new technical developments (EMA crosses, pattern changes, and
   material RSI-volume changes), confirmation status, main contradiction, data
   limitations, and the next evidence check. Add a **Paper action** section:
   - For every submitted order: ticker, BUY or SELL, filled shares (or submitted
     shares when pending), broker status, fill price when available, and audit
     report path.
   - For a completed SELL: realized P/L before fees. For a completed BUY: amount
     spent and `unrealized P/L pending`; it has no profit at entry.
   - For open positions: Alpaca-reported unrealized P/L when present.
   - When no order is eligible: `No paper order — <the policy blocker>.`

## Sabubot Discord summary for desktop `/run`

After Step 8, write the end-of-run summary to a short-lived local file and post
it through the configured Sabubot Discord bot, not a Hermes webhook:

```bash
node scripts/send-sabubot-discord.mjs --file <summary-file>
```

The sender reads the existing bot token and `hermesChannelId` from the local
Sabubot configuration. It posts directly to that channel as the configured bot
account; never print its token or use a webhook. If direct posting fails, report
`Sabubot Discord summary unavailable` in the active chat and do not claim
delivery. Do not write a Hermes delivery watermark.

The exact same summary is also returned in the active Sabubot chat. Include the
run scope, conviction change for each touched dossier, candidates for further
research, blockers, data limitations, next evidence checks, and the factual
**Paper action** receipt.

For every submitted, filled, pending, rejected, or duplicate order, state the
ticker, side, shares, broker status, fill price when available, and the correct
P/L label: `realized P/L` only for a completed sell; `unrealized P/L pending`
for a new buy. Include Alpaca-reported `unrealized P/L` for open paper positions
in scope, even if no new order was submitted. Do not invent P/L for a pending
order.

Keep all source confidence labels and hedges. The Paper action receipt is a
factual execution report, not a recommendation. Never describe a security as
investable or imply a new order should be placed. A favorable chart alone cannot
raise conviction.

## Failure handling

- Preserve completed dossier work if a later ticker or its technical data fails.
- Distinguish `research blocked` from `technical unavailable`; the latter never
  becomes a research blocker.
- State any X, browser, sheet, data-provider, or evidence-freshness limitation
  plainly rather than inferring a result.
