# Fast-Event Executor — Implementation Contract

This document defines the separate process that may turn an `ORDER_INTENT`
from `action-agent` into a Robinhood order. It deliberately does not change the
research skills' **research, never advice** boundary.

## What runs continuously

The executor is a local, always-on monitor. It runs only while the Mac is awake
and online, on U.S. regular-market weekdays. It does not rely on an open Codex
chat.

At each cycle it:

1. Discovers every `active-dossier` ticker in `wiki/pages/`.
2. Polls only approved primary sources for those tickers: SEC filings, each
   issuer's investor-relations feed, and explicitly configured official issuer
   accounts. The existing specialist X roster is discovery-only and cannot
   trigger an automatic order.
3. Deduplicates every event using its source URL or filing identifier, then
   records the first time it was observed.
4. Rejects an event older than 15 minutes, a rumor, an opinion, a repost, a
   non-approved source, or an event that cannot be classified as material.
5. Reads the ticker dossier and latest analysis context and asks `action-agent`
   to apply `POLICY.md`.
6. If the decision is `ORDER_INTENT`, fetches the Agentic-account portfolio,
   positions, open orders, order history, live ask, and broker tradability.
7. Recomputes every monetary, concentration, daily, and weekly rule from that
   live snapshot. It must fail closed when data is missing or inconsistent.
8. Creates a long-only limit order no higher than 0.5% above the live ask,
   sends it to Robinhood's order-review tool, and places it only if the review
   has no blocking warning and all checks still pass.
9. Watches only the order it created. After ten minutes, it cancels that order
   if unfilled, logs the outcome, and starts normal research/dossier follow-up.

## Operating boundaries

- Runs only under the connected Robinhood Agentic account. It never selects a
  default, retirement, managed, or other brokerage account.
- It never sends options orders, short sales, market orders, sells, or changes
  a pre-existing order.
- It records a tamper-evident decision log before requesting broker review and
  again after Robinhood returns an order ID.
- `automatic_trading_enabled: false` is checked before each new order. It blocks
  new orders immediately but does not change an order that already exists.

## Required source configuration before activation

Every active dossier needs a machine-readable source entry with its SEC CIK and
at least one approved issuer primary source (investor-relations RSS/API or an
official issuer account). A source entry must state the ticker, source type,
URL/handle, and whether it is approved for automatic-event intake.

The primary-source configuration now lives in
`workspace-code/trading-agent/broker-executor/primary-sources.json`. SEC and
issuer-release baselines are seed-only, and the official-X collector has a
logged-in dedicated X research profile with a safe starting watermark. The
five-minute primary-source monitor is registered for weekday runs; it checks
the actual U.S. regular session before considering an order.

## Activation sequence

1. Add and test the primary-source configuration for every active dossier.
2. Run the monitor in shadow mode and compare its logged decisions with the
   policy, including rejected inputs and duplicate detection.
3. Prove broker reads, tradability checks, order review, and the emergency-stop
   switch against the Agentic account without placing an order.
4. Only then deliberately set `automatic_trading_enabled: true` and start the
   market-hours schedule.

The live setting is intentionally not implied by starting the process. It is a
separate, reversible state change.
