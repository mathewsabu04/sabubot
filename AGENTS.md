# Workspace Overview

This outer workspace keeps shared user context, durable knowledge, and routing for
sabubot's software work, trading research, and ongoing learning. Treat connected
projects as separate contexts and follow their local instructions when working inside
them.

## Memory Reads

- Read `USER.md` when user context or working preferences matter.
- Start durable knowledge lookup at `wiki/index.md` and follow only relevant links if 
  any.

## Memory Writes

- Update `USER.md` only with compact, durable, user-confirmed information.
- For durable facts, decisions, and relationships, follow the write workflow in
  `wiki/index.md`. Use a focused clean-context subagent when supported.

## Repository Map

- `projects/index.md`: project registry and discovery map
- `projects/<project-id>.md`: stable profiles for each connected project (`hermes`, `memory`, `trading-agent`)
- `workspace-code/trading-agent-v2/`: evidence-producing trading-research and analysis workflows
- `workspace-code/day-trading/`: paper-only day trading agent for calls and puts on IWM, SPY, QQQ, NVDA, TSLA, AAPL and AMZN, following FitToFlourish's method; separate from trading-agent-v2 (see its `README.md`)
- `hermes/bot/x-scrape.mjs`: shared X scraper used by trading-agent-v2 (folder name is historical; trading-agent-v2 doesn't use the Hermes agent or Discord)
- `wiki/`: durable linked knowledge
- `skills/`: reusable procedures
- `outputs/`: reviewable deliverables
- Before work requiring current code, sync the outer tracked branch when a remote
  exists. For submodules, update to the commits pinned by the outer repository.

## Working Style

- Prefer practical, concise, execution-focused help. Answer only what was asked.
- Be proactive and proceed without routine approval; ask before external coordination,
  public actions, or handling sensitive data. Pair long answers with a visual.
- Turn ambiguous business ideas into a task queue, and concrete deliverables by
  breaking them down by default.
- Keep prompts and docs harness-agnostic: write "the agent" or "the harness."
- Work to a staff-engineering standard: prefer extendable designs and test beyond unit
  tests by running the actual end-to-end flow like a real human QA.
