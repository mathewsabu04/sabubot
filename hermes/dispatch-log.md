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
