---
name: setup-snapshot
description: >-
  Create or refresh a versioned, research-only setup snapshot for an existing
  company dossier only when explicitly requested. This workflow is paused by
  default as of 2026-08-02; the normal trading-agent flow is Twitter scrape →
  Dossier Feed export → dossier update. It never issues a buy, sell, sizing, or
  timing instruction.
---

# Stock Setup Snapshot

**Paused by default (2026-08-02).** Do not run this skill as part of a normal
Twitter scrape or company dossier update. Use it only when Mathew explicitly
asks for historical setup records, outcome analysis, or a snapshot refresh.

Turn an existing conviction dossier into a small, repeatable historical dataset.
The snapshot answers a narrower question than the dossier: **what was known,
what did the market expect, and how was the stock behaving on this date?** It
does not answer whether anyone should trade.

One row is one ticker at one as-of date. The old default cadence was weekly plus
material events; that cadence is now inactive. Create snapshots only for
companies that already have an active dossier and only after a direct request.

## Guardrails

- **Research, never advice.** Do not use the words `buy`, `sell`, `entry`,
  `target`, `setup`, `opportunity`, or `underpriced` as a recommendation. A
  snapshot is an observation record, not a trading instruction.
- **No composite score in v1.** Record the component evidence. A score can
  hide weak inputs and cannot be trusted until historical outcomes validate it.
- **Freeze the row.** Never revise a snapshot's fields after its as-of date
  except to correct a transcription error. New information belongs in a new row.
- **Separate known from learned later.** Forward returns and outcome notes are
  filled only after their measurement windows finish; they must not affect the
  contemporaneous fields.
- **Show missingness.** Write `unavailable` when a field cannot be sourced.
  Do not silently substitute a different measure or call it neutral.
- **Use sources appropriate to the field.** Company filings own fundamentals; the
  Indicator Panel may be referenced only if it has been explicitly refreshed.
  A licensed market-data source owns prices and valuation; a documented
  consensus source owns estimates. A post may discover a number but cannot be
  the sole source for a decision-relevant field.

## Record location

Create one durable page per covered ticker at
`wiki/pages/<Company> (<TICKER>) Setup Snapshots.md`, using the table in
`TEMPLATE.md`. Link it from the dossier and `wiki/index.md`, and append the
create/update event to `wiki/log.md`. Until a market-data provider is selected,
the template is the contract and all unavailable fields remain explicit.

## Snapshot fields

### Thesis evidence

- **Driver read:** one concise status per dossier driver, copied from the
  current dossier. This is not a new judgment.
- **Evidence trend:** `broadening` / `narrowing` / `mixed` / `unchanged` based
  on the last completed company-research run. State the number of independent
  confirmed or reported datapoints in the Notes field.
- **Panel trend:** if the Indicator Panel was explicitly refreshed for this
  request, copy the relevant trend labels and whether a pre-committed threshold
  was breached. Otherwise write `not refreshed`.
- **Evidence freshness:** days since the newest driver-moving primary or
  reputable secondary datapoint. This prevents an old thesis from looking
  current.

### Expectations and valuation

- **Forward estimate revision, 30d and 90d:** percentage change in the
  consensus forward revenue and EPS estimates, with fiscal period and source.
- **Expectation delta:** `positive` / `flat` / `negative` / `unavailable`,
  based on whether the latest reported result or guide beat, met, or missed the
  applicable consensus or company guidance.
- **Forward valuation:** the chosen forward P/E or EV/revenue multiple,
  labelled with the period and source.
- **Valuation percentile:** the same multiple's percentile versus the ticker's
  own trailing five-year history, when sufficient history exists. Do not mix
  peer and historical percentiles in one field.

### Market behavior

- **Relative strength, 20d and 60d:** ticker total return minus the chosen
  benchmark total return. The default benchmark for NVDA and AMD is SOXX; keep
  the benchmark fixed throughout the history.
- **Trend regime:** position of the close versus the 20-, 60-, and 200-day
  moving averages, expressed as a factual label such as `above all three`.
- **Realized volatility, 20d:** annualized daily-return volatility from the
  same price source.
- **Maximum drawdown from 52-week high:** close-to-peak percentage, dated.

### Event and outcome fields

- **Next known catalyst:** event type and date, such as earnings, investor day,
  or a scheduled policy decision. Use `none known` rather than inventing one.
- **Risk / invalidation state:** `none`, `watch`, or `breached`, with the
  named pre-committed dossier threshold or open question.
- **Forward outcomes:** raw and benchmark-relative total returns after 5, 20,
  60, and 120 trading days. Leave blank until each window completes.
- **Outcome notes:** only factual explanations of a material corporate event;
  do not retrofit the thesis to the return.

## Workflow

1. Read the ticker's current dossier. If Mathew also requested a panel refresh,
   read the Indicator Panel and copy trend labels, threshold state, and links;
   otherwise mark panel fields `not refreshed`. Do not re-score them.
2. Determine the `as-of` timestamp. For a requested dated row, use that day's US
   market close. For an event row, use the first regular-session close after the
   event.
3. Collect expectations, valuation, and price data from the selected sources.
   Record their exact as-of dates, fiscal period, benchmark, and any unavailable
   value in Notes.
4. Append the row to the ticker's snapshot page. Do not overwrite prior rows.
5. On each later refresh, complete only outcome windows that have matured and
   leave the contemporaneous fields frozen.
6. In the run report, state the new row count, source coverage, missing fields,
   and matured outcome windows. Report observations only.

## Validation before analysis

Do not infer a pattern from a handful of snapshots. Before evaluating any
combination of fields, require:

- a fixed field definition and benchmark across the sample;
- at least 20 event or weekly observations for an exploratory review, and a
  materially larger sample before relying on it;
- comparisons against the same ticker's baseline and benchmark return; and
- explicit review of losing and invalidated observations, not only examples that
  worked.

The first analysis goal is descriptive: identify whether combinations of
fundamental trend, estimate revisions, and relative strength were followed by
different forward outcomes. It is not a live trading rule.
