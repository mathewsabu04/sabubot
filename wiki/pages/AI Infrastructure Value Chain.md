---
tags: [ai-infra, value-chain, ecosystem, stocks]
created: 2026-07-19
updated: 2026-07-27
---

# AI Infrastructure Value Chain

Shared ecosystem map for company dossiers in the AI-infrastructure space.
Currently used by [[Nvidia (NVDA)]], [[AMD (AMD)]] and [[Oracle (ORCL)]]. The
point of this page: half the best evidence about any one name lives in the
numbers of the companies around it. Each layer lists who to watch and *which
metric leads*.

**Note the dual roles.** [[Oracle (ORCL)]] appears in the *demand* layer (a buyer
of NVDA/AMD GPUs) but is itself a *supplier* of that compute to OpenAI — so its
RPO/backlog is both a confirming read on NVDA/AMD demand and the chain's most
concentrated bet on the downstream "does AI capex monetize?" question.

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
| CXMT | **Competition → China domestic** (currently lists Huawei Ascend + SMIC, no memory name); arguably also **Upstream → memory** for the 2027+ supply question | DRAM share and contract-price positioning vs Samsung/Micron; post-IPO, quarterly STAR Market disclosure becomes available | 2026-07-24, 2026-07-27 | 2 | tallying |
| Samsung — **second role** | Already mapped under *Upstream → HBM memory*. Candidate for an **added Foundry/advanced-packaging role** after the Broadcom 2nm + 2.3D/2.5D MOU (07-24) | Foundry/packaging customer wins vs TSMC; 2nm external commitments | 2026-07-27 | 1 | tallying — *note: this is a layer change to an existing entry, so per the rules it is remove + add and needs both halves proposed* |
| SB Energy / SoftBank | **Demand → developers/landlords** (a layer the map does not currently have — it maps buyers and neoclouds, not the entities that build and own the campuses) | Announced campus GW + who provides the credit support | 2026-07-27 | 1 | tallying |
| Apple | **Downstream / policy-adjacent** — a memory *buyer* lobbying on export policy, not structural to an NVDA driver | — | 2026-07-27 | 1 | tallying (weak; likely to be declined) |
| **Cerebras (CBRS)** | Two, relative to [[AMD (AMD)]]: **Competition → a new "alternative architecture" vector** (the layer currently has merchant GPU / custom ASIC / China domestic and **no wafer-scale row**), and **Demand → neoclouds** (Cerebras Cloud will deploy AMD Helios in its own data centers) | Quarterly 10-Q inference/systems revenue and deployed-capacity commentary — **public filer since the 2026-05-14 IPO**, which is what makes this newly trackable | 2026-07-27 (AMD run) | 1 | tallying |

**Deliberately not tallied (2026-07-27, NVDA run):** Delta Electronics and
Infineon. Both were named only in a **Rumor**-labelled datapoint (the $2B SiC
LTA), and an unverified mention must not be able to grow the map.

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

What *is* observable now: **Amkor, AAOI, Vertiv, Eaton, Arista and Lambda** have
produced **zero** ledger datapoints across seven dense runs. That is not evidence
they stopped mattering — the 7-account feed roster is chip/AI specialists who do
not cover packaging, optics, power or networking, so their silence is a
**roster artifact**. It does mean the map's *Complements* layer and parts of
*Upstream* are currently unfed by any input. If that is still true at the October
check, the right question will be whether to source them deliberately, not
whether to drop them.

**What this does not catch:** a name only reaches the queue if it showed up in
research that already ran. Something structural that no covered source has
mentioned yet stays invisible here — the off-thesis sweep is the only guard
against that, and it is a deliberate search, not a tally.
