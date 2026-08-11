# Index

Catalog of all pages in `pages/`. Updated on every ingest. See `CLAUDE.md` for conventions.

## Workspace

- [User Profile](../USER.md) — confirmed preferences and workspace purpose for sabubot.
- [[workspace-profile]] — workspace purpose, scope, and routing.
- [[decisions]] — durable workspace-level decisions.

## Projects

- [[Trading Research Agent]] — verified X-flow and company-dossier workflows that maintain the trading-research knowledge base.
- [[Hermes Dispatch]] — carry-only brief and delivery layer for existing trading research.

## Entities

> **Latest full run (2026-08-10, desktop fresh X intake):** all seven active
> dossiers completed with no driver-status change. META completed its first
> analysis packet from primary disclosures. Fresh roster posts were unrelated or
> duplicate coverage of the already-logged NVIDIA financing-platform
> announcement; the paywalled Maia headline remains Reported context only. The
> configured Dossier Feed URL returned Google’s "Page Not Found" response, so
> no feed row was read or written. Alpaca supplied completed adjusted
> daily/two-hour bars for NVDA, AMD, MSFT, AMZN, ORCL, and META; all remain
> research-gated. SPCX has only 39 daily / 117 two-hour completed bars, below
> the required minimums. The paper action policy returned NO_ACTION for every
> ticker; no order was submitted.

- [[Nvidia (NVDA)]] — active conviction dossier: 5 thesis drivers. Last run **2026-08-10: no driver changed status.** Six financing-platform MOUs target >$500B but remain subject to final agreements; TSMC July revenue printed NT$467.58B (+44.7% YoY). D1 remains Strengthening; D3 Weakening and D4/D5 Contested.
- [[SpaceX (SPCX)]] — active conviction dossier, updated **2026-08-10**: no driver status changed. Flight 13 added re-entry evidence but not repeatable reuse; Flight 14 remains subject to regulatory approval. S3 conversion and S5 funding/governance remain blockers.
- [[AMD (AMD)]] — active conviction dossier: 5 thesis drivers. Last run **2026-08-10: no driver changed status.** TSMC/Tower/Infineon confirm the shared chain, not AMD allocation or economics; A2 and A5 remain the binding blockers.
- [[Microsoft (MSFT)]] — active conviction dossier updated **2026-08-10**: no driver changed status. Azure's ~45% CC guide supports M1; $35.802B Q4 P&E additions, >$50B Q1 capex, and a Reported 65–70% OpenAI AI-business concentration estimate keep M3/M4 Contested.
- [[Amazon (AMZN)]] — active conviction dossier, updated **2026-08-10**: no driver status changed. AWS Q2 operating margin was ~39.3% with 37% growth, but AI-specific profitability remains undisclosed and trailing FCF is a $7.6B outflow; Z3 remains Contested.

- [[Oracle (ORCL)]] — active conviction dossier, updated **2026-08-10**: no driver status changed. Project Jupiter is physically progressing, not yet converting RPO to revenue; O2 remains Weakening and O3/O4 Contested.
- [[Meta (META)]] — active conviction dossier, seeded **2026-08-10** from primary Q2 disclosures: Q2 revenue was **$60.80B (+28%)**, while **$31.08B** of capex and **$784M** of free cash flow keep the AI-buildout return and cash-conversion questions contested.

## Research Datasets

- [[Weekly X Research Intake 2026-08-01]] — partial, author-validated X collection and verification outcomes for the standing NVDA/AMD roster; no driver moved.

## Analysis Packets

- [[Nvidia (NVDA) Analysis]] — 2026-08-10 research read: Contested; technical data unavailable.
- [[AMD (AMD) Analysis]] — 2026-08-10 research read: Contested; technical data unavailable.
- [[Oracle (ORCL) Analysis]] — 2026-08-10 research read: Contested; technical data unavailable.
- [[Microsoft (MSFT) Analysis]] — 2026-08-10 research read: Contested; technical data unavailable.
- [[Amazon (AMZN) Analysis]] — 2026-08-10 research read: Contested; technical data unavailable.
- [[SpaceX (SPCX) Analysis]] — 2026-08-10 research read: Contested; technical data unavailable.
- [[Meta (META) Analysis]] — 2026-08-10 research read: Contested; core advertising is strong, but AI capital-return and monetization evidence is insufficient.

## Concepts

- [[AI Infrastructure Value Chain]] — ecosystem map (supply/demand/competition/policy/monetization layers) with the leading metric to watch per layer; shared by AI-infra dossiers (NVDA, AMD, Oracle). Carries the **Map review queue** — candidate additions and dormancy flags staged by runs, human-approved. **Cerebras (CBRS) added to the queue 2026-07-27 (AMD run)** — first public-market wafer-scale name, and the Competition layer has no alternative-architecture row; tallying at 1, and the first-appearance exception was deliberately *not* invoked because its Confirmed datapoint is unquantified. **First real tally 2026-07-27: Intel is at the 3-run threshold and now formally proposed** (two roles — custom-ASIC competition *and* the only alternative leading-edge foundry against a one-name Upstream/Foundry row); CXMT at 2 runs, SB Energy/SoftBank and a Samsung second-role question at 1. **Dormancy: honest null** — the ledger is 8 days old, so the ~90-day window can't be evaluated until ~2026-10-17. **[2026-07-28] Two candidates now at threshold: CXMT joins Intel as formally proposed** (3 runs). Six new candidates tallied at 1, the strongest being **Shanghai Yuliangsheng/SiCarrier** — the Litho row holds **only ASML**, so the map has no way to represent substitution of that one name, which is exactly what the market priced on 07-27. Also **Celestica** (no ODM/contract-manufacture layer exists; first-appearance exception considered and **declined** — Confirmed and quantified, but D1 is already Strengthening so it moves no driver) and **Cadence** (no EDA layer; every Upstream row measures fabrication, none measures design activity). **Amkor produced its first-ever ledger datapoint** — via a scheduled earnings print, not new feed coverage, which sharpens what the October dormancy check should ask about the other five silent Complements names. **[2026-07-28 evening] Four more candidates at 1, and they expose one clear structural gap: the map has no test-and-process-control row.** **Teradyne** and **KLA** arrived the same day from the same hole in Upstream (which stops at foundry / litho / memory / packaging) — same shape as the SB Energy + BlackRock pair, so they should be ruled on together. Also **Seagate** (no storage row in Complements; its *2028 nearline allocation horizon* is longer-dated than any capex guide the map watches) and **Bloom Energy** (an addition to the *existing* data-center-power row). **No counts were bumped for the second run on the same date**, and **Sigurd** was deliberately not tallied — Rumor-only, and an unverified mention must not grow the map. **[2026-07-29] Four more candidates at 1, and the strongest is unusually clean: ARM Holdings.** The Competition layer maps accelerator rivals only and has no **CPU-architecture** vector, so no map row *or* panel metric can see Arm's data-centre gains at all — and it is the named falsifier for [[AMD (AMD)]] A4. Also **Amphenol** (no interconnect row; would be the map's first *order-book* read from a supplier that ships before the rack does), **Vertiv** (instruments the land-and-power constraint the map names but does not measure), and **FormFactor/Unimicron/Macronix** grouped as a test-and-substrate cost line — which **compounds the test-and-process-control gap Teradyne and KLA opened on 07-28**, now arriving from a third direction and overdue for a single ruling.

## Summaries

_(none yet)_

## Other
