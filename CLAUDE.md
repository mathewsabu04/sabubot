# CLAUDE.md

Guidance for Claude Code when working anywhere in the `sabubot` repository.

Read `AGENTS.md` for the canonical workspace memory workflow and shared operating
guidance. The project-specific instructions in this file remain in force.

## What `sabubot` is

`sabubot` is Mathew's personal system for **investment/trading research** — not a
software product. Its center is **Trading Agent v2**
(`workspace-code/trading-agent-v2/`), two pipelines packaged as Claude Code
skills:

1. **Research Agent** — checks official websites first, then the configured X
   accounts, filters and ranks the posts, and saves only approved posts locally in the run folder (there is no
   Google Sheet).
2. **Analysis Agent** — reads those approved posts and turns them into per-stock
   signal and summary reports (JSON + Markdown) that stay on the Mac. Nothing
   is posted to Discord, and the Hermes agent isn't used.

The whole repo is also an Obsidian vault (`.obsidian/`); `wiki/` holds durable,
cross-linked knowledge and is read in Obsidian.

> **The one guardrail that overrides everything: research, never advice.** Every
> part of this system organizes evidence so *Mathew* can decide. Analysis
> reports carry no BUY / SELL / NO ACTION label; the separate Jev Label Grok agent
> sets one. Mathew's one exception (2026-12-28): the Grok Trading Action agent buys Jev's top
> picks and sells on his selling rules without asking him (see Operating notes). It changes
> nothing for Claude or the two skills. Never
> choose size, entry, timing, target, or stop; never call a broker or create an
> order intent; never log in or transact on his behalf; never click "signal
> group" scam links. Both skills enforce this — keep it intact.

**Changing to daily iron condors (Mathew's call, 2026-12-29).** On Grok Bot, Research now runs
before the open and answers trade or skip for SPY and QQQ (`npm run premarket`), once for same-day
condors and, since 2026-12-30, once for put credit spreads about 2 weeks out, and the Analysis
and Jev Label agents are retired. Action opens and closes
paper condors and paper put credit spreads. Since 2026-12-30 the same trades can run with real money
(`npm run real`). Mathew switched both kinds on with `realMoney` in `config/condor.json` (his call,
2026-12-30). While a kind is on, Action opens and closes
them without asking him (his choice, 2026-12-30), and Trade approvals stays off. Claude never changes that switch unless Mathew asks, never merges a change to it, and never previews, places, or approves an order. Notes in this file about Jev's picks, automatic buying,
and selling rules describe the old system, saved in
the branch `saved/spreads-with-analysis-and-jev-2026-12-29`. The guardrail above still holds.

## Layout

```
sabubot/
├── CLAUDE.md                     ← this file (whole-repo orientation)
├── AGENTS.md                     ← shared workspace memory workflow & repo map
├── USER.md                       ← compact user context
├── .claude/
│   ├── settings.local.json       ← permissions
│   └── skills/                   ← SYMLINKS to each skill's source folder
│       ├── ai-infrastructure-research-agent  →  ../../workspace-code/trading-agent-v2/research-agent
│       └── ai-infrastructure-analysis-agent  →  ../../workspace-code/trading-agent-v2/analysis-agent
├── workspace-code/
│   └── trading-agent-v2/         ← SOURCE OF TRUTH for both skills
│       ├── README.md             ← setup, commands, and full workflow
│       ├── research-agent/       ← SKILL.md + subagents/ (filtering, ranking)
│       ├── analysis-agent/       ← SKILL.md + subagents/ (signal, summary)
│       ├── config/               ← accounts.json (X roster), websites.json, research.json
│       ├── src/                  ← deterministic CLI code (collect, validate, export, deliver)
│       ├── scripts/              ← run-trading-agents.mjs (one-command workflow)
│       ├── state/                ← watermarks, reviewed history, swing-paper tickets
│       ├── outputs/              ← runs/ and analysis-runs/ artifacts
│       └── test/                 ← `npm test`
├── hermes/
│   └── bot/x-scrape.mjs          ← shared X scraper (Chrome profile over CDP; folder name is historical)
├── projects/                     ← project registry (index.md + one profile per project)
├── skills/                       ← reusable procedures
├── outputs/                      ← reviewable deliverables
└── wiki/                         ← durable knowledge (has its own CLAUDE.md)
    ├── CLAUDE.md                 ← wiki schema & page conventions — read it before editing pages
    ├── index.md                  ← catalog of every page; start lookups here
    ├── log.md                    ← append-only ingest/query/lint record
    ├── pages/                    ← concept & reference pages
    └── raw/                      ← immutable source docs
```

**Editing the skills:** the `.claude/skills/` entries are symlinks, so edit the
real files under `workspace-code/trading-agent-v2/research-agent/` and
`…/analysis-agent/`. There is no separate copy to keep in sync.

## The two skills

Read `workspace-code/trading-agent-v2/README.md` and the relevant `SKILL.md`
before running a job. Run npm commands from `workspace-code/trading-agent-v2/`.

- **`/ai-infrastructure-research-agent`** —
  `npm run research -- collect` → Filtering Sub-agent → `filter` → Ranker
  Sub-agent → `finalize`. Only posts that pass filtering and score ≥ 70 are
  saved locally. Deterministic code owns collection, dedup, scoring arithmetic,
  state, and saving approved posts; sub-agents only write the judgment files.
- **`/ai-infrastructure-analysis-agent`** —
  `npm run analysis -- collect --research-run <id>` → Signal sub-agent → `signals` → Summary
  sub-agent → `finalize` (writes the report files only). The report
  sets no BUY / SELL / NO ACTION label. The Jev Label Grok Bot agent
  (`grok-bot/jev.md`, `docs/jev-plan.md`) asks TypeSafe's Jev for it and saves
  `jev/labels.json` beside the report; it needs a TypeSafe key, and no CLI code
  calls Jev. The options swing screen runs only on tickers Jev labeled BUY
  (call) or SELL (put); it refuses NO_ACTION or a missing label. Reports land in `outputs/analysis-runs/<run-id>/`.

`npm test` verifies.

Each pipeline's sub-agents are separate stages by design — do not merge them.
Missing or identity-mismatched judgments stop the run; never invent one.

## No Hermes, no Discord

Trading Agent v2 doesn't use the Hermes agent and doesn't post to Discord. The
combined `npm run trading-agents` launcher and the Discord delivery code were
removed on 2026-12-02. The only Hermes-era file left is
`hermes/bot/x-scrape.mjs`, a plain Chrome X scraper the Research Agent's X
collector imports; it doesn't call Hermes. Don't add Hermes or Discord back
without Mathew asking.

## Where state lives

- **Approved posts** — saved locally in each research run folder
  (`outputs/runs/<run-id>/approved-posts.json` and `.tsv`); the Analysis Agent
  reads them with `--research-run`. The Google Sheet was removed on 2026-12-10.
- **Watermarks & history** — `workspace-code/trading-agent-v2/state/`. They
  advance only after a successful live finalization; `--dry-run` never advances
  them. The first collection from a new account or site sets a baseline and
  exports nothing.
- **X login** — the dedicated research Chrome profile under
  `~/.config/sabubot/`. Logging in is Mathew's job.
- **Project memory** (`~/.claude/projects/…/memory/`) — standing context that
  can't be re-derived from the repo. Re-read it at the start of a run.

## Operating notes

- **Needs the Mac awake.** The Claude skill's X collection drives a local Chrome
  profile, so a cloud schedule hits a login wall. The Grok Bot agents use Grok's X
  connector instead and can move to Grok Bot's cloud computer; check the status line in
  `grok-bot/SETUP.md` section 6. Once moved, that copy is the only live one: don't run
  the pipelines on the Mac.
- **Options swing workflow trades through Robinhood on its own (since 2026-12-28).**
  Switched on 2026-12-09 (Mathew's go-ahead): `npm run swing -- screen` takes
  a bull call spread for a Jev BUY and a bear put spread for a Jev SELL from the
  saved `jev/labels.json` (debit spreads only since 2026-12-13), and refuses
  NO_ACTION, a missing label, or one under the 0.6 gate. The Grok Bot Trading
  Action agent places two-leg spread orders through the
  Robinhood Trading MCP in Mathew's Agentic account. Since 2026-12-28 (his call) it buys
  Jev's top picks without a message when `npm run swing -- approve-buy` agrees, and every
  selling rule sells without one when `approve-sale` agrees. Anything else needs his typed
  `place <TICKER>` or `close <TICKER>`. Robinhood's Trade approvals setting is off, his to
  switch; turning it on makes every order wait for him.
  The Tracker checks at 9:45 AM ET and an hour before the close.
  Each approval covers one ticket under 15 minutes old, new
  trades are capped at $900 a day, and all open trades together at $900 (his call, 2026-12-28). The CLI only validates Robinhood snapshots, builds tickets, and
  checks approvals; it cannot place orders. Claude never places, confirms, or approves an order,
  and never connects a broker to itself. Agent instructions live in
  `workspace-code/trading-agent-v2/grok-bot/`.
- **Roster and sources are human-curated.** Don't add or drop X accounts in
  `config/accounts.json` or sites in `config/websites.json` on your own
  initiative — propose, and let Mathew approve.
- **Subagents:** the skills require separate sub-agent stages for their
  judgments; follow them. Outside those, only spawn subagents if Mathew asks.
- **Always read `wiki/CLAUDE.md` before creating or editing a wiki page.**
- **Retired:** `workspace-code/trading-agent/`, the `twitter-research`,
  `company-research`, and `hermes` skills, the conviction dossiers, and the
  First Squawk sheet tabs. Don't route work to them.
- **This file is light on purpose.** Detailed operational knowledge belongs in
  the v2 `README.md`, the two `SKILL.md` files, and `wiki/CLAUDE.md`.
