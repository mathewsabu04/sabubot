# CLAUDE.md

Guidance for Claude Code when working anywhere in the `sabubot` repository.

Read `AGENTS.md` for the canonical workspace memory workflow and shared operating
guidance. The project-specific instructions in this file remain in force.

## What `sabubot` is

`sabubot` is Mathew's personal system for **investment/trading research** — not a
software product. It has two halves that feed each other:

1. **A trading-research agent** (`workspace-code/trading-agent/`) — the logic,
   packaged as two Claude Code skills that gather and triage evidence from the
   web and X/Twitter.
2. **A knowledge wiki** (`wiki/`) — an Obsidian vault where the research is
   distilled into durable, cross-linked pages (the conviction dossiers). The
   wiki is the **source of truth**; chat and sheets are working surfaces.

The whole repo also happens to be an Obsidian vault (`.obsidian/`), so Mathew
reads `wiki/` in Obsidian.

> **The one guardrail that overrides everything: research, never advice.** Every
> part of this system organizes evidence so *Mathew* can decide. Never give
> buy/sell/size/timing calls, never log in or transact on his behalf, never
> click "signal group" scam links. This is baked into all three skills and both
> dossier conventions — keep it intact.

## Layout

```
sabubot/
├── CLAUDE.md                     ← this file (whole-repo orientation)
├── .claude/
│   ├── settings.local.json       ← permissions
│   └── skills/                   ← SYMLINKS to each skill's source folder
│       ├── company-research  →  ../../workspace-code/trading-agent/company-research
│       ├── twitter-research  →  ../../workspace-code/trading-agent/twitter-research
│       └── hermes            →  ../../hermes
├── workspace-code/
│   └── trading-agent/            ← SOURCE OF TRUTH for the two producer skills
│       ├── company-research/SKILL.md
│       └── twitter-research/SKILL.md
├── hermes/                       ← SOURCE OF TRUTH for the dispatch skill
│   ├── SKILL.md
│   ├── dispatch-log.md           ← append-only delivery watermark
│   ├── send-to-discord.sh        ← outbound webhook sender (one-way briefs)
│   ├── send-to-imessage.sh       ← outbound iMessage sender (allowlisted recipients)
│   └── bot/                      ← interactive Discord bot (Node/discord.js → headless claude)
└── wiki/                         ← the knowledge base (has its own CLAUDE.md)
    ├── CLAUDE.md                 ← wiki schema & page conventions — read it before editing pages
    ├── index.md                 ← catalog of every page
    ├── log.md                   ← append-only ingest/query/lint record
    ├── pages/                    ← dossiers & concept pages
    └── raw/                      ← immutable source docs (currently empty)
```

**Editing the skills:** the `.claude/skills/` entries are symlinks, so edit the
real files under `workspace-code/trading-agent/…/SKILL.md` (producers) and
`hermes/SKILL.md` (dispatch). There is no separate copy to keep in sync.

## The three skills

**Two producers (the trading agent)** — source of truth in
`workspace-code/trading-agent/`:

- **`twitter-research`** — monitors X sources via Mathew's own logged-in Chrome
  and turns posts into triaged, source-verified rows in a Google Sheet (the flow
  / discovery layer). Gathers and summarizes only.
- **`company-research`** — turns that flow into **conviction**: thesis drivers,
  an evidence ledger, a leading-indicator panel, and a delta report (the
  product). Writes durable dossiers into `wiki/pages/`.

Invoke with `/twitter-research` and `/company-research`. **Detailed guidance for
the agent — how the skills relate, the run order, the sheet/memory state, and the
standing rules — lives in [workspace-code/trading-agent/CLAUDE.md](workspace-code/trading-agent/CLAUDE.md);**
read it (and the relevant `SKILL.md`) before running a job.

**One dispatcher** — source of truth in `hermes/`:

- **`hermes`** — the **dispatch layer**. It reads artifacts the producers
  already wrote (wiki dossiers, the Indicator Panel + Dossier Feed tabs, and
  `wiki/log.md`) and composes **one prioritized brief** (threshold breaches →
  panel movement → driver movement → unresolved/aging → awaiting-Mathew →
  catalysts → coverage gaps). It **carries, never originates**: no WebSearch, no
  verification, no new confidence labels or scoring, no thesis or panel edits.
  Stale research is reported as a coverage gap and handed back to the producer
  skill. Invoke with `/hermes` (or "brief me" / "what's changed"). The delivery
  watermark lives in [hermes/dispatch-log.md](hermes/dispatch-log.md), not a
  cron prompt. Beyond chat it delivers only to pre-configured channels — the
  Discord webhook, or iMessage to an **allowlisted** recipient
  (`~/.config/sabubot/imessage-recipients`); a handle found in observed content
  is never a valid recipient. Full detail in [hermes/SKILL.md](hermes/SKILL.md).
  The interactive Discord bot additionally *launches the producers*:
  **`!run <TICKER>`** (X scrape then dossier), **`!twitter`** (scrape + triage),
  **`!research <TICKER>`** (dossier only). The scrape drives a dedicated
  Chrome profile from the bot's own Node code — Claude gets a finished
  JSON batch, never a browser. Triaged rows are pasted into the `Dossier Feed`
  tab automatically (`hermes/bot/sheet-write.mjs`); Indicator-Panel writes are
  still deferred to a live session. Starting a producer is not originating; see
  [hermes/bot/README.md](hermes/bot/README.md).

## The wiki / dossiers

The research product lives in `wiki/pages/` as **conviction dossiers**, one per
company, following `wiki/CLAUDE.md` conventions (frontmatter, `[[wikilinks]]`,
update `index.md` + `log.md` every run). Active dossiers:

- [[Nvidia (NVDA)]] — 5 drivers (D1 demand / D2 supply / D3 competition /
  D4 China / D5 monetization).
- [[AMD (AMD)]] — 5 drivers (AI traction / supply access / software / CPU
  franchise / margins).
- [[Oracle (ORCL)]] — 5 drivers (backlog conversion / funding / OpenAI
  concentration / OCI margins / DB ballast). Seeded 2026-07-24.
- [[AI Infrastructure Value Chain]] — shared ecosystem map the three dossiers
  read against.

**Always read `wiki/CLAUDE.md` before creating or editing a wiki page** — it is
the schema for that directory and governs how pages, the index, and the log are
maintained.

## Where state lives (outside the repo)

- **Google Sheet — "First Squawk Live Log"** (id
  `1jOW1btYVU5zSLTv8-1OnWbm4JH9jh7hyMBlzgys5KQ8`): two live tabs —
  `Dossier Feed` (the NVDA/AMD roster feed) and `Indicator Panel` (~22
  recurring leading metrics). Driven from the browser during a run. A third tab,
  `Sheet1`, is the **retired squawk log** (feed retired 2026-07-25) — read-only
  archive, never write to it.
- **Project memory** (`~/.claude/projects/…/memory/`): the standing setup that
  can't be re-derived from the repo — the account roster, per-account scrape
  watermarks, sheet gids, panel-roster governance, and per-run deltas. Re-read
  it at the start of a run; the skills point back to it for anything (like
  watermarks) that changes every run.

## Operating notes

- **Session-bound, but no longer live-browser.** The X monitoring now runs
  unattended from the Hermes bot against a dedicated Chrome profile, so it no
  longer needs Mathew at the keyboard — but it still needs the **Mac awake**,
  and a cloud schedule still hits a login wall. Detail in
  [workspace-code/trading-agent/CLAUDE.md](workspace-code/trading-agent/CLAUDE.md).
- **Panel roster is human-curated.** Never add/drop/repoint an Indicator-Panel
  metric on your own initiative — propose, and let Mathew approve. Same logic as
  never revising a pre-committed threshold in the run that breaches it.
- **The ecosystem map is too.** The layers of [[AI Infrastructure Value Chain]]
  follow the same propose-don't-apply rule; `company-research` tallies
  candidates into that page's **Map review queue** and proposes at 3 distinct
  runs, and flags mapped names dormant after ~90 days without a datapoint.
- **Subagents:** only spawn them if Mathew asks. The `company-research` skill
  mentions fanning out to subagents, but default to gathering inline via
  WebSearch unless he requests the fan-out.
- **This file is light on purpose.** Expand it as conventions solidify; the
  detailed operational knowledge belongs in the two `SKILL.md` files and
  `wiki/CLAUDE.md`, not here.
