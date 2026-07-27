# Log

Append-only record of ingests, queries, and lint passes. See `CLAUDE.md` for the entry format.

## [2026-07-23] ingest | AMD A1 resolves; Alphabet's capex raise gets sold

Full run of both skills end to end. [[twitter-research]] scraped all 7 dossier
accounts (130 new posts past watermark, ~20h window Jul 22 21:00 UTC → Jul 23
17:00 UTC) → **33 driver-tagged rows at `Dossier Feed!A83:M115`** (19 Confirmed
/ 8 Reported / 1 Contested / 1 Rumor / 4 Opinion). Panel: **`GOOGL-CAPEX-Q`
FY2026 guide appended at `Indicator Panel!A84:R84`**; nothing else was due.

**AMD — A1 AI accelerator traction moved Contested → Strengthening.** The
tiebreaker named on 07-21 (Su keynote, Jul 23) fired: **Helios in full
production, shipments end of Q3, ramping through Q4**, on record. Narrowed, not
closed — AMD said "MI450" and the disputed SKU is MI455X, though this ledger's
own Feb row has Helios populated with 72× MI455X. A re-falsifier is
pre-committed for **Aug 4**: no Q3 data-center step-up ⇒ back to Contested.

**NVDA — no driver moved, but the run's finding is a price regime, not a
thesis change.** Alphabet raised FY26 capex to **$195–205B** (from $180–190B),
disclosed a **$514B** cloud backlog, said 2027 capex will "significantly
increase" and that it will **rent third-party capacity in Q3** because it is
supply-constrained — and the stock fell ~4.7%, closing today as the 5th worst
S&P performer; Evercore took its 2027 Alphabet FCF-loss estimate from $20B to
$50B. Tesla flagged >$25B capex and fell 13%. Logged as **open question 6**
with a falsifier at the Jul 29–30 prints.

**D2 broadened past GPUs:** Reuters has Intel *and* AMD locking 1–2yr server-CPU
volumes with Chinese buyers on +40% YTD China pricing; TI's lead times are 13
weeks against competitors at 52; Samsung Electro-Mechanics put MLCCs under a
supply agreement; SEMI counts 89 fabs in concrete planning for 2026–2030.

**Framing check earned its keep twice.** (1) @jukan05's "YMTC has surpassed
Micron and SanDisk, 0.4pp behind Kioxia" is **number drift** — independent
reporting has YMTC *tied* at 13% with both, Kioxia at 14% (~1pp); logged Rumor,
kept out of the ledger as evidence. (2) The Ohio "denial" is narrower than it
reads: Semafor describes an **operating partnership**, both denials addressed
an **acquisition**, so report and denial never actually met. Also caught: the
DeepSeek post carried the 16,000-chip number and omitted the far more
load-bearing line from the same transcript — Huawei is "four times plus two
years" behind (4× Huawei 950 ≈ 1 GB300).

**Roster:** `ASML-BOOK-Q` re-flagged as dead (no replacement yet). One addition
**proposed, not made** — Google Cloud backlog (quarterly, Alphabet IR, D1): the
roster carries backlog for neoclouds but not for a hyperscaler, and Alphabet is
now the capacity-short one. Awaiting Mathew's approval per roster governance.

## [2026-07-22] ingest | Run 2 (post-close) — Alphabet discloses TPU product revenue

Second feed cycle of the day, ~1h window (12:50 → 13:52 PT) covering the
post-close prints. **30 new posts scraped across the 7-account roster; 9 rows
appended at `Dossier Feed!A74:M82`** (7 Confirmed, 1 Reported, 1 Opinion).
Volume was concentrated: @WallStEngine 20, @TheTranscript_ 8, @firstadopter 1,
@dylan522p 1; @jukan05, @dnystedt and @SKundojjala posted nothing new. Panel:
nothing due (GOOGL-CAPEX-Q was appended earlier today).

**The find: Alphabet restated its Cloud segment note to split services from
product revenue, with product "primarily from the sale of TPU systems."**
Verified new against the Q1-26 release, which had no product-revenue line at
all. **Framing check materially narrowed the claim:** the decision to sell TPUs
into customers' own data centres was announced on the *Q1 call in April*, with
the CFO guiding revenue starting 2026 and the bulk in 2027 — so this is a
materiality/disclosure event, not a strategy reveal. Logged to D3 on that
narrower basis. TPU hardware sales are not separately quantified and sit inside
the segment that grew 82%.

Also logged: the best `TOKEN-VOL` datapoint the panel has had (Gemini at 22B API
tokens/minute, 950M app MAU, ~90% of the Fortune 100 on Gemini Enterprise, AI
Mode past 1B MAU — all company-stated); a bifurcating enterprise-software read
(IBM cut FY26 guidance and rose 3% AH — contradicted; ServiceNow beat the high
end of every metric, +5% AH); AMD "Verano" on 2nm attached to MI500
(SemiAnalysis, Reported); and Tesla's compute build-out, with the framing check
noting the "new" Austin fab is Terafab, announced in March, first output not
before mid-2028.

**Process notes:** the `localStorage` accumulator worked well — scrape state now
survives navigation, so all 7 accounts export in a single clipboard read instead
of one per account. Two near-misses caught by verification: the browser window
resized between runs (tab bar moved 797→777px), so a tab click silently failed
and left the cursor on **Sheet1!A1** — the Name Box check caught it before a
paste that would have overwritten live data. Confirms the standing rule: always
zoom the Name Box before `cmd+v`, never trust a click landed.

## [2026-07-22] panel | GOOGL-CAPEX-Q refresh — Alphabet Q2, first negative-FCF hyperscaler print

Panel row appended at `Indicator Panel!A83:R83` from the **primary release** (not
the feed post — the tweet carried capex and revenue but not the cash-flow
statement). Capex **$44.924B, +100.1% YoY, +25.9% QoQ**; series 24.0 → 27.9 →
35.7 → 44.9 = **accelerating**. Stamped **in-line, not beat** — consensus was
$44.1–45.1B depending on source, and the honest read is that capex landed where
expected.

**The beat was Google Cloud: +82% YoY to $24.8B, re-accelerating from +63%** in
Q1 against ~64% expected, attributed to GCP enterprise AI Solutions and AI
Infrastructure. That is the strongest single AI-monetization datapoint the D5
ledger has ever carried.

**The finding the feed missed entirely:** Q2 **free cash flow −$5.86B** (op cash
$39.07B vs capex $44.92B), with FCF going +$24.5B → +$10.1B → −$5.9B over three
quarters, and a **June equity raise of $49.6B net explicitly earmarked for AI
capital expenditures** plus a $40B ATM program. Alphabet is now funding the build
externally. Logged as a D1/D5 negative and added as open question #6 with a
pre-committed falsifier for the Jul 29–30 hyperscaler prints. Also flagged: the
headline EPS $9.11 (+294%) is inflated by a $98.0B unrealized equity gain;
ex-item EPS ≈$2.85 vs ~$2.90 est, a slight miss.

FY26 capex guide and Cloud backlog were **not** in the release — both expected on
the call (Jul 23, 1:30pm PT). Extraction note: the IR PDF is a font-subset
encoding (byte offset 29, separate glyph-filler and space codes) that defeated
WebFetch; decoded locally.

## [2026-07-22] ingest | NVDA + AMD dossier update — Advancing AI day 1, AMD–Anthropic confirmed

Full two-skill run (panel refresh → 7-account feed scrape → verification gate →
price context → sheet paste → dossier update). 116 raw posts scanned, ~81 new past
watermarks, **24 rows appended to Dossier Feed (A50:M73)**: 12 Confirmed / 7
Reported / 4 Opinion / 1 Contested.

**AMD:** yesterday's parked AMD–Anthropic rumor resolved — **Confirmed** via AMD IR
PR: up to 2GW MI450/Helios, first 1GW H1 2027, AMD investing up to $5B (framing
check: the rumor said "larger than the OpenAI/Meta deals"; it is 2GW vs their 6GW
each). AMD denied the MI455X delay on record (Helios "2H26"); Microsoft confirmed
as Helios/Azure customer; EPYC Venice formally launched. **A1 stays Contested on
timing** (the denial addresses 2H26 hyperscaler shipments, not the disputed
mass-production/GA date; Anthropic's own first GW is H1 2027). Su keynote Jul 23 +
Q2 earnings Aug 4 are the remaining tiebreakers. AMD +~8% to ~$534 on the day.

**NVDA:** no driver flipped; **D3 "Weakening" deepened** (all three frontier labs
now anchor non-NVDA accelerators). D1 got OpenAI's ~$750B-through-2030 revision
(Reported, WSJ — with the CFO Friar funding caveat logged) and Confirmed $20B
Project Camellia (3.2GW, phased 2028–2032); plus SMCI >$60B orders, record Taiwan
export orders (+59.4%), Japan semis +53.8%, GEV DC orders >2× 2025. New Contested
watch item: **SK Hynix–Intel Ohio fab** (JoongAng report vs KRX-filing denial; JV
unaddressed; tiebreaker SKH earnings Jul 29). Panel: only GOOGL Q2 due (prints
after today's close); Korea Jul 1–20 interim already logged 07-21.

## [2026-07-21] ingest | NVDA + AMD dossier update from the X dossier feed

First end-to-end run of the two skills together, and the first run using the new
verification gate + price context + framing check. Pipeline: [[twitter-research]]
scraped 7 accounts (118 raw posts Jul 14–21) → 48 driver-tagged rows → each row
individually verified (~25 searches) → only Confirmed/Reported crossed into these
ledgers. Final feed tally: 28 Confirmed, 12 Reported, 2 Contested, 4 Rumor, 2 Opinion.

**NVDA — no driver changed status (honest null).** 17 datapoints added. One stale
ledger figure corrected: TSMC Q2 was logged at ~$39.6B/+36% from an outlet summary,
primary release says $40.2B/+33.7%/GM 67.7% (R→C). D2 logged its first-ever
counter-evidence (TrendForce: NAND balance in 2H27, driven by weak phone/notebook
demand). Two items parked as Contested and explicitly moved nothing: Rubin
Ultra/Kyber timing (SemiAnalysis+CNBC vs. Huang on record; tiebreaker = Q2 call)
and the WF6 tungsten single-point risk (trade reporting vs. TSMC "no impact";
tiebreaker = 2027 capacity commentary). Vera Rubin full production upgraded R→C.

**AMD — A1 AI accelerator traction moved Strengthening → Contested.** Not a demand
problem: MI455X mass production is put at ~Q2 2027 by third-party analysis against
the 2H26 production the OpenAI/Meta 1GW tranches assume. Tiebreaker is Advancing AI
on Jul 22–23. A4 keeps Strengthening but loses a supporting clause — Intel 18A is
reportedly at ~85% yield now, not "early 2027", so the Intel gap closes ~2 quarters
sooner than the seed assumed; EPYC Venice on N2 upgraded R→C. A5 documented worse
on two independent cost inputs (DRAM Q3 +13–18% with SK Hynix removing LTA price
caps; TSMC 2027 price rise with a 10–15% penalty on above-forecast HPC orders).

**Kept out deliberately:** the "AMD–Anthropic deal larger than OpenAI/Meta" claim
(single unverifiable source; would have been the most bullish A1 datapoint here),
a DigitalOcean GPU price hike (no announcement found), and two second-hand analyst
inferences. All four remain in the feed sheet with 2026-08-04 age-out dates.

**Method note:** the highest-value item this run (WF6) entered only via the new
framing check — the feed post was TSMC's *denial*, and the event being denied was
never scraped. Worth remembering that the sheet can capture a reassurance while
missing the risk.

## [2026-07-19] ingest | AMD dossier seeded

Second `company-research` run. Two delegated Sonnet passes (AI traction + supply access; CPU franchise + margins + expectations) produced 30 datapoints. Created [[AMD (AMD)]] with drivers A1–A5 tailored to AMD (not a copy of NVDA's). Also generalized [[AI Infrastructure Value Chain]] with a per-company reframing table — the same layer means different things depending on the subject (e.g. scarce CoWoS = NVDA pricing power but AMD ramp ceiling). Driver reads at seed: A1 AI traction strengthening (OpenAI + Meta 6GW each), A2 supply access weakening (Nvidia holds ~60% CoWoS), A3 software strengthening (MLPerf gap closing), A4 CPU franchise strengthening (record 46.2% server revenue share), A5 margins contested (CFO: MI450 below corporate average).

## [2026-07-19] ingest | NVDA dossier seeded

First run of the new `company-research` skill (conviction-dossier model). Two delegated Sonnet web-research passes (supply side; demand/competition/policy) produced 37 dated, sourced datapoints. Created [[Nvidia (NVDA)]] (drivers D1–D5, evidence ledger, catalyst calendar) and [[AI Infrastructure Value Chain]] (shared ecosystem map). Driver reads at seed: D1 demand strengthening, D2 supply tight, D3 competition weakening for NVDA, D4 China contested, D5 monetization contested.

## [2026-07-06] setup | Wiki scaffolded

Set up `raw/`, `pages/`, `index.md`, `log.md`, and `CLAUDE.md` per the LLM Wiki pattern. No sources ingested yet.

## [2026-07-24] ingest | NVDA + AMD dossier update (twitter-research + company-research run)

Scraped the 7-account dossier roster (@WallStEngine, @jukan05, @dnystedt, @TheTranscript_, @firstadopter, @dylan522p, @SKundojjala) since the 07-23 watermarks: 119 raw new posts -> driver-filtered + verified (Step 5) + framing-checked (5c) + price-context (5b) -> **28 rows appended to Dossier Feed A140:M167** (12 Confirmed / 9 Reported / 1 Contested / 1 Rumor / 2 Opinion + 3 minor).

**No driver changed status** for either NVDA or AMD. Threads: (1) D2 scarcity/pricing broadened chain-wide (CXMT prices DDR5 above Samsung per Reuters; Qualcomm double-digit hikes; equipment lead times doubling); (2) D4 policy went public (Jensen first X post + 25-signatory open-weights letter; Politico admin split; WSJ Huawei substitution 90->60->25 percent); (3) NVDA open Q6 (capex punished / funding cost) gained 3 datapoints (Meta DC bond >7 percent/+40bps; CRWV -7 percent/NBIS -11 percent; Intel beat+capex-raise sold off) vs an intact demand tape (DLR record $1.9B backlog). AMD: MI455X "in production" is a framing-check catch (Venice Confirmed, MI455X mass prod still ~Q2 2027 -> A1 caveat reconfirmed); Intel Q2 DCAI +59 percent YoY is a fresh A4 counter-punch; Samsung HBM4 firming (mild A2 positive). Panel: nothing due (next MSFT/AMZN/META Jul 29-30). Verified via WebSearch: Intel Q2, AMD Venice/MI455X timing, AMD-Samsung HBM4 (March MOU), open-weights letter, CXMT premium, NVDA/AMD/INTC prices.

## [2026-07-24] ingest | Oracle (ORCL) dossier seeded

New conviction dossier at `pages/Oracle (ORCL).md`, built from web research (no subagents — user didn't ask). 5 falsifiable drivers: O1 backlog conversion (RPO $638B +363% YoY, OCI +93%, mgmt guides ~$76.6B/12mo, FY27 rev target $90B, OCI $18B->$144B by FY30); O2 funding the build (capex $55.7B +162%, FCF -$23.7B, FY27 gross capex $90-95B, debt >$100B, S&P cut to BBB-); O3 OpenAI concentration (~$300B of $638B RPO = ~half, 5yr deal starting 2027, ~4.5GW/yr); O4 OCI margins (mgmt ~32% vs DCD internal-doc ~14-16% — Contested); O5 database/multicloud ballast (Oracle DB@AWS/@Azure/@GCP, cloud apps $4.1B +10%). Net: hyperscaler capex on a non-hyperscaler balance sheet; load-bearing risks O2 (funding) + O3 (OpenAI counterparty). Evidence-vs-price divergence flagged: record backlog, ORCL at 52-wk lows ~$126-140, down ~60% from $346 Sept-2025 high. Directly coupled to NVDA/AMD demand + the D5 "does AI capex monetize" question (Oracle is the most levered single expression of it). Cross-linked from AI Infrastructure Value Chain (dual demand/supplier role) and index.md. Catalysts: Q1 FY27 ~Sept 2026 (first RPO-conversion read), OpenAI revenue begins 2027, any credit-rating action.

## [2026-07-25] setup | Retired the squawk feed (Sheet1) — one feed, one filter

Removed the broad tech-sector squawk pipeline (@FirstSquawk, @DeItaone → `Sheet1`)
from the `twitter-research` standing setup. The NVDA/AMD dossier roster (7
specialist accounts → `Dossier Feed`) is now the **only** live capture.

**Why:** `Sheet1` had been dormant since 2026-07-15 while the dossier loop ran
continuously, so it read as coverage while providing none — the same failure mode
the Indicator-Panel rules warn about (an unmaintained surface is worse than none
because its gaps look like stability). Measured 2026-07-15, @FirstSquawk and
@DeItaone were ~6% tech, mostly macro/geopolitics. Its rows carried no driver tag
and no Confidence label, so nothing in it could reach an evidence ledger without
redoing verification from scratch. And its one tech-rich account, @WallStEngine,
is already on the dossier roster (D1/D3).

**Data kept.** `Sheet1` stays as a labelled read-only archive (~143 historical
rows); nothing deleted. Renaming the tab to `Squawk Archive (retired 2026-07-25)`
is Mathew's to do in the browser.

**The gap, written down rather than pretended away.** The dossier roster is 7
chip/AI specialists, so it tilts bullish, and the driver filter excludes macro.
Nothing passive now watches for a tech-relevant shock outside NVDA/AMD/ORCL or
surfaces a candidate new ticker. That is now an **explicit required step** in
`company-research`: a per-run **off-thesis sweep** by WebSearch covering (a)
macro/policy shocks with a tech hook, (b) bearish/short-side arguments on the
covered names, (c) candidate new tickers — reported even when empty.

Files touched: `workspace-code/trading-agent/twitter-research/SKILL.md` (retired
section added, sector filter demoted to optional, "Standing setup 2" renamed to
the only standing setup), `workspace-code/trading-agent/company-research/SKILL.md`
(off-thesis sweep made required), `hermes/SKILL.md` (`Sheet1` marked do-not-read),
root + trading-agent `CLAUDE.md` (two live tabs, not three).

## [2026-07-25] setup | Ecosystem map maintenance — the map now has an owner

**Problem.** `pages/AI Infrastructure Value Chain.md` decides what gets watched,
but nothing in the system wrote to it. `company-research` read it at step 3 to
split the gathering and never touched it again, so it changed only by hand. It
therefore went stale silently — and in the worst-shaped way, since the artifact
that would tell you a name is missing *is the map*. Raised by Mathew: "is there
a way to automatically add them if there is new information?"

**Answer: detection automated, approval not.** The map is upstream of the
Indicator Panel, so a self-editing map could assemble the ecosystem that a
convenient panel metric reads against — laundering a roster change through a
step with weaker governance. It inherits the panel's rule instead: **the agent
proposes, Mathew disposes.**

**What was built.**

- New **step 8** in the `company-research` run sequence (report and close-books
  renumbered to 9/10): reconcile the run's verified evidence against the map,
  tally unmapped names, check mapped names for dormancy. Step 9 now carries map
  proposals in the run report.
- New **"Ecosystem map maintenance"** section in `company-research/SKILL.md`:
  governance, the two candidate inputs, the threshold, removal handling, the
  unasked-changes allowlist, and the honest limits.
- New **"Map review queue"** section at the bottom of the value-chain page —
  two staging tables (candidate additions, dormancy flags) plus the rules in
  brief. State lives on the page, not in project memory: a proposal about a page
  belongs beside it, Obsidian shows it, git records it.

**Two design calls worth recording.** (1) The threshold is **3 distinct runs,
not 3 datapoints** — one news cycle throws off a dozen mentions of a name that
never matters again, and a queue that proposes those trains Mathew to skim past
proposals, costing more than the missing entry did. Narrow exception: a
candidate that is itself the subject of a Confirmed driver-moving datapoint may
be proposed on first appearance, labelled as the exception. (2) The two
candidate inputs are **not equivalent** — evidence-derived candidates inherit
the 7-account roster's chip/AI tilt, so left alone the map grows only toward
what that roster already discusses. The **off-thesis sweep** (made required
2026-07-25) is the only input that can surface a name nobody on the roster
covers, and it feeds this queue directly — the sweep's part (c), candidate new
tickers, previously had nowhere to land.

**Limit, stated rather than papered over.** A name only reaches the queue if it
appeared in research that already ran. Something structural that no covered
source has mentioned stays invisible; the sweep remains the only guard there.
Runs report `map review: no candidates at threshold` as an honest null.

**Duplicate roster removed.** The skill's closing line carried its own copy of
the ecosystem tickers (`TSM, ASML, SK Hynix/Micron (MU), AVGO, AMD, ANET, VRT,
MSFT/AMZN/GOOGL/META, CRWV, ORCL, NBIS`). Harmless before, a defect now: once
the map changes only via an approval queue, a second list is one nobody updates,
and the agent reads both without knowing which is stale. Replaced with a pointer
to the page. All 15 names verified present on the map first — nothing lost.

Files touched: `workspace-code/trading-agent/company-research/SKILL.md` (step 8,
new section, duplicate roster → pointer), `wiki/pages/AI Infrastructure Value
Chain.md` (review queue, `updated` → 2026-07-25), `wiki/index.md`, root +
trading-agent `CLAUDE.md` (standing rule added alongside the panel-roster rule).

## [2026-07-27] ingest | NVDA dossier update (headless, Discord-triggered)

**No driver changed status.** Run over the 19 verified rows in the 2026-07-27
00:15 X pass (`triaged-2026-07-27-1785111106710.tsv`), plus a panel refresh and
an off-thesis sweep for what the feed did not cover. Headless: no browser, so no
sheet reads/writes and no scraping — everything below came from WebSearch or
WebFetch run this session. Gathered inline; no subagents (not requested).

**Batch split: 10 Confirmed / 4 Reported / 5 Rumor.** Carried the labels the
gate already earned; did not re-litigate them. Caveat worth keeping attached to
that split: **4 of the 10 Confirmed are on-record *quotes*, not quantities** (two
Huang, one Pichai, one Huang-misframed), and the Samsung–Broadcom row is
Confirmed-but-overstated. The batch is thinner than the headline number.

**Feed movement.** The one genuinely new datapoint is WSJ (07-26): NVDA weighing
**~$250B of guarantees** on OpenAI's 10GW Pike County, OH lease *and* SB Energy's
project financing. Structure corroborated by Reuters/The Information from Jun-26;
**the figure is single-sourced**, so it stays Reported and moves nothing. Logged
for the right reason: NVDA's disclosed LOI is to *invest* up to $100B — a
guarantee is a different, larger instrument, and it converts customer credit risk
into NVDA balance-sheet risk this dossier has never had to model. Tiebreaker
pre-committed: the Q2 FY27 10-Q (~late Aug); its **absence** there is informative.
Other feed items: D5 got its best enterprise-depth datapoint (~500 Google Cloud
customers each >1T tokens/yr, >2,000 enterprises >100B; APIs 22B tokens/min from
16B QoQ); D3 got two small non-NVDA accelerator reads (Intel ASIC ~$2B run rate
targeting $4B; Samsung–Broadcom MOU); D4's open-weights letter doubled 25→50 with
Amazon and Anthropic abstaining; five Rumors logged and unscored, aging out
~2026-08-10.

**A price-context correction, not a datapoint.** Several feed rows carried "NVDA
down ~1.6% on 07-24." Verified against daily closes: NVDA closed **07-24 at
$206.84, −0.92%**; −1.56% was the **07-23** session, and the week 07-20→07-24 was
**+2.0%**. Also rejected a search result attributing **NVDA −7.9% / SOX −9%** to
that week — those belong to the mid-July week (07-13/16/17). Recording the
rejection because an uncaught version would have made the whole batch read as
"contradicted by the tape" when the tape was up. Separately, US markets were
closed 07-25/07-26, so every weekend item is genuinely unpriced.

**Panel: nothing due, nothing written.** Verified rather than assumed —
TrendForce has nothing newer than 07-09, Korea's 1–20 interim was logged 07-21
(full July is Aug 1), and **no new BIS rule** has been published. One appendable
observation is **deferred to a live session**: `TOKEN-VOL` should take the
Alphabet figures. Standing items re-flagged, both still awaiting Mathew:
`ASML-BOOK-Q` is **dead** (no quantitative net bookings since Q4-25, no
replacement), and the **Google Cloud backlog** metric proposed 07-23 is
unresolved. **One new proposal (not added):** a *cost-of-capital* metric — open
question 6 is the dossier's loudest and not one of the ~22 panel metrics reads
the price of the money funding the build; all 22 read demand, supply, share or
policy.

**Off-thesis sweep — the run's most valuable finding, and it came from the sweep
rather than the feed.** The **FOMC meets Jul 28–29** (Chair Warsh) with markets
pricing ~**1-in-3 odds of a hike**, ~82% for September; Brent >$83 on the Hormuz
blockade. This lands **inside** the Jul 29–30 MSFT/META/AMZN window that open
question 6 pre-committed to as its falsifier, so a capex-raise-and-sell-off can
no longer be attributed to a capex-reading regime. Written into the dossier
**before** the prints so the test is not reinterpreted afterwards; the part of
the falsifier that survives is the **cash-flow statement**, which the Fed does
not touch. Nothing else off-thesis: no new export rule, no antitrust or tariff
action, and no new bearish sell-side call on NVDA (58 Buys / 2 Holds / 1 Sell —
a fact about the analyst roster, not about the evidence).

**Map review: Intel at threshold, now formally proposed** (3 runs: 07-23, 07-24,
07-27) for **two** roles relative to NVDA — custom-ASIC competition, and
Upstream/Foundry, where the map currently carries the chain's most concentrated
dependency as a **one-name row**. CXMT at 2 runs; SB Energy/SoftBank and a
Samsung second-role question at 1. Delta Electronics and Infineon deliberately
**not** tallied — Rumor-only mentions must not grow the map. **Dormancy: honest
null** — the ledger is 8 days old, so no name can yet have been quiet 90 days;
earliest real check ~2026-10-17. Noted that the Complements layer has produced
zero datapoints because no feed source covers it, which is a roster artifact
rather than dormancy.

Files touched: `wiki/pages/Nvidia (NVDA).md` (delta section, ~18 ledger rows,
catalyst calendar, open questions 5 and 6, `updated` → 2026-07-27),
`wiki/pages/AI Infrastructure Value Chain.md` (review-queue tally and dormancy
note only — **no layer was edited**), `wiki/index.md`.

## [2026-07-27] ingest | AMD dossier update (headless, Discord-triggered)

**No driver changed status — but this run reversed a conclusion from 07-24.**
Same input as the NVDA run above (`triaged-2026-07-27-1785111106710.tsv`); **12
of the 19 rows scored to an AMD driver**, and the sweep then covered what the
feed did not. Headless: no browser, so no sheet reads or writes. Gathered inline;
no subagents (not requested).

**Batch split: 11 Confirmed / 4 Reported / 3 Rumor** across feed and sweep. The
same caveat the NVDA run raised applies and should travel with the number: **two
of the Confirmed are on-record quotes carrying no quantity** (Huang's constraint
list; the open-weights signature), and **two more are MOU/intent-shaped rather
than booked** (Samsung–Broadcom, SK Hynix–Nvidia). Six Confirmed / 3 Reported /
3 Rumor came from the feed; the sweep added five Confirmed and one Reported.

**A2 — the run's real movement, and it is a correction.** The 07-24 delta scored
a Korea-media relay ("AMD close to a definitive HBM4 agreement with Samsung") as
a **mild A2 positive** on the reasoning that it firmed up the March MOU. That
does not survive the primary source: **Lisa Su said on record at the 07-23
keynote that the final contract is only "almost reached"** — the 2026-03-18 MOU
is still the only signature. Then on **07-25**, around President Lee Jae Myung's
San Francisco visit, **SK Hynix announced ~$750B of five-year AI-infra
cooperation including >$500B with Nvidia** (HBM4 long-term supply plus joint
development for Vera Rubin; SKH est. 60–70% of Vera Rubin HBM4 volume), and
**Samsung's $200B+ Broadcom MOU** covers HBM4/HBM4E, 2nm and advanced packaging
through 2030. Framing check kept three things honest: both are MOU/cooperation
shaped and announced on a state-visit day, the "$950B" aggregate is a media sum
of two estimates, and none of it cancels the Samsung HBM4 **already shipping**
into MI455X. Net: **AMD is the only one of the three large accelerator buyers
without a signed multi-year memory contract.** A2 was already at
**Weakening / binding constraint**, so no status flips — the evidence under it
got much harder. The 07-24 paragraph was reconciled in place with a marker
rather than deleted.

**A4 — Intel's second counter-punch in four days, this one on price, and the
framing check halves it.** Intel's Q2-26 **Form 10-Q** discloses **server CPU
ASPs +48% YoY**. But Intel attributes the *majority* to **premium product mix,
not pricing actions**; YTD ASPs are +38% and server volume rose only 9%. Richer
parts, not price-taking. **A4 stays Strengthening**; the runway keeps shortening
and the Aug 4 A4 test added on 07-24 stands.

**A1/A3 — one Confirmed row the 07-24 run missed:** the **AMD–Cerebras**
disaggregated inference solution (AMD IR PR #1293, 07-23) — Helios racks paired
with the Wafer-Scale Engine, **Cerebras deploying Helios in its own data
centers**, on Cerebras Cloud in 2H26. Confirmed and new, but **no GW, no dollars,
no units** — logged as a named deployer, not a sized commitment.

**Panel: one observation, nothing due, nothing breached.** `KR-SEMI-EXP` interim
is real and appendable — Korea **July 1–20 semiconductor exports $22.11B,
+180.6% YoY** (total $54.93B, +52.3%, a July 1–20 record). `DRAM-CONTRACT` and
`NAND-CONTRACT` have nothing newer than **07-09** — verified, an honest null
rather than a skipped row. `AMD-DC-REV`, `TSMC-REV-M` and hyperscaler capex all
fall after this run. **Deferred to a live session, no sheet access:** the
KR-SEMI-EXP row and four `HBM-STATUS` event observations (SKH–Nvidia agreement,
Samsung–Broadcom MOU, Samsung 2026 HBM4 capacity commentary, AMD's contract
still unsigned as of 07-23). Standing panel proposals re-flagged, all still
awaiting Mathew: `ASML-BOOK-Q` **dead**, Google Cloud backlog (07-23),
cost-of-capital (07-27). **One new proposal (not added): an x86 server-CPU share
metric** (Mercury Research, quarterly) — A4 is the funding leg of the entire
thesis and **no panel metric reads it**; `AMD-DC-REV` sits under D3 as an
NVDA-competition read. Sourcing weakness flagged honestly: Mercury is a paid
series, citable only through trade-press relay. **Explicitly not proposed:** an
AMD-HBM-allocation metric — `HBM-STATUS` already covers it, and non-redundancy
is the bar.

**Off-thesis sweep — it found a structural gap in the dossier itself.** **AMD has
no policy driver.** A **25% Section 232 tariff on advanced computing chips** has
been in force since **2026-01-15**, and Commerce owed the President a Phase-2
report by **2026-07-01** on the data-center semiconductor market; **no published
outcome as of 07-27** (honest null on the result, Confirmed on the obligation).
NVDA absorbs this under D4; A1–A5 have nowhere to put it, so the rows went into a
visibly separate **Policy / macro — no owning driver** ledger section rather than
being filed under a driver they don't belong to. Adding a sixth driver is a
schema change for a live session. Also logged: **FOMC Jul 28–29**, ~33% odds of a
**hike**, two sessions before Aug 4 — it does **not** confound AMD's
pre-committed Aug 4 falsifier, which reads guidance content rather than price.
Bear-side searched deliberately (the 7-account roster is structurally bullish, so
its silence is a roster artifact): valuation, MI455/Helios execution, Nvidia
system-level bundling; ~$400 bear vs ~$670 bull targets. Candidate new ticker:
**Cerebras (CBRS)**, public since 2026-05-14.

**Price context corrected against daily closes.** The 07-24 entry read "AMD
~$539.69, near its June high" — wrong in both halves. **$539.69 was the 07-23
close**; AMD closed **07-24 at $521.95 (−3.29%)** and sits **−10.7% below its
52-week high of $584.73**. Sequence: 07-20 $503.57 → 07-21 $544.43 (+8.11%) →
07-22 $552.33 (+1.45%) → 07-23 $539.69 (−2.29%) → 07-24 $521.95 (−3.29%). **~5.5%
of the Advancing AI pop was given back in the two sessions after the keynote** —
the tape has been fading the Baird $1,250 / Jefferies $640 / UBS $730 raises, not
extending them. Second run in a row where an inherited price figure was wrong;
the lesson from the NVDA run held.

**Map review: Cerebras tallied at 1, no count bumped for a same-day second run.**
Cerebras proposed for two roles relative to AMD — a **new alternative-architecture
vector** in Competition (which has no wafer-scale row) and **Demand → neoclouds** —
with quarterly 10-Q disclosure as the leading metric now that it is a public
filer. It **nearly** qualified for the narrow first-appearance exception and was
deliberately denied it: its Confirmed datapoint is unquantified, so it does not
*move* a driver. Intel, CXMT, Samsung and SB Energy all reappeared in this run's
verified evidence but were **not** re-counted — the threshold counts distinct
runs as a proxy for distinct news cycles, and two same-day runs would inflate
every candidate by one for free. **No map layer was edited.**

Files touched: `wiki/pages/AMD (AMD).md` (07-27 delta section, ~20 ledger rows
including a new Policy/macro section, two in-place reconciliation markers on the
07-24 delta, conviction read, catalyst calendar, open questions 5 and 6,
`updated` → 2026-07-27), `wiki/pages/AI Infrastructure Value Chain.md`
(review-queue tally and bookkeeping notes only — **no layer was edited**),
`wiki/index.md`.
