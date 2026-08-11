---
tags: [ai-infra, value-chain, ecosystem, stocks]
created: 2026-07-19
updated: 2026-08-10
---

# AI Infrastructure Value Chain

Shared ecosystem map for company dossiers in the AI-infrastructure space.
Currently used by [[Nvidia (NVDA)]], [[AMD (AMD)]], [[Oracle (ORCL)]],
[[Microsoft (MSFT)]], and [[Amazon (AMZN)]]. The
point of this page: half the best evidence about any one name lives in the
numbers of the companies around it. Each layer lists who to watch and *which
metric leads*.

**Note the dual roles.** [[Oracle (ORCL)]], [[Microsoft (MSFT)]], and
[[Amazon (AMZN)]] appear in the *demand* layer as buyers of AI hardware, but
each is also a supplier of compute to downstream AI customers — so cloud growth,
RPO/backlog, and capex quality are both confirming reads on NVDA/AMD demand and
direct tests of the downstream "does AI capex monetize?" question.

**Read it relative to whichever company you're researching.** The layers are
roles, not fixed lists — a name moves between them depending on the subject:

| Layer | For [[Nvidia (NVDA)]] | For [[AMD (AMD)]] |
|---|---|---|
| Upstream | TSMC, HBM makers — allocation is largely secured | Same suppliers, but AMD **competes with Nvidia for the same scarce CoWoS/HBM** — allocation is itself a driver |
| Demand | Hyperscalers, neoclouds, sovereign | Same buyers; the question is share-of-wallet, not whether they're spending |
| Competition | AMD + custom ASICs (TPU/Trainium/MTIA) | **Nvidia** (incumbent + CUDA lock-in), Intel/ARM on CPU |
| Downstream | Does AI capex monetize? | Identical question — shared risk |

So the same datapoint can point opposite ways: "CoWoS sold out through 2026"
supports Nvidia's pricing power *and* constrains AMD's ramp.

## Upstream (supply into Nvidia)

| Layer | Names | Leading metric |
|---|---|---|
| Foundry | TSMC (TSM) | Monthly revenue (reported ~10th of each month), CoWoS advanced-packaging capacity, AI-revenue commentary on quarterly calls |
| Litho equipment | ASML | Bookings/backlog — leads foundry capacity by ~18–24 months |
| HBM memory | SK Hynix, Micron (MU), Samsung | HBM sold-out horizon, HBM4 qualification status, pricing trend |
| Packaging/substrate, optics, power components | Amkor, AAOI, Vertiv (VRT), Eaton | Constraint commentary — these choke points cap GPU shipments independent of wafer supply |

## Demand (buyers of Nvidia)

| Layer | Names | Leading metric |
|---|---|---|
| Hyperscalers | Microsoft, Amazon, Alphabet, Meta | Quarterly capex + full-year capex guidance — the single most important demand series |
| Neoclouds | CoreWeave (CRWV), Nebius (NBIS), Lambda | Backlog / contracted revenue, financing terms (a stress indicator) |
| Cloud with AI backlog | [[Oracle (ORCL)]] | RPO / OCI backlog (see its own dossier — funding + OpenAI concentration are the risks) |
| Sovereign AI | Middle East, EU, Asia programs | Announced deal sizes in $ or GPU count |

## Competition (share threats)

| Vector | Names | Leading metric |
|---|---|---|
| Merchant GPU | AMD (MI-series) | Disclosed customer wins, data-center GPU revenue |
| Custom ASICs | Broadcom (AVGO) designs; Google TPU, Amazon Trainium, Meta MTIA | AVGO custom-AI revenue + guidance; deployment scale claims |
| China domestic | Huawei Ascend, SMIC | Yield/volume reports, Chinese-government procurement mandates |

## Complements (confirm the buildout)

Networking: Broadcom, Arista (ANET), optics suppliers. Data-center power:
Vertiv, Eaton, utilities/IPPs. These confirm or contradict the capex story
from a second angle — a networking/power slowdown often shows before a GPU
slowdown is admitted.

## Policy

US BIS export controls (which Nvidia SKUs may ship to China), AI regulation,
tariffs on hardware. Policy is the layer that can reprice the whole chain in
one headline — track rule changes as dated events, not vibes.

## Downstream monetization (does the capex pay off?)

AI labs' revenue run-rates (OpenAI, Anthropic), token-consumption growth at the
clouds, enterprise adoption data. This layer decides whether hyperscaler demand
is durable or a bubble — it is the disconfirming-evidence watchpost for the
whole chain.

## Map review queue (added 2026-07-25)

This map decides what gets watched, so it is **human-curated like the Indicator
Panel roster**: `company-research` may *propose* changes, only Mathew approves
them. Nothing below is a change to the map — it is the staging area for
proposals. Full rules in "Ecosystem map maintenance" in the
`company-research` skill.

**How rows get here.** Step 8 of a dossier run tallies every name that appeared
in the run's *verified* evidence (or in the off-thesis sweep) but sits on no
layer above. A candidate becomes a formal proposal in the run report at **3
distinct runs** — runs, not datapoints, so a single loud news cycle can't grow
the map. Names already mapped are checked in the other direction: no datapoint
in ~90 days gets flagged dormant.

`Status`: `tallying` → `proposed` (awaiting Mathew) → `accepted` / `declined`.
A declined candidate keeps its row so it doesn't get re-proposed from zero.

### Candidate additions

| Candidate | Suggested layer | Suggested leading metric | Seen in runs | Count | Status |
|---|---|---|---|---|---|
| **Intel (INTC)** | Two, both relative to [[Nvidia (NVDA)]]: **Competition → Custom ASICs**, and **Upstream → Foundry** | DCAI segment revenue + the custom-ASIC run-rate figure management gives on the call (quarterly, Intel IR); for the foundry role, 18A yield + external-customer commentary on the same call | 2026-07-23, 2026-07-24, 2026-07-27 | **3** | **proposed** — at threshold |
| **CXMT** | **Competition → China domestic** (currently lists Huawei Ascend + SMIC, no memory name); arguably also **Upstream → memory** for the 2027+ supply question | DRAM share and contract-price positioning vs Samsung/Micron; post-IPO, quarterly STAR Market disclosure becomes available | 2026-07-24, 2026-07-27, 2026-07-28 | **3** | **proposed** — at threshold |
| Samsung — **second role** | Already mapped under *Upstream → HBM memory*. Candidate for an **added Foundry/advanced-packaging role** after the Broadcom 2nm + 2.3D/2.5D MOU (07-24) | Foundry/packaging customer wins vs TSMC; 2nm external commitments | 2026-07-27, 2026-07-28 | 2 | tallying — *note: this is a layer change to an existing entry, so per the rules it is remove + add and needs both halves proposed* |
| SB Energy / SoftBank | **Demand → developers/landlords** (a layer the map does not currently have — it maps buyers and neoclouds, not the entities that build and own the campuses) | Announced campus GW + who provides the credit support | 2026-07-27, 2026-07-28 | 2 | tallying — *see BlackRock/GIP below; same missing layer, arriving from a second direction* |
| Apple | **Downstream / policy-adjacent** — a memory *buyer* lobbying on export policy, not structural to an NVDA driver | — | 2026-07-27 | 1 | tallying (weak; likely to be declined) — *did not appear in the 07-28 run's evidence; not bumped* |
| **Cerebras (CBRS)** | Two, relative to [[AMD (AMD)]]: **Competition → a new "alternative architecture" vector** (the layer currently has merchant GPU / custom ASIC / China domestic and **no wafer-scale row**), and **Demand → neoclouds** (Cerebras Cloud will deploy AMD Helios in its own data centers) | Quarterly 10-Q inference/systems revenue and deployed-capacity commentary — **public filer since the 2026-05-14 IPO**, which is what makes this newly trackable | 2026-07-27 (AMD run) | 1 | tallying — *did not appear in the 07-28 run's evidence; not bumped* |
| **Shanghai Yuliangsheng / SiCarrier** | **Upstream → Litho equipment**, as a *second* name on a row that currently holds **only ASML** — and arguably also **Competition → China domestic** | Annual immersion-DUV unit shipments and named customers, vs ASML's immersion unit shipments as the denominator (ASML shipped **131** last year; the Chinese programme targets **~5 in 2026, ~20 in 2027**) | 2026-07-28 | 1 | tallying — **the strongest candidate on this table.** *What it would tell us that the map does not: the Litho row is a **one-name row**, so the map currently cannot represent the possibility of that name being substituted. 07-27 was the day the market priced that possibility (ASML −7%) and the map had nowhere to put it.* Reported, not Confirmed |
| **Celestica (CLS)** | A layer the map **does not have**: contract manufacture / ODM assembly of AI systems. Nearest existing home is *Complements*, which is scoped to networking and power | Quarterly revenue + FY guide for the Communications & Cloud Solutions segment (**+84% YoY to $3.81B in Q2-26**); a beat-and-raise here is a demand read that arrives **before** the hyperscaler capex prints | 2026-07-28 | 1 | tallying — **exception considered and declined.** Its datapoint is Confirmed *and* quantified, but D1 is already **Strengthening**, so it does not *move* a driver, and the exception's bar is "Confirmed **and** driver-moving" |
| **Cadence (CDNS)** | A layer the map **does not have**: EDA / design tools, upstream of foundry | Quarterly backlog (**record $8.1B in Q2-26**) + FY revenue-growth outlook — backlog reads **design starts**, which lead wafer starts by quarters | 2026-07-28 | 1 | tallying — *non-redundancy argument: every Upstream row today measures **fabrication**; nothing measures **design activity**, which is where custom-ASIC competition (D3) becomes visible earliest* |
| **Amphenol (APH)** | **Complements → interconnect** (the layer holds networking and power; there is no connector/cable row) | Quarterly orders and **book-to-bill** (record **$10.7B / 1.23** in Q2-26) — orders lead shipped systems, so this reads D1 a quarter earlier than hyperscaler capex | 2026-07-29 | 1 | tallying — *non-redundancy: the map's demand reads are all **buyer statements**; this would be the first **order-book** read from a supplier whose parts ship before the rack does* |
| **Vertiv (VRT)** | **Complements → power/cooling** (row exists but currently has no tracked name) | Quarterly revenue + FY guide (Q2-26 **$3.3B, +24% YoY**, guide raised) | 2026-07-29 | 1 | tallying — *directly instruments the "land and power" half of Huang's on-record constraint set, which the map names but does not measure* |
| **ARM Holdings (ARM)** | **Competition → a CPU-architecture vector.** The Competition layer maps accelerator rivals only; the rack's **CPU** socket is unrepresented | **Data-centre royalty revenue** growth (more than **doubled YoY** in Q1 FY27) | 2026-07-29 | 1 | tallying — **strongest new candidate.** *Non-redundancy is unusually clean: it is the named falsifier for [[AMD (AMD)]] A4, and AMD's 46.2% share metric is **x86-only**, so no existing map row or panel metric can see Arm gains at all* |
| **FormFactor (FORM) / Unimicron / Macronix** | **Upstream → test and substrate** | Test: FORM quarterly revenue (+32% YoY Q2-26). Substrate: Unimicron capex (raised **+58%** to NT$53.7B) | 2026-07-29 | 1 | tallying — *grouped deliberately; individually thin, but together they are the packaging/test cost line that [[AMD (AMD)]] A5 tracks and the map does not* |
| Rambus (RMBS) | **Upstream → HBM memory**, adjacent (controller/interface IP rather than the die) | Quarterly product revenue (**$99.2M, +22% YoY** in Q2-26) as an HBM4E/DDR5 attach proxy | 2026-07-28 | 1 | tallying (weak — likely redundant with the HBM makers already mapped) |
| BlackRock / GIP + HPS | Same missing layer as SB Energy below: **Demand → developers, landlords and financiers** of the campuses | Announced campus GW, ownership split, and **the spread and book cover on the project debt** (El Paso: $12.5B raised, reportedly +287.5bp, 1.6× covered) | 2026-07-28, 2026-08-10 | 2 | tallying — *the second run is NVIDIA's primary-confirmed financing-platform MOU; still no funded project or final agreement* |
| Blackstone (BX) | **Demand → AI-infrastructure finance**; the earlier downstream/private-market-mark role remains a separate weak suggestion | Final platform agreements, third-party capital raised, funded project GW, and financing spread | 2026-07-28, 2026-08-10 | 2 | tallying — *the second run is NVIDIA's primary-confirmed financing-platform MOU; the role change remains a proposal, not a map edit* |
| **Apollo / Brookfield / Goldman Sachs / KKR** | Same missing **Demand → AI-infrastructure finance** layer as BlackRock/Blackstone | Final platform agreements, third-party capital raised, funded project GW, and financing spread | 2026-08-10 | 1 | tallying — NVIDIA confirmed MOUs targeting **>$500B** collectively, but final agreements and committed capital remain pending |
| **Tower Semiconductor (TSEM)** | **Upstream / Complements → silicon photonics foundry** | Quarterly silicon-photonics revenue run rate and contracted forward revenue | 2026-08-10 | 1 | tallying — Q2 revenue **$460M (+24% YoY)**, SiPho run rate **$680M**, Q4 target **$1B**, and 2027 contracts **$1.3B** were company-confirmed; non-redundant with the map's unnamed optics bucket |
| **Infineon (IFX)** | **Complements → data-center power semiconductors** | Quarterly AI-data-center power revenue, capacity reservations, and manufacturing capex | 2026-08-10 | 1 | tallying — company-confirmed **€4.172B** Q3 revenue and very high AI-power demand; does not yet identify an active-dossier order or allocation |
| Safe Superintelligence (SSI) | **Downstream monetization** — an AI lab now partly funded by the chain's own supplier | Valuation/raise disclosures; contracted compute. Private, so leak-dependent | 2026-07-28 | 1 | tallying (weak — private, no disclosure cadence) |
| **Teradyne (TER)** | A layer the map **does not have**: **automated test equipment (ATE) / back-end test**. Upstream lists foundry, litho, memory and packaging — test is a separate choke point on *finished accelerator units* | Quarterly **Semiconductor Test segment revenue + forward guide** (TER IR). Q2-26: **$1,122M of $1,329M total, +104% YoY, Q3 guide ~21% above consensus** | 2026-07-28 (evening) | 1 | tallying — **the strongest new candidate.** *Non-redundancy: every D2 metric today reads **front-end** capacity — wafers, litho, memory. Nothing reads **back-end test**, and this batch shows it growing faster than any front-end series in the panel.* Exception considered and **declined**: the datapoint is Confirmed and quantified but D2 is already **Stable (tight)**, so it does not *move* a driver |
| **KLA (KLAC)** | **Upstream → process control / metrology**, a function distinct from the litho row (which holds only ASML) | Quarterly **Semiconductor Process Control revenue** + forward guide (KLA IR). FQ4-26: **$3.26B, +13% YoY**; Sept-quarter guide $4.0B ±$200M | 2026-07-28 (evening) | 1 | tallying — *see the note below: this and **Teradyne** are the same gap arriving twice, and should be considered together.* Also the batch's clearest **evidence-vs-price divergence** (Confirmed beat-and-raise, stock −6.18% then −7.74% AH) |
| **Seagate (STX)** | **Complements** (confirm the buildout) — the layer is currently scoped to networking and power, with **no storage row** | Quarterly nearline **exabyte shipments + allocation horizon**. FQ4-26: **~90% of exabytes to data centers; most nearline exabytes already allocated into calendar 2028** | 2026-07-28 (evening) | 1 | tallying — *non-redundancy: the allocation horizon is a **2-year forward demand commitment**, longer-dated than any hyperscaler capex guide the map currently watches* |
| Bloom Energy (BE) | **Complements → data-center power**, an **existing** row (Vertiv, Eaton, utilities/IPPs) — this is an addition to a mapped layer, not a new one | Quarterly revenue + FY guide; on-site generation capacity contracted to hyperscalers/neoclouds. Q2-26: **$1.065B, +166% YoY**, FY26 guide raised to $3.9–4.2B | 2026-07-28 (evening), 2026-08-10 | 2 | tallying — the 2026-08-10 Oracle dossier added a **Confirmed** [Project Jupiter construction-progress disclosure (Oracle, 2026-07-28)](https://www.oracle.com/news/announcement/project-jupiter-2026-07-28/) that identifies Bloom fuel cells as the campus microgrid; still below the three-distinct-run proposal threshold. *Puts a number on the **land-and-power** half of Huang's 07-24 constraint set. Weakened by a short-seller dispute over its backlog accounting and by the fact that its customer-validation claim is self-characterised.* |

**Deliberately not tallied (2026-07-27, NVDA run):** Delta Electronics and
Infineon. Both were named only in a **Rumor**-labelled datapoint (the $2B SiC
LTA), and an unverified mention must not be able to grow the map.

**Deliberately not tallied (2026-07-28 run):** **Moonshot AI** — named in a
Reported licensing row, but it is a *subject* of the D5 question rather than a
structural node, and the Downstream layer already covers "AI labs' revenue
run-rates" generically. **Volvo Penta**, **Qualcomm** and **MediaTek** — each
appeared in verified evidence, but as *read-throughs* (data-centre order mix,
consumer cost pass-through) rather than as names any driver would watch on a
cadence. Recorded so the omissions are visible rather than silent.

**The clearest structural gap on this table right now: there is no test-and-
process-control row.** **Teradyne** and **KLA** arrived on the same day from the
same hole in the Upstream layer — which lists **foundry, litho, memory and
packaging** and stops there. Both printed Confirmed, quantified beats; one grew
**+104% YoY**. Same shape as the **SB Energy / BlackRock** pair below (one
missing layer, two candidates), and if Mathew adds the layer they should be
considered together rather than one at a time.

**Bookkeeping note, 2026-07-28 evening run: second run on the same date, no
counts bumped.** This was the **second NVDA run of 2026-07-28** (morning batch at
02:00 UTC, evening batch at 23:30 UTC). Per the standing rule, the threshold
counts *distinct runs* as a proxy for *distinct news cycles*, so **Cadence,
CXMT, Intel, Samsung, SB Energy, BlackRock, Blackstone, Rambus and SSI were not
re-credited** for appearing again. The four new candidates above enter at **1**,
dated to the same run. **Deliberately not tallied from this batch:**
**Sigurd Microelectronics** — named only in a **Rumor**-labelled row, and an
unverified mention must not grow the map; **Murata, Samsung Electro-Mechanics,
Taiyo Yuden** (MLCC), **Xiaomi**, and **Kioxia** — each appeared in verified
evidence but as *read-throughs* rather than names a driver would watch on a
cadence, the same treatment given to Qualcomm and MediaTek.

**Bookkeeping note, 2026-07-28 morning run: two batches, one run, one count.** This run
scored **19 rows** — today's 8-row 02:00 UTC batch **plus 11 rows from a
2026-07-27 21:30 UTC pass that reached no ledger** (its file was still sitting
unpasted in `hermes/pending/`). Both were credited as **a single run**, not two.
The threshold counts *distinct runs* as a proxy for *distinct news cycles*, and a
recovered batch is a bookkeeping repair, not an extra cycle — crediting it
separately would hand every candidate a free +1 for a process failure.

**Two bookkeeping notes from the 2026-07-27 AMD run.**

1. **No count was bumped for a second run on the same date.** The AMD run and the
   NVDA run both landed 2026-07-27. The threshold counts *distinct runs* as a
   proxy for *distinct news cycles*, so crediting two same-day runs separately
   would inflate every candidate by one for free. Intel, CXMT, Samsung and
   SB Energy all appeared again in the AMD run's verified evidence; none moved.
2. **Cerebras nearly qualified for the narrow first-appearance exception and
   deliberately was not given it.** It is the subject of a **Confirmed** datapoint
   (AMD IR PR #1293, 2026-07-23), but that datapoint is **unquantified** — no GW,
   no dollars, no units — so it does not *move* a driver, and the exception's bar
   is "Confirmed **and** driver-moving." It tallies at 1 like anything else.

### Dormancy flags

| Mapped name | Layer | Last datapoint | Publisher quiet, or stopped mattering? | Status |
|---|---|---|---|---|
| _(none — the ~90-day window cannot be evaluated yet; see note)_ | | | | |

**Honest null on dormancy, 2026-07-27.** No name is flagged, and that is a
limitation rather than a clean bill of health. The [[Nvidia (NVDA)]] ledger was
seeded **2026-07-19**, so it is 8 days old — **no mapped name can yet have gone
90 days without a datapoint**, because the ledger has not existed for 90 days.
The earliest meaningful dormancy check is **~2026-10-17**.

What *was* observable at that check: **Amkor, AAOI, Vertiv, Eaton, Arista and
Lambda** had produced **zero** ledger datapoints across seven dense runs. That is
not evidence they stopped mattering — the 7-account feed roster is chip/AI
specialists who do not cover packaging, optics, power or networking, so their
silence is a **roster artifact**. It does mean the map's *Complements* layer and
parts of *Upstream* are currently unfed by any input. If that is still true at
the October check, the right question will be whether to source them
deliberately, not whether to drop them.

**Update 2026-07-28 — one of those six is no longer silent, and the cause is
instructive.** **Amkor produced its first ledger datapoint**: Q2-26 record
revenue **$1.90B (+25.6% YoY)**, GM 16.8%, **Q3 guide $1.95–2.05B against $2.11B
consensus**, plus a disclosed **multi-year NVIDIA advanced-packaging partnership
with an NVIDIA prepayment funding US capacity**. It reached the ledger because it
was an **earnings print** — a scheduled, self-publishing event — not because any
feed source started covering packaging. That distinction matters for the October
check: **AAOI, Vertiv, Eaton, Arista and Lambda all report too**, so if they are
still at zero then, the gap is in *what the runs go looking for*, not in whether
the names publish. Still five of six silent; the ~90-day dormancy window remains
un-evaluable until **~2026-10-17**.

**What this does not catch:** a name only reaches the queue if it showed up in
research that already ran. Something structural that no covered source has
mentioned yet stays invisible here — the off-thesis sweep is the only guard
against that, and it is a deliberate search, not a tally.
