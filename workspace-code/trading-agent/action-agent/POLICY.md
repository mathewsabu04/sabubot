# Trading Assistant Policy — Draft v1

## Status

- Policy evaluation: defined
- Broker execution: primary-source monitor configured; broker write path awaits
  end-to-end verification
- Automatic broker execution: enabled in the separately configured primary-source
  executor; its emergency-stop setting is `automatic_trading_enabled` in
  `broker-executor/primary-sources.json`

## Mode

- Standard dossier-based orders: review-only
- Fast-event orders: eligible for automatic execution only in a separately
  authorized broker executor
- Any broker execution may use only the Robinhood Agentic account

## Approved investment universe

- A ticker is eligible when it has an `active-dossier` page in `wiki/pages/`.
- The executor discovers this universe at the beginning of every monitoring run;
  adding an active dossier automatically makes that ticker eligible for policy
  evaluation.
- Eligibility is not permission to trade: the fast-event, portfolio, market
  session, and broker tradability checks must still pass.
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

## Fast-event gate

A fast-event order may be eligible without waiting for a normal dossier driver
to update only when every condition below passes:

- A dossier exists and is no more than 30 calendar days old.
- The observed event is no more than 15 minutes old.
- The source is an approved official company/investor-relations account, SEC
  filing, regulator, or approved newswire that identifies the original source.
- A news report without a primary source needs corroboration from a second,
  independent approved source.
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

`Insufficient` and `Invalidated` drivers, hard risk blockers, rumors, and
unverified claims remain automatic-trading blocks.

Unverified posts, rumors, reposts, opinions, or social-media chatter:

- Never produce an automatic order intent.
- Create a research/verification task only.

## Curated X discovery layer

The required 49-account X roster is a discovery layer. Its posts may identify a
possible material event for a dossier ticker and prompt immediate verification.
They are never automatic-order evidence by themselves. A discovered claim can
enter the fast-event path only after the executor finds and validates the
original approved primary source within the 15-minute event window. Otherwise,
it is logged for normal research and dossier updating.

## Dossier context

Before a fast-event decision, read the current dossier for:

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
- Maximum new fast-event exposure per day: 5%.
- Maximum number of fast-event orders per day: 2.
- Maximum executed buy orders per trading week: 3.
- Each executed buy counts toward the weekly maximum, including an automatic
  add to an existing position and a standard order executed after review.
- A trading week runs from Monday market open through Friday market close in
  America/New_York, including shortened holiday weeks.
- No new position if it would breach a diversification limit.
- No options, leverage, or illiquid securities unless separately enabled.

## Order safeguards

- Automatic direction allowed: long only.
- Automatic order type allowed: limit orders only.
- First automatic order for an event: maximum 2% of account value.
- A Contested-driver high-conviction exception: maximum 1% of account value;
  no automatic add while the driver remains Contested.
- One automatic add is allowed: maximum 1% of account value, and only after a
  second, distinct, verified material event for the same ticker.
- Maximum automatic exposure from one event sequence: 3% of account value.
- No duplicate order for the same event.
- Only trade during regular market hours.
- Never trade a halted or non-tradable security.
- Buy limit price: no more than 0.5% above the live ask at order creation.
- An unfilled fast-event limit order expires after 10 minutes.
- Automatic selling, options trading, and cancellation of pre-existing or
  unrelated orders are disabled.
- A separately authorized executor may cancel only its own unfilled fast-event
  order after the 10-minute expiration.

## Automatic-trading safeguard

Automatic placement is allowed only when:

- The fast-event gate passes.
- Every portfolio and order safeguard passes.
- The ticker, event type, and product are on the approved allowlist.
- No pause condition is active.

Any failed check blocks automatic execution.

## Pause conditions

Immediately stop new automatic orders when:

- The source cannot be verified.
- The dossier indicates a hard risk blocker or Invalidated driver.
- A portfolio, cash, concentration, daily-trade, or order-size limit is breached.
- The weekly executed-buy-order limit is reached.
- The broker returns an error or unexpected order-review warning.
- Market, account, or connection data is unavailable.
- An emergency stop is active.

## Emergency stop

- `automatic_trading_enabled: false` immediately blocks all new automatic orders.
- The executor must check this setting before every fast-event order.
- Existing open orders are not changed or cancelled automatically.
- The executor logs the stop, reports that automatic trading is paused, and
  continues research-only monitoring.
- Automatic trading may resume only after
  `automatic_trading_enabled: true` is deliberately restored.

## Recordkeeping

For every event, record:

- Timestamp, source URL, ticker, and event type
- Dossier context and analysis state used
- Every rule that passed or failed
- Proposed or executed order and broker order ID
- Result, follow-up verification, and dossier update
- Reason for no action when an order was blocked
