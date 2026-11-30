# Hermes

## Project ID

`hermes`

## Purpose

External agent that launches the Trading Agent v2 workflow and delivers its finalized
analysis summary to Discord. Hermes carries evidence produced by Trading Agent v2; it
does not originate research or give trading advice.

## Status

ACTIVE

## Repository

- Remote: None in this workspace; Hermes Agent is installed separately on the workstation.
- Local path: outside the repository (the `hermes` CLI; install directory resolved via
  `hermes --version`, default `~/.hermes/hermes-agent`). The only Hermes-era file left
  in this repository is `hermes/bot/x-scrape.mjs`.
- Connection mode: EXTERNAL
- Remote default branch: NONE

## Authoritative Files

- `workspace-code/trading-agent-v2/src/delivery/hermes.mjs` — Discord thread creation and delivery
- `workspace-code/trading-agent-v2/scripts/run-trading-agents.mjs` — one-command launch through `hermes chat`
- `hermes/bot/x-scrape.mjs` — shared X scraper (dedicated Chrome profile over CDP)

## Important Commands

- Combined workflow: `npm run trading-agents` (from `workspace-code/trading-agent-v2/`)
- Analysis delivery: `npm run analysis -- finalize --run <analysis-run-id> --discord`
- Check install: `hermes --version`

## Important Outputs

- A run-start thread and a `Daily Trading Summary — <date>` thread in Hermes'
  configured Discord home channel.

## People or Roles

- Hermes: launcher and delivery layer.
- Producer workflows: the Trading Agent v2 Research and Analysis Agents.

## Durable Facts

- Trading Agent v2 launches Hermes with `hermes chat` and posts through `hermes send`
  to its configured Discord home channel. Source: `workspace-code/trading-agent-v2/src/delivery/hermes.mjs`
- Report generation succeeds locally first; if Discord delivery fails, finalization
  exits with an error instead of claiming the summary was sent. Source: `workspace-code/trading-agent-v2/README.md`
- The Research Agent's X collector imports `hermes/bot/x-scrape.mjs`. Source:
  `workspace-code/trading-agent-v2/src/collection/x-collector.mjs`

## Confirmed Decisions

- Research is never trading advice. Rationale: preserve a strict boundary between
  evidence organization and investment decisions.
- The in-repo Hermes skill, dispatch log, and discord.js bot are retired; Hermes Agent
  is now an external install.

## Open Questions

- Should `hermes/bot/x-scrape.mjs` move into `workspace-code/trading-agent-v2/`, since
  it is the last file under `hermes/`?
