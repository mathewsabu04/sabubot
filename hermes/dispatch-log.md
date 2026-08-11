# Hermes Dispatch Log

Append-only record of dispatches. Each entry is the delivery **watermark** — the
point in time a brief was composed up to — plus what it covered and any coverage
gaps handed back to a producer skill. Hermes reads the most recent entry at the
start of a run to decide what counts as "new". The watermark lives here, never
in a cron prompt.

## Entry format

```
## [YYYY-MM-DDThh:mmZ] dispatch | scope
- covered: <sections/names carried in the brief>
- gaps: <coverage gaps handed back, and to which producer skill> (or "none")
- channel: chat (or an approved named channel)
```

`grep "^## \[" dispatch-log.md | tail -5` gives the 5 most recent dispatches.

---

## [2026-07-24T22:45Z] dispatch | full — NVDA + AMD + ORCL, all tiers
- covered: driver movement (AMD A1 Contested→Strengthening 07-23; NVDA no-flip + open-Q6 weight; NVDA D2 broadening; AMD A4 Intel counter-punch; ORCL seeded baseline); 8 Contested items; catalysts through ~Sept; carried the "Google Cloud backlog" panel proposal + ASML-BOOK-Q dead-metric decision to Mathew
- gaps: live sheet (Indicator Panel + Dossier Feed) not pulled — needs logged-in browser, hand to /twitter-research for a live read; ORCL search-only, next update ~Sept via /company-research
- channel: chat + Discord (3 messages)

## [2026-07-25T20:10Z] dispatch | week-ahead — no driver movement since 07-24
- covered: NO driver moved (all 3 dossiers still dated 07-24); week-ahead catalysts (Jul 29 MSFT/Meta = NVDA open-Q6 falsifier + SKH earnings = Ohio tiebreaker, Jul 30 AMZN, Aug 1 Korea, Aug 4 AMD carrying A1 re-falsifier + A5 + A4 tests); 07-25 squawk-feed retirement and its written-down coverage gap; 3 awaiting-Mathew items (Google Cloud backlog panel proposal, dead ASML-BOOK-Q, Sheet1 tab rename); unchanged Contested list
- gaps: live sheet (Indicator Panel + Dossier Feed) not pulled — needs logged-in browser
- channel: iMessage to alias `mathew` (2 messages)

## [2026-07-27] dispatch | post-run brief (full run · all dossiers) — delivered to Discord thread "run both the twitter and company skills"

## [2026-07-28] dispatch | post-run brief (full run · .) — delivered to Discord thread "can you explain what twitter accounts are currently being used?"

## [2026-08-10] dispatch | post-run brief (full run · all dossiers) — delivered to Discord thread "Full run: AMD"

## [2026-08-10] dispatch | desktop /run — delivered to configured Discord webhook
- covered: NVDA, AMD, MSFT, AMZN, ORCL, SPCX; explicit unchanged conviction read; research-gate blockers; technical context; next evidence checks
- gaps: no new qualified feed row; await final NVIDIA financing agreements, AMD allocation/shipments, Maia deployment/economics, cloud cash conversion, OCI RPO-to-cash, and SpaceX conversion/reuse evidence
- channel: configured Discord webhook (1 message)
