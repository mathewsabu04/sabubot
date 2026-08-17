# Trading Assistant Policy — Draft v1

## Status

- Policy evaluation: defined
- Broker execution: approved-source monitor configured; broker write path awaits
  end-to-end verification
- Automatic broker execution: enabled in the separately configured approved-source
  executor; its emergency-stop setting is `automatic_trading_enabled` in
  `broker-executor/primary-sources.json`

## Mode

- Standard dossier-based proposals: review-only unless the accumulated-evidence
  gate below passes
- Accumulated-evidence orders: eligible for automatic execution only in the
  separately authorized broker executor
- Fast-event orders: eligible for automatic execution only in a separately
  authorized broker executor
- Any broker execution may use only the Robinhood Agentic account

## Approved investment universe

- A ticker is eligible when it has an `active-dossier` page in `wiki/pages/`.
- The executor discovers this universe at the beginning of every monitoring run;
  adding an active dossier automatically makes that ticker eligible for policy
  evaluation.
- Eligibility is not permission to trade: an automatic-entry lane plus the
  portfolio, market-session, and broker-tradability checks must still pass.
- A private, halted, delisted, or otherwise non-tradable dossier ticker is
  always blocked by the broker tradability check.

## Standard research gate

For a normal, non-urgent order proposal:

- A current company dossier must exist.
- The analysis-agent packet must be current.
- `rule_readiness` must equal `ready_for_policy_check`.
- Evidence must be verified and not materially stale.
- No driver may be marked Contested, Insufficient, or Invalidated.
- The ticker must be eligible under the approved investment universe.

Passing the standard research gate makes a proposal eligible for review. It
does not authorize automatic execution unless the accumulated-evidence gate
also passes.

## Accumulated-evidence gate

A strengthened dossier driver may produce an automatic order intent without a
single event inside the 15-minute fast-event window only when every condition
below passes:

- The ticker has an `active-dossier` page and the dossier is no more than 30
  calendar days old.
- At least three Confirmed evidence items were published within the configured
  seven-calendar-day lookback and all strengthen the same named thesis driver.
- Each item represents a distinct underlying fact. Reposts, syndicated copies,
  articles repeating the same announcement, and multiple posts about the same
  event count once.
- Every item comes from an approved source. An original post from one of the
  exact 37 handles in `broker-executor/primary-sources.json` is accepted as
  Confirmed without second-source corroboration. Sources outside that allowlist
  still require the normal verification gate.
- The refreshed dossier and current analysis packet incorporate all three
  items, mark the named driver `Strengthening`, and set
  `rule_readiness: ready_for_policy_check`.
- No counted item was used by an earlier order intent or order. A later
  automatic add requires a completely new batch of three qualifying items
  published after the prior batch's newest item.
- No counted item already triggered a fast-event order. One fact cannot
  authorize both lanes.
- The dossier contains no Contested, Insufficient, or Invalidated driver, no
  hard risk blocker, and no explicit analysis block.
- The evidence-batch identifier has not already been evaluated. A blocked or
  completed batch is logged and cannot be retried without at least one new
  qualifying evidence item.
- Every portfolio, cash, concentration, daily/weekly trade-frequency,
  market-session, broker-review, and order safeguard passes.

The executor records qualifying items in
`broker-executor/state/accumulated-driver-evidence.json`. Raw post count never
creates eligibility; only distinct, verified underlying facts do.

## Fast-event gate

A fast-event order may be eligible without waiting for a normal dossier driver
to update only when every condition below passes:

- A dossier exists and is no more than 30 calendar days old.
- The observed event is no more than 15 minutes old.
- The source is an approved official company/investor-relations account, SEC
  filing, regulator, approved newswire, or one of the exact 37 preverified X
  handles in `broker-executor/primary-sources.json`.
- A post from a preverified X handle needs no independent corroboration. A news
  report or social post outside that allowlist still needs the normal approved
  source or corroboration required by its source class.
- The event is material and approved: earnings/guidance, a material contract or
  cancellation, capital-spending change, financing, merger, regulatory decision,
  export restriction, or supply disruption.
- The claim clearly identifies the company or ticker.
- The current dossier has no Invalidated driver or hard risk blocker.
- The most recent analysis has `rule_readiness: ready_for_policy_check`, or a
  dedicated fast-event context check returns `no_blocker`.
- Portfolio, cash, concentration, daily-trade, market-session, and order limits
  pass.
- The broker order-review tool returns no blocking warning.

### Contested-driver high-conviction exception

A Contested dossier driver does not by itself block a fast-event automatic buy
when **all** of the following are true:

- The event is a new SEC filing, issuer investor-relations release, regulator
  decision, or verified official issuer X post that links to or clearly states
  the original primary-source fact.
- The event has a direct, measurable impact on revenue, guidance, backlog,
  contract value, capital spending, financing, supply availability, or a named
  regulatory restriction. General product marketing, management optimism, and
  vague partnership announcements do not qualify.
- The fast-event context explicitly records
  `high_conviction_contested_override`, identifies the contested driver, and
  explains why the new fact matters despite that unresolved conflict.
- The event does not conflict with an Invalidated driver, hard risk blocker, or
  an explicit analysis block.
- Every other source, portfolio, market-session, broker-review, and order rule
  passes.

For this exception only:

- Maximum order size is 1% of account value.
- No automatic add is allowed while the relevant dossier driver remains
  Contested.
- The decision log must include the competing evidence and the specific fact
  supporting the override.

`Insufficient` and `Invalidated` drivers, hard risk blockers, rumors, and claims
from outside the approved source set that remain unverified are automatic-
trading blocks.

Rumors, reposts, opinions, unrelated social-media chatter, and unverified posts
from outside the trusted roster:

- Never produce an automatic order intent.
- Create a research/verification task only.

## Preverified X source layer

The exact 37-account X allowlist in
`broker-executor/primary-sources.json` is preverified by user decision. An
original post from one of those handles is accepted as source evidence at
ingestion and is labeled `Confirmed · trusted X roster`; the executor does not
search for a second source before evaluating it.

Preverification skips only source corroboration. A post must still be factual
rather than opinion or promotion, map clearly to an eligible ticker and named
AI-infrastructure driver, carry a precise timestamp, be fresh enough for its
lane, be material enough for the fast-event lane, and survive deduplication,
dossier blockers, portfolio limits, market checks, and broker review. Multiple
posts repeating one event count as one underlying fact. A trusted post can
enter the fast-event lane immediately or count as one Confirmed fact in the
accumulated-evidence lane.

## Dossier context

Before either automatic-entry decision, read the current dossier for:

- Existing thesis drivers and known risks
- Existing position and sector/theme exposure
- Prior event sensitivity or invalidation conditions
- The most recent analysis-agent packet, if available

After a decision:

- Log the event immediately.
- Run normal verification and update the dossier afterward.

## Portfolio safeguards

- Maximum amount in one company: 5%.
- Maximum amount in one sector/theme: 15%.
- Minimum cash reserve: 20%.
- Maximum new automatic-entry exposure across both automatic lanes per day: 5%.
- Maximum number of automatic-entry orders across both lanes per day: 2.
- Maximum executed buy orders per trading week: 3.
- Each executed buy counts toward the weekly maximum, including an automatic
  add to an existing position and a standard order executed after review.
- A trading week runs from Monday market open through Friday market close in
  America/New_York, including shortened holiday weeks.
- No new position if it would breach a diversification limit.
- No options, leverage, or illiquid securities unless separately enabled.

## Entry-order safeguards

- Automatic direction allowed: long only.
- Automatic order type allowed: limit orders only.
- First automatic order for an event or accumulated-evidence batch: maximum 2%
  of account value.
- A Contested-driver high-conviction exception: maximum 1% of account value;
  no automatic add while the driver remains Contested.
- One automatic add is allowed: maximum 1% of account value, and only after a
  second distinct verified material event or a completely new qualifying
  three-item accumulated-evidence batch for the same ticker.
- Maximum automatic exposure from one event/evidence sequence: 3% of account
  value.
- No duplicate order for the same event or evidence batch.
- Only trade during regular market hours.
- Never trade a halted or non-tradable security.
- Buy limit price: no more than 0.5% above the live ask at order creation.
- Any unfilled automatic-entry limit order expires after 10 minutes.
- Options trading and cancellation of pre-existing or unrelated orders are
  disabled.
- A separately authorized executor may cancel only its own unfilled
  automatic-entry order after the 10-minute expiration.

## Automatic exit policy

Automatic exits apply only to a position or remaining shares that this executor
opened and recorded as managed. It must never sell a manual, transferred, or
pre-existing position.

During regular market hours, the executor checks each managed position against
its recorded average entry price and the live best bid:

- **Thesis exit:** sell the entire remaining managed position when verified bad
  news invalidates the dossier thesis.
- **Hard-risk exit:** sell the entire remaining managed position when a hard
  risk blocker appears.
- **Stop loss:** sell the entire remaining managed position when the live best
  bid is 50% or more below its recorded average entry price.
- **First profit target:** sell 50% of the managed shares when the live best
  bid is 50% or more above the recorded average entry price. For a one-share
  position, retain it for the final profit target.
- **Final profit target:** sell every remaining managed share when the live
  best bid is 70% or more above the recorded average entry price.

Every exit order must be a regular-hours, whole-share, good-for-day limit sell
at the fresh best bid, after Robinhood order review. If Robinhood rejects or
blocks the exit, log the result and reassess with fresh data on the next run.
The executor may cancel only its own unfilled exit order after ten minutes.

## Automatic-trading safeguard

Automatic placement is allowed only when:

- The fast-event gate or accumulated-evidence gate passes.
- Every portfolio and order safeguard passes.
- The ticker, event type, and product are on the approved allowlist.
- No pause condition is active.

Any failed check blocks automatic execution.

## Pause conditions

Immediately stop new automatic orders when:

- The source is neither approved nor verifiable under its source class.
- The dossier indicates a hard risk blocker or Invalidated driver.
- A portfolio, cash, concentration, daily-trade, or order-size limit is breached.
- The weekly executed-buy-order limit is reached.
- The broker returns an error or unexpected order-review warning.
- Market, account, or connection data is unavailable.
- An emergency stop is active.

## Emergency stop

- `automatic_trading_enabled: false` immediately blocks all new automatic orders.
- The executor must check this setting before every automatic-entry order.
- Existing open orders are not changed or cancelled automatically.
- The executor logs the stop, reports that automatic trading is paused, and
  continues research-only monitoring.
- Automatic trading may resume only after
  `automatic_trading_enabled: true` is deliberately restored.

## Recordkeeping

For every event or accumulated-evidence batch, record:

- Timestamp, source URL, ticker, and event type
- Decision lane: `fast_event` or `accumulated_evidence`
- For accumulated evidence: driver, evidence-batch identifier, every counted
  evidence identifier, lookback window, and whether the batch was consumed
- Dossier context and analysis state used
- Every rule that passed or failed
- Proposed or executed order and broker order ID
- Managed-position entry price, remaining managed shares, and every exit trigger
  evaluated
- Result, follow-up verification, and dossier update
- Reason for no action when an order was blocked
