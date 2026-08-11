---
name: technical-analysis
description: >-
  Produce a descriptive, research-gated technical-analysis packet from adjusted
  OHLCV data. Use when the user asks to assess daily or two-hour chart context,
  9/20 EMA crossovers, RSI, volume, wedges, falling wedges, rising wedges, or
  double bottoms for an existing research dossier. This skill never gives
  buy/sell/size/timing advice and cannot override the research assessment.
---

# Technical Analysis

Technical analysis is a **confidence enhancer**, not a source of conviction.
It is downstream of verified company research and never replaces it.

## Decision hierarchy

Apply these rules in this order:

1. Read the research state supplied by `analysis-agent`, or read the dossier
   first if no packet was supplied.
2. When research is `Weakening`, `Contested`, `Stale`, `Insufficient`, or has a
   material verified adverse development, set `research_gate` to
   `blocked_by_research`. Charts cannot change that result.
3. When research is fresh and `Strengthening`, charts may add the label
   `technical_confirmation` only when the technical packet is supportive.
4. When research is fresh and `Strengthening` but the technical packet is
   mixed, not supportive, or unavailable, keep the research result unchanged.
   Do not create a technical blocker or reduce policy readiness because of it.

The permitted summaries are therefore descriptive:

```text
research blocked; technicals cannot override it
research supported; technical confirmation present
research supported; no technical confirmation
research state unavailable; technical packet is descriptive only
```

Never convert any of these summaries into a recommendation, order intent,
entry, exit, target, stop, or position size.

## Market-data contract

Use a provider that supplies the following fields for the requested listed
security: timestamp, open, high, low, close, adjusted close, and volume.

The local calculation engine is
`node scripts/technical-analysis.mjs --input <ohlcv.json>`. Its input is a JSON
object containing `symbol`, data provenance fields, `researchGate`, and `daily`
and optional `twoHour` arrays of completed OHLCV bars. `researchGate` must be
`blocked_by_research`, `research_supported`, or `research_unknown`; it is passed
from `analysis-agent`, not inferred from price data. The engine will never emit
technical confirmation unless the gate is `research_supported`.

### Alpaca adapter

The built-in Alpaca adapter uses the Market Data API only; it has no trading or
brokerage calls. Set `ALPACA_API_KEY_ID` and `ALPACA_API_SECRET_KEY` in the
local shell environment, never in a committed file, then run:

```bash
node scripts/fetch-alpaca-ohlcv.mjs --symbol NVDA --research-gate research_supported
```

It requests `1Day` and `2Hour` bars with `adjustment=all` for prices and a
second `adjustment=raw` request for reported volume. The default `iex` feed is
single-exchange data, so the packet deliberately marks volume confirmation
inconclusive. Use `--feed sip` only when the Alpaca account is entitled to the
market-wide SIP feed.

- Use a documented, swappable provider adapter; preserve the provider name,
  symbol, exchange timezone, retrieval timestamp, adjustment method, and any
  missing bars in the result.
- Use split/dividend-adjusted close for EMA and RSI. Keep raw volume as reported
  by the provider and state if the provider adjusts historical volume for splits.
- Use only completed regular-session bars. Never calculate a signal from an
  in-progress daily or two-hour bar.
- Request at least 180 completed daily bars and 300 completed two-hour bars.
  Return `insufficient_data` for a timeframe that does not meet the requirement.
- If the provider cannot produce two-hour bars, return `unavailable`; do not
  synthesize them from an unspecified source or silently substitute another
  interval.

## Timeframe policy

Evaluate both timeframes when data is available.

- **Daily:** primary context. It establishes the broader chart state.
- **Two-hour:** secondary confirmation. It may corroborate the daily picture but
  never overrules research or makes a daily-negative research state acceptable.

Classify each timeframe as `supportive`, `mixed`, `not_supportive`, or
`insufficient_data` from the observations below. The combined technical state is
`supportive` only when the daily timeframe is supportive and the available
two-hour timeframe does not contradict it. Otherwise use `mixed`,
`not_supportive`, or `insufficient_data` honestly.

## Deterministic observations

Record the raw values and the rule result so another run can reproduce them.

### 9/20 EMA

- Calculate 9- and 20-period EMAs from adjusted closes.
- Report their current ordering, both slopes over the last five completed bars,
  and the most recent crossover direction/date.
- A bullish crossover is the 9 EMA moving from at-or-below the 20 EMA to above
  it; a bearish crossover is the reverse. A crossover is context, not a command.
- Treat no crossover in the lookback as `no_recent_crossover`, not as a failure.

### RSI and volume

- Calculate 14-period Wilder RSI from adjusted closes; report current RSI, its
  five-bar direction, and any price/RSI divergence found under the same pivot
  rules below.
- RSI measures price momentum. Volume is a separate confirmation check, not an
  input to RSI.
- Compare the latest completed bar's volume with its 20-period average and
  report relative volume. Describe whether price direction and volume agree,
  disagree, or are inconclusive. Do not invent a volume conclusion when volume
  is missing or unreliable.

### Wedges

Use pivot highs and lows confirmed by two completed bars on each side. Search the
most recent 20–80 bars only.

- A wedge candidate needs at least two descending or ascending pivot highs and
  two corresponding pivot lows, plus converging fitted trendlines.
- Label a **falling wedge** when both boundaries slope down and converge; label a
  **rising wedge** when both slope up and converge. If the slopes do not meet
  those definitions, report no wedge rather than forcing a pattern.
- Report `candidate`, `confirmed`, `invalidated`, or `not_present`. A candidate
  is confirmed only after a completed close beyond the relevant boundary with
  relative volume at least 1.2. Otherwise it remains a candidate.

### Double bottoms

Search the most recent 20–100 bars using the same confirmed pivots.

- Two troughs must be separated by 10–60 bars and lie within 3% of each other.
- The highest pivot between them is the neckline.
- Report `candidate` until a completed close is above the neckline with relative
  volume at least 1.2; then report `confirmed`. If price closes materially below
  the lower trough, report `invalidated`.
- A close more than 1% below the lower trough invalidates the candidate.
- Record trough dates/prices, neckline date/price, confirmation status, and the
  lookback window. The output is pattern context, never a trade instruction.

## Output packet

```markdown
## Technical Analysis
- Research gate: blocked_by_research / research_supported / research_unknown
- Technical state: supportive / mixed / not_supportive / insufficient_data
- Daily state:
- Two-hour state:
- Data: provider, retrieval time, adjustment method, completed bars used

### Daily
| Observation | Result | Evidence |
| --- | --- | --- |
| 9/20 EMA | bullish / bearish / neutral | current values, slopes, last cross |
| RSI(14) | rising / falling / neutral | current value, five-bar change, divergence |
| Volume | confirming / diverging / inconclusive | latest volume, 20-bar average, relative volume |
| Patterns | candidate / confirmed / invalidated / not present | pivots, bounds or neckline |

### Two-hour
Use the same table, or state `unavailable` / `insufficient_data`.

### Technical Developments
- Comparison baseline: prior technical packet date, or `no prior packet`
- New or changed EMA event: crossover direction/date, or `none`
- New or changed pattern: forming, confirmed, invalidated, or `none`
- Material RSI/volume development: confirmation, divergence, or `none`

Call an event **new** only when it occurred after the prior packet's as-of date
or changed status since that packet. Without a prior packet, describe current
observations as `detected this run`, not as new.

### Interpretation
- Technical confirmation: present / absent / unavailable
- Research-first result:
- Data or pattern limitations:
```

## Integration

`analysis-agent` owns the research gate and uses this packet as a descriptive
input. It may expose the values in `Action-Agent Inputs`, but no future action
agent may treat technical analysis as permission to override adverse verified
research.

## Verification

Run `node tests/technical-analysis.test.mjs` after changing the calculation
engine. The fixture suite covers EMA calculation, minimum-history handling,
supportive and non-supportive states, confirmed double bottoms and falling
wedges, and the rule that a blocked research gate suppresses technical
confirmation.
