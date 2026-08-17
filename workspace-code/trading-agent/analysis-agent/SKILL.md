---
name: analysis-agent
description: >-
  Analyze existing trading research dossiers, evidence ledgers, Dossier Feed
  rows, and related wiki pages into research-only judgment reports. Use when the
  user asks to analyze a ticker/company, compare dossier evidence, assess driver
  strength or weakness, audit contradictions/blind spots, prepare inputs for a
  future action agent, or explain whether evidence supports review, caution, or
  no action. This skill does not give buy/sell/size/timing advice and does not
  execute trades.
---

# Analysis Agent

Turn verified research into a disciplined decision-support packet. This skill is
downstream of `twitter-research` and `company-research`: it does not try to
discover every new datapoint. It reads the existing dossier, evidence ledger,
and the `Dossier Feed` sheet, checks whether the record is strong, stale,
contested, or incomplete, and emits the structured inputs a later policy/action
agent can evaluate.

The central question is: **what does the evidence now support, what does it not
support, and what would need to be true before an action rule should fire?**

## Guardrails

- **Research, never advice.** Do not say `buy`, `sell`, `short`, `trim`, `add`,
  `enter`, `exit`, `target`, `stop`, `underpriced`, or `opportunity` as a
  recommendation. If a final trade label is needed, state that it belongs in the
  future policy/action agent after applying Mathew-authored rules.
- **Separate analysis from authorization.** The analysis agent may emit
  `Action-Agent Inputs`, `Rule Readiness`, and `Blocking Conditions`. It may not
  authorize or execute an order.
- **Use only earned evidence.** Treat the dossier ledger, verified Dossier Feed
  rows, primary sources, reputable secondary sources, and original factual posts
  labeled `Confirmed · trusted X roster` as evidence. Sheet rows with blank
  Confidence are unverified candidate evidence; summarize them in the feed
  read, but do not let them move a driver.
- **No composite conviction score in v1.** Scores can hide weak inputs. Use
  named statuses and plain-language rationale until Mathew defines a validated
  policy rulebook.
- **Honor nulls.** "No driver moved," "evidence stale," and "insufficient data"
  are useful findings. Do not force a decisive read to satisfy the prompt.
- **Price context is descriptive.** Discuss whether price action is already
  reflected, not yet reflected, or contradictory. Do not turn divergence into a
  trade instruction.

## Inputs

Read in this order:

1. `../../wiki/index.md` to find the ticker page and related ecosystem pages.
2. `../../wiki/pages/<Company> (TICKER).md` for the current conviction read,
   thesis drivers, evidence ledger, open questions, and catalyst calendar.
3. The `Dossier Feed` tab of the First Squawk Live Log Google Sheet on every
   run. Read it cheaply through the gviz `out:html` endpoint using workbook id
   `1jOW1btYVU5zSLTv8-1OnWbm4JH9jh7hyMBlzgys5KQ8` and gid `1605881251`.
4. `../../wiki/pages/AI Infrastructure Value Chain.md` or other linked ecosystem
   pages only when the ticker's drivers depend on value-chain context.
5. WebSearch/WebFetch only for narrow verification of a specific stale,
   contested, or missing datapoint. Do not turn an analysis run into a full
   company-research run unless the user explicitly asks.

`Dossier Feed` schema: `Logged At | Post Age | Post ID | Headline | Type |
Driver | Views | Link | Comments | Source | Confidence | Price Context |
Metric ID`. For a ticker analysis, include rows whose `Driver` starts with the
ticker or `Both`, plus any row whose headline/comments clearly references the
ticker. Treat duplicate post IDs as one row.

## Output Shape

Lead with the analysis read, then show the evidence behind it. Keep full tables
in the wiki when updating durable artifacts; chat gets the concise decision
packet.

Use this structure:

```markdown
## Analysis Read
- Overall evidence state: Strengthening / Weakening / Stable / Contested / Stale / Insufficient
- Highest-signal change:
- Main contradiction:
- Main missing datapoint:
- Next catalyst or check:

## Driver Table
| Driver | Status | Evidence freshness | Confidence mix | Price context | Blocking issue |
| --- | --- | --- | --- | --- | --- |

## Latest Feed Read
- Relevant sheet rows reviewed:
- Verified rows not yet reflected in dossier:
- Unverified candidate rows:
- Duplicates or stale rows ignored:
- Feed-driven changes to watch:

## Evidence Quality
- Confirmed:
- Reported:
- Rumor / aged-out rumor:
- Contested:
- Stale:

## Contradictions And Blind Spots
- Evidence contradicting the thesis:
- Price action contradicting the evidence:
- Drivers with thin or stale support:
- Unmapped value-chain dependencies:

## Action-Agent Inputs
| Field | Value |
| --- | --- |
| ticker | <TICKER> |
| as_of | YYYY-MM-DD |
| overall_state | <state> |
| strongest_driver | <driver> |
| weakest_driver | <driver> |
| invalidation_breached | true/false/unknown |
| confidence_confirmed_count | <n> |
| confidence_reported_count | <n> |
| contested_count | <n> |
| stale_driver_count | <n> |
| relevant_feed_rows_reviewed | <n> |
| verified_unpromoted_feed_rows | <n> |
| unverified_candidate_feed_rows | <n> |
| strengthening_driver | <driver or none> |
| qualifying_evidence_lookback_days | 7 |
| distinct_confirmed_facts_for_strengthening_driver | <n> |
| qualifying_evidence_ids | <comma-separated ids or none> |
| evidence_batch_id | <deterministic id or none> |
| accumulated_evidence_readiness | ready / below_threshold / duplicate_or_consumed / blocked |
| price_context | already_reflected / not_yet_reflected / contradicted / mixed / unavailable |
| rule_readiness | ready_for_policy_check / blocked_by_missing_data / blocked_by_contested_evidence / blocked_by_stale_evidence / blocked_by_unverified_feed |
```

For `rule_readiness`, use:

- `ready_for_policy_check` when the dossier has fresh, driver-relevant evidence
  and no analysis blocker remains.
- `blocked_by_missing_data` when a key driver lacks a measurable datapoint.
- `blocked_by_contested_evidence` when a driver-moving claim has credible
  sources on both sides or rests on a rumor.
- `blocked_by_stale_evidence` when one or more key drivers have no fresh
  decision-relevant evidence.
- `blocked_by_unverified_feed` when relevant sheet rows could move a driver but
  have blank Confidence or only Rumor confidence.

## Workflow

1. **Load the dossier.** Identify current driver statuses, newest ledger date,
   open questions, catalyst calendar, and any pre-committed invalidation
   thresholds.
2. **Load and filter the Dossier Feed.** Pull the sheet every run, filter to the
   ticker and `Both` rows, de-duplicate by Post ID, and separate rows into:
   already reflected in the dossier, verified but not yet reflected, unverified
   candidates, Rumor/Contested rows, and irrelevant/stale rows.
3. **Check evidence freshness.** For each driver, record days since the newest
   Confirmed or Reported driver-relevant datapoint. Mark drivers stale when the
   age makes the read unreliable for the user's stated horizon; if no horizon is
   stated, explain the age rather than inventing a threshold.
4. **Audit confidence.** Count Confirmed, Reported, Rumor, Contested, stale, and
   blank-Confidence items across the dossier and relevant sheet rows. Rumors and
   blank-Confidence rows never move a driver alone.
5. **Find contradictions.** Look for datapoints that weaken the thesis, denials
   that imply an underlying report, number drift, load-bearing omissions, and
   price action that conflicts with the evidence state.
6. **Assess driver movement.** Mark each driver Strengthening, Weakening,
   Stable, Contested, Stale, or Insufficient. Explain whether the read is based
   on durable dossier evidence, verified sheet rows, or both.
7. **Evaluate accumulated evidence.** For each Strengthening driver, group
   Confirmed items from the last seven calendar days by underlying fact. Count
   reposts, syndication, and repeated coverage of one fact once. Exclude items
   already consumed by an order or fast-event intent. Emit the qualifying
   evidence IDs and a deterministic batch ID only when at least three distinct
   facts remain. This is a policy input, not an order recommendation.
8. **Prepare action-agent inputs.** Translate the analysis into explicit fields
   that a policy/action agent can consume. Do not emit a final trade command.
9. **Recommend research follow-ups.** List only the checks that would remove a
   blocker or materially change a driver. Avoid generic "keep monitoring."

## Durable Updates

When the user asks to persist the analysis, create or update:

`../../wiki/pages/<Company> (TICKER) Analysis.md`

Use frontmatter tags:

```markdown
---
tags: [research, analysis-agent, <ticker>]
created: YYYY-MM-DD
updated: YYYY-MM-DD
---
```

The analysis page should link to the dossier and contain:

- latest analysis read
- driver table
- latest feed read
- contradiction log
- action-agent inputs
- open research follow-ups

Update `../../wiki/index.md` and append to `../../wiki/log.md` using the wiki
workflow when a durable page is created or materially changed.

## Relationship To Future Action Agent

The action agent owns final labels such as `BUY`, `SELL`, `HOLD`, or
`NO_ACTION`, order sizing, broker interaction, and execution. It must apply
Mathew-authored rules and portfolio constraints to the `Action-Agent Inputs`.

Good boundary:

```text
Analysis agent: demand driver strengthened; supply risk contested; rule readiness blocked_by_contested_evidence.
Action agent: no order intent because Rule AI-01 requires no contested driver-moving evidence.
```

Bad boundary:

```text
Analysis agent: buy the stock because demand strengthened.
```

If asked to cross this boundary, refuse the trade recommendation and provide the
action-agent input packet instead.
