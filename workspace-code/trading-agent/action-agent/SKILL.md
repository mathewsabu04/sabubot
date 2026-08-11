---
name: action-agent
description: >-
  Apply an explicit, conservative policy to persisted Action-Agent Inputs and
  execute eligible orders against Alpaca's paper-trading API only. Use when the
  user asks to review paper-trading order intents, run the action agent, or
  execute paper trades from the research and analysis pipeline.
---

# Action Agent

The action agent is the sole policy and broker boundary. It consumes the
structured `Action-Agent Inputs` emitted by `analysis-agent`, applies a
versioned policy, records every decision, and may submit orders **only** to an
Alpaca paper account. It is deliberately conservative: a missing, stale,
contested, or research-blocked packet produces `NO_ACTION`, not an inferred
trade.

## Paper-only broker contract

- Read credentials only from the local ignored `.env` file or process
  environment: `ALPACA_API_KEY_ID` and `ALPACA_API_SECRET_KEY`.
- Use `https://paper-api.alpaca.markets` exclusively. Refuse any live endpoint;
  Alpaca's account response does not consistently include a `paper` field, so
  the paper endpoint is the authoritative environment check (and an explicit
  `paper: false` response is refused).
- Inspect account status, buying power, cash, and open positions before order
  evaluation. Refuse to trade a blocked or inactive account. The agent itself
  never emits a short order, regardless of broker account capability.
- Submit only day market orders for whole shares. Never use margin, options,
  short sales, extended-hours orders, bracket orders, or leverage.
- Use a deterministic `client_order_id` and check it first, so rerunning an
  unchanged packet cannot duplicate an order.
- Never print credentials. Persist a redacted decision/audit report under
  `outputs/action-agent/` after every evaluated run.

## Default policy

`policy.default.json` is versioned and machine-readable. Until Mathew changes
it, apply these rules:

1. Enter a long position only when `rule_readiness` is
   `ready_for_policy_check`, `research_gate` is `research_supported`,
   `overall_state` is `Strengthening`, `invalidation_breached` is `false`, the
   packet is at most five calendar days old, and technical confirmation is
   present.
2. A blocked, contested, stale, missing, or unconfirmed packet is `NO_ACTION`.
   Technicals never overrule the research gate.
3. Close an existing long position only when that ticker's packet says
   `invalidation_breached: true`. A merely contested packet does not trigger a
   forced exit.
4. Size new entries to the lesser of 10% of account equity and available cash
   above a 25% equity reserve, rounded down to whole shares at the latest
   Alpaca price. If it rounds to zero, produce `NO_ACTION`.

The policy is intentionally long-only. Modifying the policy is a material
trading-risk decision and requires Mathew's explicit direction.

## Workflow

1. Read all current `../../wiki/pages/* Analysis.md` packets.
2. Run a dry evaluation first:

   ```bash
   node scripts/action-agent.mjs --dry-run
   ```

3. Review the report's account snapshot, packet statuses, policy reasons, and
   generated order intents. No orders are placed in dry-run mode.
4. Only after the user explicitly requests execution for the shown intent, run:

   ```bash
   node scripts/action-agent.mjs --execute
   ```

`--execute` is an intentional second step even for paper trading. It remains
safe to run repeatedly because a matching `client_order_id` is idempotent.
An explicit project `/run` is execution authorization for the selected run
scope; it invokes this command with `--execute --symbols <run tickers>` after
fresh analysis packets have been written.

## Execution accounting

Every audit report preserves both all policy decisions and the broker's actual
`order_results`. A result includes shares, status, and broker fill price when
available. For completed sells, it records realized P/L as `(fill price −
average entry price) × filled shares`, before fees. A buy has no profit at the
moment it opens; later runs carry Alpaca's current unrealized P/L for each open
position. Pending or unfilled orders are labeled honestly and never presented
as completed trades.

## Result labels

- `NO_ACTION`: policy did not authorize an order; include the exact blocker.
- `BUY`: a new long entry is eligible and sized within account limits.
- `SELL`: an existing long position has a documented invalidation breach and
  will be closed.
- `SKIPPED_DUPLICATE`: the same policy decision has already submitted an order.
- `REJECTED`: account or broker safety checks refused the operation.

The final read must state the current policy version, account mode, evaluated
packets, intent(s), submitted order IDs (if any), and the audit-report path.
