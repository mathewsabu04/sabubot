# CLAUDE.md — Trading Agent

Guidance for Claude Code when working inside `workspace-code/trading-agent/`.
For whole-repo context see the root [../../CLAUDE.md](../../CLAUDE.md); for the
knowledge base see [../../wiki/CLAUDE.md](../../wiki/CLAUDE.md).

Use `../../wiki/index.md` as shared long-term memory when relevant; follow only
relevant links and its write workflow for durable facts, decisions, and
relationships. This project's files remain authoritative for current behavior.

## What this is

The **trading-research agent** — the logic half of `sabubot`. It gathers and
triages investment evidence from the web and X/Twitter so Mathew can build
conviction around possible large upside moves and decide for himself. It is
packaged as three Claude Code skills:

```
trading-agent/
├── twitter-research/SKILL.md    ← the feed monitor (flow)
├── company-research/SKILL.md    ← the conviction dossier builder (evidence → thesis)
├── technical-analysis/SKILL.md  ← chart confirmation packet (never a research substitute)
└── analysis-agent/SKILL.md      ← dossier + technical context → action-agent inputs
```

**This directory is the source of truth.** The repo's `.claude/skills/` entries
are *symlinks* pointing here, which is how Claude Code loads the skills — so edit
the `SKILL.md` files here directly; there is no second copy to keep in sync.

> **Overriding guardrail: research, never advice.** Gather, verify, organize —
> never give buy/sell/size/timing calls, never authenticate or transact as
> Mathew, never open "signal group" / copy-trading scam links. This is written
> into every skill; keep it intact in any edit.

## The skills and how they relate

- **`twitter-research`** — watches X sources through Mathew's own logged-in
  Chrome (the Claude-in-Chrome extension) and turns posts into triaged,
  source-verified rows in a Google Sheet. It is the **primary discovery and
  export layer**.
  **One standing setup:** the **NVDA/AMD dossier feed** (7 specialist accounts;
  every retained post triaged as driver evidence, review, or irrelevant) → the
  `Dossier Feed` tab.
  - The old tech-sector **squawk feed** (@FirstSquawk, @DeItaone) → `Sheet1` was
    **retired 2026-07-25** — dormant since 07-15, ~6% tech yield, and its rows
    carried no driver/Confidence tag so none could reach a ledger. Don't restart
    it. The breadth it was meant to give (macro/policy shocks, candidate new
    tickers) is now covered **actively** by deliberate off-thesis WebSearch
    during a `company-research` run. See "Retired: the squawk feed" in the skill.
- **`company-research`** — turns that flow into **conviction**: thesis *drivers*
  (falsifiable questions), a dated/sourced/quantified *evidence ledger*, and a
  per-run *delta report* of which drivers moved. It writes durable pages into
  `wiki/pages/`. This is the **durable research artifact** behind the feed.
- **`technical-analysis`** — reads adjusted OHLCV data and produces a
  descriptive chart packet: daily and two-hour 9/20 EMA state, RSI and volume
  context, and candidate wedges or double bottoms. It cannot create conviction,
  override research, or issue buy/sell/size/timing calls.
- **`analysis-agent`** — reads existing dossiers, ledgers, related wiki pages,
  and (when requested) a technical-analysis packet to produce a research-only
  judgment report: driver strength, freshness, confidence mix, contradictions,
  price context, technical context, and structured inputs for a future
  policy/action agent. It does **not** issue buy/sell/size/timing calls.

The simplified relationship: `twitter-research` finds and exports the flow;
`company-research` promotes only the verified, driver-relevant items into
dossiers; `technical-analysis` supplies optional chart context; and
`analysis-agent` interprets the research record first and prepares action-agent
inputs. **Every feed item must be traced to a primary/secondary source (the
verification gate) before it can move a driver** in a dossier. The X feeds are
never evidence on their own.

## Running them

Invoke with `/twitter-research`, `/company-research`, `/technical-analysis`, or
`/analysis-agent` (or just describe the task — their `description` fields
trigger them). **Read the relevant `SKILL.md` before running** — the skills
encode hard-won operational detail that is easy to get wrong: browser scrape
mechanics (X's virtualized feed, `computer`-tool scroll,
clipboard↔`pbpaste`/`pbcopy` transfer), Google-Sheets paste gotchas, the
per-account watermark discipline, the Step-5 verification gate, the Step-5c
framing check, the research-first technical gate, and the analysis/action-agent
boundary.

Order of operations for a normal run: **scrape → whole-feed triage → verify
material claims → price context → paste to `Dossier Feed` → update dossier →
report the delta → update wiki + memory.** Indicator Panel refreshes are opt-in
special-purpose work, not default run steps.

Order of operations for an analysis run: **read dossier → triage the complete
retained `Dossier Feed` → audit evidence freshness/confidence → find
contradictions, emerging risks, and new drivers → assess driver state → apply
the research gate → optionally read or create a technical packet → emit
action-agent inputs.** Technicals can raise confidence only after fresh,
strengthening research; they never rescue weakening research, and adverse
technicals never veto research-supported policy review. Analysis runs do not
create buy/sell/size/timing recommendations; the future action agent owns
policy-rule evaluation and order execution.

## Run output preference

For normal requested runs, the deliverable is the **chat read**, not an
`outputs/` report file. After a run, analyze the gathered and verified
information directly for Mathew:

- what changed since the last dossier/feed state
- new insights by driver
- names/tickers worth further research, framed as candidates/watchlist ideas,
  not buy/sell/size/timing recommendations
- confidence split, contradictions, missing datapoints, and next catalysts

Only write `outputs/` artifacts when Mathew explicitly asks for a file export or
when an automation needs a machine-readable status record. Otherwise keep durable
state in the Google Sheet and wiki, and give Mathew the concise judgment read in
chat.

## Where the run state lives

The skills are not self-contained — the parts that change every run live outside
these files:

- **Google Sheet — "First Squawk Live Log"** (id
  `1jOW1btYVU5zSLTv8-1OnWbm4JH9jh7hyMBlzgys5KQ8`): the live default tab is
  `Dossier Feed` (roster feed; gid `1605881251`). `Indicator Panel` is retained
  as a paused/reference tab; update it only when Mathew explicitly asks.
  `Sheet1` is a **retired archive** — never write to it.
  Read cheaply via the gviz `out:html` endpoint; write via
  `pbcopy` → `cmd+v`. Never run `javascript_tool` in the Sheets tab.
- **Project memory** (`~/.claude/projects/…/memory/`): the roster, per-account
  scrape **watermarks** (these change every run — re-read them at the start,
  don't trust any fixed number in a `SKILL.md`), sheet gids, panel-roster
  governance, and per-run deltas. `firstsquawk-live-log` and
  `company-research-dossiers` are the two relevant files.

## Standing rules

- **Session-bound — but no longer browser-bound (updated 2026-07-26).** The X
  scrape used to require Mathew's own logged-in Chrome driven from a live
  session. The Hermes bot can now do it unattended: `hermes/bot/x-scrape.mjs`
  drives a **dedicated Chrome profile** (`~/.config/sabubot/chrome-research-profile`)
  over the DevTools protocol, and hands Claude a finished
  JSON batch to triage. So `!twitter` and `!run <TICKER>` work from Discord.
  That profile is also signed into Google (Mathew's call, 2026-07-26), so the
  bot pastes triaged rows into `Dossier Feed` itself. What is still true: the
  **Mac must be awake**, a cloud schedule still hits a login wall, and
  **Indicator-Panel writes remain manual and opt-in**. Don't promise runs on a sleeping
  laptop.
- **Panel roster is human-curated and paused by default.** Never add, drop,
  repoint, rename, or refresh an Indicator-Panel metric on your own — *propose*,
  and let Mathew approve.
- **So is the ecosystem map.** Same rule for the layers of
  `wiki/pages/AI Infrastructure Value Chain.md`, and for a stronger reason — the
  map is *upstream* of the panel, so a mutable map could manufacture the
  ecosystem a convenient panel metric reads against. Runs tally candidates into
  the page's **Map review queue** and propose at 3 distinct runs; Mathew rules.
  See "Ecosystem map maintenance" in `company-research/SKILL.md`.
- **Subagents only on request.** `company-research` describes fanning out to
  subagents, but default to gathering inline via WebSearch unless Mathew asks
  for the fan-out.
- **Dossiers are the deliverable, not chat.** Persist evidence to the wiki
  (source of truth) and the sheet (archive); chat gets the delta read.
