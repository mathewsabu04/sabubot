# Automatic-Entry Executor — Implementation Contract

This document defines the separate process that may turn a fast-event or
accumulated-evidence `ORDER_INTENT`
from `action-agent` into a Robinhood order. It deliberately does not change the
research skills' **research, never advice** boundary.

## What runs continuously

The executor is a local, always-on monitor. It runs only while the Mac is awake
and online, on U.S. regular-market weekdays. It does not rely on an open Codex
chat.

At each cycle it:

1. Discovers every `active-dossier` ticker in `wiki/pages/`.
2. Polls approved sources for those tickers: SEC filings, each issuer's
   investor-relations feed, explicitly configured official issuer accounts, and
   the exact 37-account preverified X allowlist. Original posts from that
   allowlist need no second-source corroboration.
3. Deduplicates every event using its source URL or filing identifier, then
   records the first time it was observed.
4. Rejects an event older than 15 minutes, a rumor, an opinion, a repost, a
   non-approved source, or an event that cannot be classified as material.
   Preverified status changes the source check only; it does not bypass these
   event-quality checks.
5. Promotes every newly verified driver-relevant fact into the dossier evidence
   ledger and records it in `state/accumulated-driver-evidence.json`. It groups
   repeated coverage of one underlying fact together and never counts it twice.
6. Reads the ticker dossier and latest analysis context and asks `action-agent`
   to apply `POLICY.md`: a fast event can qualify immediately, while accumulated
   evidence needs three distinct Confirmed facts within seven calendar days that
   strengthen the same driver.
7. If the decision is `ORDER_INTENT`, fetches the Agentic-account portfolio,
   positions, open orders, order history, live ask, and broker tradability.
8. Recomputes every monetary, concentration, daily, and weekly rule from that
   live snapshot. It must fail closed when data is missing or inconsistent.
9. Creates a long-only limit order no higher than 0.5% above the live ask,
   sends it to Robinhood's order-review tool, and places it only if the review
   has no blocking warning and all checks still pass.
10. Watches only the order it created. After ten minutes, it cancels that order
   if unfilled, logs the outcome, and starts normal research/dossier follow-up.

## Operating boundaries

- Runs only under the connected Robinhood Agentic account. It never selects a
  default, retirement, managed, or other brokerage account.
- It never sends options orders, short sales, or market orders, and never changes
  a pre-existing order. It may sell only shares recorded as executor-managed
  when the automatic exit policy passes.
- It records a tamper-evident decision log before requesting broker review and
  again after Robinhood returns an order ID.
- It records and permanently consumes the exact fast-event identifier or
  accumulated-evidence batch used by an order so a later cycle cannot reuse it.
- `automatic_trading_enabled: false` is checked before each new order. It blocks
  new orders immediately but does not change an order that already exists.

## Required source configuration before activation

Every active dossier needs a machine-readable source entry with its SEC CIK and
at least one approved issuer primary source (investor-relations RSS/API or an
official issuer account). A source entry must state the ticker, source type,
URL/handle, and whether it is approved for automatic-event intake.

The approved-source configuration now lives in
`workspace-code/trading-agent/broker-executor/primary-sources.json`. SEC and
issuer-release baselines are seed-only, and the official-X collector has a
logged-in dedicated X research profile with a safe starting watermark. The
five-minute approved-source monitor is registered for weekday runs; it checks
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
