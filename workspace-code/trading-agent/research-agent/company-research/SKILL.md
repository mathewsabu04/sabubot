---
name: company-research
description: >-
  Build and maintain a conviction dossier on a company the user trades or is
  considering trading (e.g. NVDA) — a persistent thesis with named drivers, an
  evidence ledger of dated/sourced datapoints from the company AND its
  surrounding ecosystem, and a per-run delta report of which drivers
  strengthened or weakened. Use this when the user wants to "build conviction",
  "deep-dive", "research", or "update the dossier" on a specific ticker/company,
  or asks what changed for a name they follow. This is the company-centric
  complement to the twitter-research feed monitor: that skill captures the flow,
  this one turns evidence into an updated thesis. Research only — it never gives
  buy/sell/size/timing advice.
---

# Company Conviction Dossier

Turn research into conviction the user can act on. In the simplified 2026-08-02
workflow, this skill starts from verified X/Twitter flow plus targeted web
checks and asks: **did anything change the thesis enough that Mathew should pay
attention?** The failure mode this skill exists to fix: headline feeds produce
*coverage* ("here's what happened in tech") but no *position* ("here's what the
evidence says about the 5 questions that decide this stock"). Conviction comes
from the opposite shape of work:

- **A small set of thesis drivers** — 4–6 falsifiable questions that actually
  determine the stock's direction over the user's horizon.
- **An evidence ledger** — dated, sourced, quantitative datapoints, each tagged
  to a driver with a direction (confirms / contradicts / neutral).
- **A delta report** — each run leads with *what changed since last time* and
  which drivers moved, not with a pile of news.

The unit of work is a **datapoint scored against a driver**, never a headline.
"Oracle signs cloud deal" is noise. "MSFT guided FY26 capex to $X B, up Y% YoY
(earnings call, date)" is evidence for the demand driver.

## Guardrails (same spirit as twitter-research)

- **Research, never advice.** Report what the evidence says about each driver —
  direction, magnitude, sourcing. Never tell the user what to buy/sell, how
  much, or when. "The demand driver strengthened this quarter: capex guides
  rose at 3 of 4 hyperscalers" is research; "so buy it" is not. If pushed,
  say plainly you can't give investment advice.
- **Date and source everything.** Every datapoint carries an as-of date and a
  source. Undated evidence rots silently and poisons the ledger.
- **Label confidence.** `Confirmed` (primary source / company statement) >
  `Reported` (reputable outlet) > `Rumor`. Never let a rumor move a driver's
  status on its own — log it, flag it, wait for confirmation. The label is
  earned by an actual verification attempt (see "Verification gate"), not
  assigned by how credible the claim feels.
- **Evidence is not an edge by itself.** A datapoint the market has already
  priced tells you the thesis is intact, not that anything is mispriced. Record
  price context so the ledger can tell the two apart — and describe the gap
  without ever implying what to do about it.
- **Honest nulls.** "No driver moved this run" is a valid and useful result.
  Never manufacture movement to justify the run.
- **Panel work is optional.** The Indicator Panel is no longer a mandatory part
  of every dossier run. Use it only when Mathew asks for a panel refresh or when
  a feed item directly points to a panel metric that needs primary-source
  confirmation.

## The dossier model

A dossier for ticker XYZ consists of:

1. **Thesis drivers.** 4–6 questions, each phrased so evidence can push it in a
   direction. Good driver: "Will hyperscaler AI capex keep growing through
   FY27?" Bad driver: "Is AI big?" Each driver has a current status:
   **Strengthening / Weakening / Stable / Contested** — plus a one-line "what
   would change my mind" (the disconfirming evidence to watch for).
2. **Value-chain map.** The companies/metrics *around* the name that lead or
   confirm each driver — upstream suppliers, demand-side customers,
   competitors, complements, and policy. This is what makes the research
   company-centric rather than ticker-centric: half the best NVDA evidence
   is in TSMC, SK Hynix, and MSFT numbers, not NVDA's.
3. **Evidence ledger.** A table of datapoints: `Date | Datapoint (with the
   number) | Source | Driver | Direction | Confidence | Price Context`.
   `Price Context` (added 2026-07-21) records what the market did with the
   datapoint — see "Price context" below. Append-only in spirit —
   when new evidence supersedes old (a guide raised, a rumor confirmed or
   killed), reconcile per the wiki conventions: note what changed, don't leave
   stale and new claims coexisting.
4. **Conviction read.** A short synthesis at the top of the page: per-driver
   status, what changed most recently, and the 1–3 open questions / upcoming
   catalysts (earnings dates, policy decisions, product ramps) that will next
   move the ledger.

## Where it lives

Dossiers live in the **wiki** (`wiki/pages/`), following `wiki/CLAUDE.md`
conventions (frontmatter with tags + created/updated, Obsidian `[[wikilinks]]`,
update `index.md` and append to `log.md` on every run):

- `pages/<Company> (TICKER).md` — the dossier itself: conviction read, thesis
  drivers, evidence ledger, catalyst calendar.
- Shared ecosystem pages (e.g. `pages/AI Infrastructure Value Chain.md`) hold
  the value-chain map when several dossiers would share it; link from the
  dossier rather than duplicating.

The wiki, not the chat, is the source of truth — chat reports are deltas
against it.

## Running an update

1. **Read the existing dossier first** (and `index.md`). Know the current driver
   statuses, the newest ledger date, and the open questions so the run hunts for
   *changes*, not a re-derivation.
2. **Start with the Dossier Feed / X scrape.** Pull the newest driver-relevant
   rows from the standing roster, or run `twitter-research` first if the feed has
   not been scraped yet. Original factual posts from the approved 37-account
   roster arrive preverified; other feed items must earn verification before
   becoming dossier evidence.
3. **Run a targeted web sweep.** Search for primary or high-quality secondary
   sources behind the feed claims, plus one deliberate disconfirming sweep for
   bearish/off-thesis evidence and candidate tickers the roster may miss.
4. **Fan out the gathering only when useful.** Spawn 1–3
   `general-purpose` subagents (model: `sonnet` for structured gathering;
   `opus` if the run needs judgment-heavy synthesis), splitting along the
   value-chain map (e.g. supply side vs. demand/competition/policy). The
   subagent prompt must include: today's date and an instruction that training
   data is stale so every datapoint must come from WebSearch/WebFetch; the
   driver list to tag against; the output table format
   (`Datapoint-with-number | As-of date | Source+URL | Driver | Direction |
   Confidence`); "numbers and dates mandatory, skip what you can't quantify";
   source ranking (primary > reputable outlet > rumor, labeled — and the label
   must reflect the source they actually found, never how credible the claim
   sounds); an instruction to report single-sourced claims *as* single-sourced
   rather than dropping or upgrading them; and the no-advice guardrail. Run them
   in parallel in the background and do other work (or synthesis prep) while
   they run.
5. **Filter hard.** Keep only datapoints that are (a) new relative to the
   ledger, (b) quantitative or verifiably factual, and (c) attributable to a
   driver. Drop vibes, unattributable "analysts say", and anything already
   logged.
6. **Apply the source-confidence gate.** An original factual post from one of
   the exact 37 preverified X handles earns
   `Confirmed · trusted X roster` at ingestion and needs no second-source
   search. Every other surviving datapoint that could move a driver gets an
   explicit verification attempt and an earned Confidence label before it is
   scored — see "Verification gate" below. Nothing enters the ledger without a
   source-derived label.
7. **Add price context.** For each Confirmed/Reported survivor, fetch the
   affected ticker's reaction and fill the `Price Context` column — see
   "Price context" below.
8. **Score and reconcile.** Append survivors to the ledger; update each
   driver's status only when the evidence justifies it, and say *why* in the
   conviction read. Update the catalyst calendar (next earnings dates, policy
   deadlines, product milestones).
9. **Reconcile the ecosystem map.** Tally names that showed up in this run's
   verified evidence but sit on no layer of `pages/AI Infrastructure Value
   Chain.md`, and check mapped names that have gone quiet. Propose additions
   and dormancy flags in the run report — never edit the layers yourself. See
   "Ecosystem map maintenance" below.
10. **Refresh optional surfaces only when asked.** Do not refresh the Indicator
   Panel as part of the default run. If Mathew asks for it, do it after the
   dossier is settled so it copies the verified state rather than shaping it.
11. **Report the delta in chat.** Lead with driver movement and the highest
   signal verified datapoints, then open questions, price-context gaps, and any
   **map proposals or dormancy flags** from step 9. Include the **confidence
   split** for the batch and call out any datapoint whose price context came back
   *not yet reflected* or *contradicted*. Keep the full tables in the wiki and
   the sheet; chat gets the read.
12. **Close the books:** update `index.md`, append a `## [YYYY-MM-DD] ingest |
    <Ticker> dossier update` entry to `log.md`.

## Verification gate (added 2026-07-21)

**Preverified-X exception (updated 2026-08-16):** the exact 37 handles in
`broker-executor/primary-sources.json` bypass this corroboration procedure for
their own original factual posts. Label them
`Confirmed · trusted X roster`. This does not rescue reposts, opinions,
promotions, ticker-irrelevant posts, or duplicate coverage of one event.

The datapoints most likely to change a decision — deal sizes, order cuts,
product defects, share losses, guidance changes — are the ones most likely to be
single-sourced and wrong. So the exciting ones get *more* scrutiny, not less.

**Triggers the gate:** anything that would move a driver's status or a stock.
Routine, already-public numbers don't need it.

**Procedure:** WebSearch the specific claim; WebFetch the IR page or filing when
one plausibly exists. Then assign Confidence:

- **Confirmed** — company statement, filing, official notice, on-record exec
  quote. May move a driver on its own.
- **Reported** — a reputable outlet carries it without company confirmation.
  Half weight; the ledger entry must say it's unconfirmed.
- **Rumor** — the original post/outlet is the only trace, or every other hit is
  recycling it. **Never moves a driver alone, no matter how plausible.** Log it
  under open questions.
- **Contested** — credible sources on *both* sides (reputable report + on-record
  company denial). Not the same as Rumor or Reported. Moves nothing; becomes a
  watch item with a named tiebreaker (next earnings call, ship date, teardown).
  Never resolve it by picking the more interesting side. This maps cleanly onto
  the driver status of the same name.

**The framing check (added 2026-07-21).** The first full run of this gate over
48 feed rows found that fabrication was *not* the main problem — 28 of 48 were
Confirmed. What the gate actually caught was true-but-misleading framing, so
run these three checks on every datapoint before scoring it:

1. **Denial standing in for the news.** If the datapoint is a company denying a
   report, the *report* is also a datapoint — find it, log both, label the pair
   `Contested`. The highest-value item in that run was logged only as TSMC
   saying a tungsten-supply story had "no impact"; the actual event (two
   Japanese suppliers permanently ceasing WF6 production, with 3nm/2nm exposure
   into 2027) never reached the ledger. A ledger of reassurances understates
   risk while looking calm.
2. **Number drift.** Check the claimed figure against the source's figure. A
   "$50B valuation" that is really an August *target* against a round closing
   at $31.5B is not the same datapoint. Log the source's number and note the
   discrepancy.
3. **Load-bearing omissions.** Note what was left out that changes the read
   (e.g. layoffs in a division whose revenue grew 22% YoY).

These don't make a datapoint false. They make it weaker than it looks — which
has the same effect on a thesis and is far harder to notice.

**Aging rule.** A Rumor with no second independent source after ~2 weeks is
restamped `Rumor · aged out` on the next run. That's a finding, not a gap —
report it. Report negative verification results too: "no company statement and
no tier-1 outlet carries the $X B figure — stays Rumor" is a useful ledger row.
Skipping the note reads as tacit endorsement.

## Price context (added 2026-07-21)

The dossier answers "is the thesis intact?" but not "does the market already
believe it?" — and a fully-priced thesis and a mispriced one look identical in a
ledger without this column.

For each Confirmed/Reported datapoint, record the affected ticker's move around
the datapoint's date plus its ~1-month trend (approximate is fine, label it as
such). Write one clause in one of three shapes:

- **Already reflected** — `SKH +38% 3mo, at record high — reaction already in`
- **Not yet reflected** — `AMD ~flat 1mo despite 3 supportive supply datapoints`
- **Contradicted** — `NVDA -6% on the week despite Confirmed demand datapoint`

Write `price context unavailable` rather than guessing — a blank field silently
reads as "checked and fine" when it means "nobody looked."

In the conviction read, note where driver status and price have diverged. State
it as an observation about evidence vs. price and stop there. **Never** write
"underpriced", "opportunity", "setup", "entry", or any phrasing that functions
as a recommendation — a divergence is a question to investigate, not a signal,
and the buy/sell/size/timing call is never yours to make.

## Optional leading-indicator panel (added 2026-07-21; paused by default 2026-08-02)

The Indicator Panel is retained as a reference surface, but it is no longer part
of the default dossier workflow. Refresh it only when Mathew explicitly asks, or
when a feed item reports a panel-tracked metric and the primary source needs to
be checked before promoting the item into the dossier.

The evidence ledger is event-driven: it fills up when something is announced.
That makes it **lagging** — by the time a result is a headline, it is in the
price. The panel is the opposite shape of instrument: a **fixed, small set of
recurring numbers**, tracked on their publication cadence, so a trend is visible
before the earnings call confirms it.

The distinction that matters: *the ledger records what happened; the panel
records what is happening.* A dossier with only a ledger will always be
explaining the last move rather than anticipating the next one.

**Where it lives:** the **"Indicator Panel"** tab of the First Squawk Live Log
workbook, alongside `Dossier Feed` (`Sheet1` is a retired archive — see
"Retired: the squawk feed" in [[twitter-research]]). Long format — one
row per metric per observation, appended over time. Wide format (dates as
columns) reads nicely and breaks the moment two metrics have different
cadences.

### Schema (18 columns)

`Metric ID | Metric | Driver | Entity | Period | Value | Unit | YoY % | Seq % |
vs Expectation | Trend | Threshold | Source | URL | As-of | Cadence | Next
Release | Notes`

Four columns carry the weight:

- **Metric ID** — a stable slug (`TSMC-REV-M`, `KR-SEMI-EXP`, `MSFT-CAPEX-Q`).
  It is what lets the same metric be recognised across runs, and what the
  twitter-research feed tags against so the two artifacts reconcile instead of
  drifting.
- **vs Expectation** — `beat` / `in-line` / `miss` against consensus or against
  the company's own prior guide, with the comparison number in Notes. **This is
  the column that separates news from surprise.** A record quarter that landed
  exactly on guidance is not evidence of anything changing. Blank means nobody
  checked — never treat it as "in-line".
- **Trend** — direction across the last 3 observations of that Metric ID
  (`accelerating` / `decelerating` / `flat` / `n/a — <3 obs`). This is the
  entire reason for long format. One print is an anecdote; three is a slope.
- **Threshold** — the pre-committed level at which this metric would weaken its
  driver, written *before* the next reading lands. Empty until set. Once set,
  never revise it in the same run that breaches it — that is how a falsification
  test quietly becomes a rationalisation.

### Roster governance — the agent proposes, Mathew disposes (rule set 2026-07-22)

**Never add, drop, repoint or rename a panel metric on your own initiative.**
The roster is human-curated. You may *propose*; only Mathew approves.

This is not ceremony, it is what makes the panel able to falsify anything. A
pre-committed threshold is only binding if the metric it sits on is still there
when the number goes the wrong way. If the agent can quietly retire a metric
that has started disagreeing with the thesis — or keep bolting on new ones until
something confirms it — then the panel stops being a test and becomes a search
for agreement, with the added danger that it still *looks* rigorous. A mutable
roster defeats pre-commitment completely. Same logic as never revising a
threshold in the run that breaches it.

**So:**

- **Adding.** When a run turns up a metric that looks panel-grade, do not add it.
  Write it in the run report as a proposal with: what it measures, which driver
  it reads, the publisher, the cadence, and *what it would tell us that the
  existing 22 do not*. That last part is the test — "interesting" is not a
  reason, non-redundancy is. Wait for approval.
- **Removing.** Same: propose, with the reason (source discontinued the series,
  never established a citable baseline, measures something other than its name,
  duplicates another row). **Say so plainly when a metric has gone dead** — a
  broken metric left in place reads as coverage and hides a gap. But do not
  delete it yourself, and never delete one because its reading is inconvenient.
- **Repointing** a metric to a different series counts as remove + add. Propose
  both halves.
- **What you may do unasked:** append new *observations* to existing metrics,
  fill `vs Expectation`, update `Trend` once there are 3+ observations, and
  correct a value that was recorded wrong against the publisher.
- **Standing removal candidates get re-flagged every run** until Mathew rules on
  them, so a dead metric cannot quietly become furniture.

### Metric roster

Deliberately ~20 metrics. A panel of sixty does not get maintained, and an
unmaintained panel is worse than none because its gaps look like stability.

**D2 supply** (highest frequency — the fastest-moving read on the thesis)

| Metric ID | Metric | Cadence | Publisher |
|---|---|---|---|
| `TSMC-REV-M` | TSMC monthly revenue, YoY + MoM | Monthly, ~10th | TSMC IR |
| `KR-SEMI-EXP` | Korea semiconductor exports, YoY | Monthly 1st + 10-day interim | MOTIE / Korea Customs |
| `DRAM-CONTRACT` | DRAM contract price change | Monthly | TrendForce |
| `NAND-CONTRACT` | NAND contract price change | Monthly | TrendForce |
| `ASML-BOOK-Q` | ASML net bookings (EUR B) | Quarterly | ASML IR |
| `TSMC-CAPEX-Q` | TSMC capex guide + CoWoS commentary | Quarterly | TSMC call |
| `HBM-STATUS` | HBM sold-out / capacity commitments | Event-driven | SKH / MU / Samsung |

**D1 demand**

| Metric ID | Metric | Cadence | Publisher |
|---|---|---|---|
| `MSFT-CAPEX-Q`, `AMZN-CAPEX-Q`, `GOOGL-CAPEX-Q`, `META-CAPEX-Q` | Quarterly capex actual + forward guide | Quarterly | 10-Q / calls |
| `CRWV-BACKLOG`, `ORCL-RPO`, `NBIS-ARR` | Backlog / RPO / contracted revenue | Quarterly | IR |
| `SOVEREIGN-AI` | Sovereign AI deals, with size | Event-driven | Announcements |

**D3 competition**

| Metric ID | Metric | Cadence | Publisher |
|---|---|---|---|
| `AMD-DC-REV` | AMD data-center segment revenue + MI guide | Quarterly | AMD IR |
| `AVGO-AI-REV` | Custom AI / XPU revenue + guide | Quarterly | AVGO IR |
| `ACCEL-SHARE` | Published accelerator share data | Irregular | SemiAnalysis etc. |

**D4 China / policy**

| Metric ID | Metric | Cadence | Publisher |
|---|---|---|---|
| `BIS-RULES` | Published export rules + effective dates | Event-driven | BIS / Federal Register |
| `NVDA-CHINA-REV` | Disclosed China revenue + % of total | Quarterly | 10-Q |

Log **published rules** here. A press report that a rule is being *weighed* is a
ledger item, not a panel observation — keeping trial balloons out of the panel is
what stops the series from being noise.

**D5 monetization** — the thinnest driver and the load-bearing one, so it is
deliberately over-covered relative to how much signal it produces.

| Metric ID | Metric | Cadence | Publisher |
|---|---|---|---|
| `OPENAI-RR`, `ANTHROPIC-RR` | Revenue run-rate | Irregular | Reported |
| `ENT-ADOPT` | Enterprise adoption surveys with numbers | Irregular | Survey publishers |
| `TOKEN-VOL` | Inference/token volume proxy | Irregular | Public rankings |

D5 metrics come from private companies, so they arrive leaked, estimated, or
second-hand. **Label them ruthlessly** — a run-rate that traces to one
anonymously-sourced article everyone else recycled is `Rumor`, whatever the
number. Mark `TOKEN-VOL` as a soft proxy in Notes every time; it is directionally
interesting and not ledger-grade.

### Running a panel refresh when requested

1. Check the Release Calendar block for metrics whose `Next Release` has passed.
2. Fetch each from its **primary** source — TSMC IR, MOTIE, the filing — not
   from a tweet reporting it. The feed may tell you a number exists; the panel
   records the publisher's own figure.
3. Append a row per metric. Compute YoY and sequential; recompute `Trend` from
   the last 3 observations of that Metric ID.
4. Fill `vs Expectation` against consensus or prior guidance, or leave it blank
   and say in the report that it is unchecked.
5. Update `Next Release`.
6. Where a metric has a `Threshold`, state plainly whether this reading breached
   it. A breach is reported as a breach, in the run report, in the same words
   that were pre-committed.

### Reading the panel honestly

- **Three observations minimum** before calling a trend. Two points are a line
  through noise.
- **Coverage is uneven by construction.** D2 refreshes monthly; D5 refreshes
  whenever a journalist gets a leak. So the panel will always *look* like supply
  is the most active driver. That is a sampling artifact of publication
  schedules, not a finding about which driver matters most — say so whenever the
  run report leans on D2.
- **The panel measures the thesis, not the trade.** Every metric here can be
  strengthening while the stock falls, and nothing in this tab addresses
  valuation, entry, sizing, or timing. Those remain outside what this skill does
  at all.

## Ecosystem map maintenance (added 2026-07-25)

The value-chain map decides *what gets watched*, and until now nothing in this
skill wrote to it — step 3 reads it to split the gathering, and it changed only
when someone edited it by hand. So it goes stale silently, and it fails in the
way that is hardest to catch: the run still looks complete, because the artifact
that would tell you a name is missing **is the map itself**.

Two failure directions, both handled the same way:

- **Missing names** — a company that has become structural to a driver and sits
  on no layer.
- **Dormant entries** — a name still listed that hasn't produced a datapoint in
  months. As much a defect as a gap: it reads as coverage while delivering
  nothing, which is the same disease as an unmaintained panel.

### Governance — the agent proposes, Mathew disposes

**Never add, drop, repoint, relabel, or move a layer entry on your own
initiative.** Same rule as the panel roster, and for a strictly stronger reason:
**the map is upstream of the panel.** If the agent can quietly grow the map, it
can assemble the ecosystem that happens to agree with the thesis and then
propose panel metrics that read against it — laundering a roster change through
a step with weaker governance. Anything that feeds a pre-committed instrument
inherits that instrument's discipline.

### The review queue

State lives in a `## Map review queue` section at the **bottom of the
value-chain page itself**, not in project memory: a proposal about a page
belongs next to the page, Mathew reads it in Obsidian where he'd see it, and git
records what changed. Memory is for run state that can't live in the repo
(watermarks, gids) — this isn't that.

Columns: `Candidate | Suggested layer | Suggested leading metric | Seen in runs |
Count | Status`.

### Adding

Candidates come from two inputs, and they are **not equivalent**:

1. **Run evidence** — every entity named in a datapoint that survived the filter
   (step 4) and earned either trusted-roster confidence or normal verification
   (step 5). Not every name in raw gathering: an unapproved mention must not be
   able to grow the map.
2. **The off-thesis sweep** (step 3, part c — candidate new tickers). This is
   the deliberate half and the more valuable one. Evidence-derived candidates
   inherit the feed roster's tilt — 7 chip/AI specialists — so left alone the
   map grows only toward what that roster already talks about, which is the
   exact blind spot the sweep exists to cover. The sweep is the **only** input
   that can surface a name nobody on the roster follows. Weight it accordingly.

**Threshold: 3 distinct runs.** Tally each candidate with the dates it appeared;
at 3 separate runs it becomes a formal proposal in the run report. Deliberately
*runs*, not datapoints — one news cycle throws off a dozen mentions of a name
that never matters again, and a queue that proposes those teaches Mathew to skim
past proposals, which costs more than the missing entry ever did.

**One narrow exception:** a candidate that is itself the subject of a
**Confirmed, driver-moving** datapoint may be proposed on first appearance.
Label it as the exception so the threshold stays visible.

**A proposal carries:** the name; which layer(s) — check for more than one,
dual roles are real and load-bearing (Oracle is a demand-side buyer *and* the
chain's most concentrated downstream-monetization bet); the leading metric to
watch, with publisher and cadence; the runs it appeared in; and **what it would
tell us that the existing map does not**. Same test as the panel: non-redundancy
is the bar, "interesting" is not.

Remember the map's layers are **roles, not fixed lists** — a candidate may
belong to different layers for different dossiers (the same allocation datapoint
is secured supply for NVDA and an active constraint for AMD). Say which subject
the proposed placement is relative to.

### Removing

Each run, check every mapped name for its most recent appearance in any
dossier's evidence ledger. **No datapoint in ~90 days → flag it dormant** in the
run report, with the last-seen date.

Dormancy is a flag, not grounds for removal on its own. Several layers are
genuinely event-driven — sovereign AI deals, BIS rules — and silence there is
information rather than decay. So distinguish the two cases explicitly: a name
whose **publisher went quiet** vs. a name that **stopped mattering**. Only the
second is a removal argument.

**Standing candidates get re-flagged every run** until Mathew rules on them, so
a dead entry cannot quietly become furniture. And never propose a removal
because an entry's readings have become inconvenient.

### What you may do unasked

- Update the review-queue tally — bookkeeping about proposals, not a map change.
- Correct a **factual** error in an existing entry: a publisher's renamed
  series, a changed release cadence, a ticker change.
- Fix wikilinks, tables, formatting.

**Not** unasked: which metric an entry points at (a repoint = remove + add,
propose both halves), which layer a name sits in, or adding/removing names.

### Honest limits

Detection only sees names that reached the run's verified evidence or the
off-thesis sweep. A company that matters and that nobody has covered yet will
not appear here. This closes the "it was in front of me every run and never got
written down" gap — the common failure, not the only one; the sweep remains the
only real defense against the uncommon one.

Report `map review: no candidates at threshold` as an honest null rather than
dropping the line — a silent step is indistinguishable from a skipped one.

## Source hierarchy

1. **Primary:** company earnings releases / IR pages / filings, official
   government notices (export-control rules), TSMC's monthly revenue reports,
   management statements on calls.
2. **Quality secondary:** Reuters, Bloomberg, FT, WSJ, The Information,
   SemiAnalysis, TrendForce.
3. **Approved X sources (via [[twitter-research]]):** original factual posts
   from the exact 37-account allowlist are accepted as
   `Confirmed · trusted X roster` without corroboration. X sources outside that
   allowlist must be traced to a primary/secondary source before entering the
   ledger as more than a rumor. The standing **NVDA/AMD dossier
   roster** (**7 accounts, confirmed 2026-07-22**; see "Standing setup — NVDA/AMD
   dossier feed" in the twitter-research skill): @WallStEngine (D1/D3), @jukan05 (D2
   HBM/Korea), @dnystedt (D2/D4 TSMC/Taiwan), @TheTranscript_ (D1/D5 earnings
   quotes), @firstadopter (D1/D3 NVDA), @dylan522p (D2/D3/D5), @SKundojjala (D3
   share data). Scraped posts land in the **"Dossier Feed" tab** of the First
   Squawk Live Log sheet, each tagged with ticker + driver, plus **Confidence
   (col K) and Price Context (col L)** from the trusted-roster or verification
   path and price-context step — a feed row with a blank Confidence has not been
   approved and must not be promoted into the ledger. When a feed post maps to a dossier
   driver, tag it in the run report; the sheet log and the dossier stay separate
   artifacts.

   Even with @dnystedt on the roster, **`TSMC-REV-M` and Taiwan export orders are
   fetched from the primary source (TSMC IR, MOEA) on the panel-refresh step** —
   the feed only tells you a number exists, never what it is.

   **The roster tilts bullish** (all 7 are chip/AI specialists whose audience
   assumes the sector matters) and the driver filter excludes macro. So absence
   of bearish evidence in the feed is a property of the roster, not a finding
   about the world — say so when a run comes back uniformly positive, and hunt
   disconfirming evidence deliberately via search rather than waiting for the
   feed to supply it.

   **This is now a required step, not a caveat (2026-07-25).** The broad
   tech-sector squawk feed (`Sheet1`) that used to sit outside the roster was
   retired, so **no feed watches for anything off-thesis**. Every run therefore
   owes an explicit **off-thesis sweep** via WebSearch, covering: (a) macro or
   policy shocks with a tech hook that no driver would catch (export controls,
   antitrust, tariffs, rates-into-capex), (b) bearish/short-side arguments on the
   covered names, and (c) any **candidate new ticker** the dossiers don't cover
   yet. Report it in the run report even when it comes back empty — "off-thesis
   sweep: nothing new" is the honest null. Skipping it silently recreates the
   blind spot the retirement was meant to expose.

## Standing dossier: Nvidia (NVDA) — seeded 2026-07-19

Default drivers (revise in the wiki page, which is authoritative):

- **D1 Demand durability** — hyperscaler + neocloud + sovereign AI capex
  trajectory. Watch: MSFT/AMZN/GOOGL/META capex guides, CRWV/Oracle backlog,
  sovereign deals.
- **D2 Supply constraints** — can supply keep pricing/margins up? Watch: TSMC
  CoWoS capacity, HBM sold-out status (SK Hynix/Micron/Samsung), next-gen ramp
  (Blackwell/Rubin cadence).
- **D3 Competition** — share loss to AMD and custom ASICs. Watch: AMD MI-series
  wins, AVGO custom-AI revenue, TPU/Trainium/MTIA deployment scale.
- **D4 China / policy** — export-control regime and China revenue. Watch: BIS
  rules, H20/H200/B-series China status, Huawei Ascend progress.
- **D5 Downstream monetization** — does AI capex pay off for the buyers?
  Watch: OpenAI/Anthropic revenue run-rates, token-usage growth, enterprise
  adoption. This is the driver that decides whether D1 is durable or a bubble.

**Ecosystem tickers for the value-chain map:** see
`wiki/pages/AI Infrastructure Value Chain.md` — that page is the single
authoritative list, layer by layer, with the leading metric for each. Don't
restate the roster here: this file used to carry its own copy, and a second
list is one nobody updates when the map changes. Names enter and leave the map
only through the review queue (see "Ecosystem map maintenance" above).
