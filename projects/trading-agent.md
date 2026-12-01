# Trading Agent

## Project ID

`trading-agent`

## Purpose

Collect and rank AI-infrastructure evidence from official websites and configured X
accounts, then turn approved posts into validated per-stock decision-support reports.
The system does not execute trades or choose sizing, entries, timing, targets, or stops.

## Status

ACTIVE

## Repository

- Remote: None; part of the outer workspace repository.
- Local path: `workspace-code/trading-agent-v2/`
- Connection mode: INDEPENDENT
- Remote default branch: NONE

## Authoritative Files

- `workspace-code/trading-agent-v2/README.md`
- `workspace-code/trading-agent-v2/research-agent/SKILL.md`
- `workspace-code/trading-agent-v2/analysis-agent/SKILL.md`

## Important Commands

- Research: `npm run research -- collect`, then `filter`, then `finalize`.
- Analysis: `npm run analysis -- collect`, then `signals`, `conviction`, and `finalize`.
- Test: `npm test`

## Important Outputs

- Approved research rows in the configured Google Sheet's `Approved Posts` tab.
- Research-run artifacts under `workspace-code/trading-agent-v2/outputs/runs/`.
- Per-stock JSON and Markdown analysis reports under `workspace-code/trading-agent-v2/outputs/analysis-runs/`.
- Optional daily Discord delivery through Hermes.

## People or Roles

- Filtering Sub-agent: applies the configured research-approval rubric.
- Ranker Sub-agent: scores approved posts and enforces the export threshold.
- Signal Sub-agent: determines stock impacts from validated approved posts.
- Conviction Sub-agent: evaluates the resulting stock-level evidence.
- Summary Sub-agent: produces the final decision-support report judgments.
- Hermes: optional downstream delivery for the combined analysis report.

## Durable Facts

- Official websites are checked before configured X accounts, and duplicate announcements retain the earliest publication as the primary item. Source: `workspace-code/trading-agent-v2/README.md`
- Watermarks advance only after successful live finalization; dry runs do not advance them. Source: `workspace-code/trading-agent-v2/README.md`
- Judgment files are schema-validated, and missing or identity-mismatched judgments stop the pipeline. Sources: `workspace-code/trading-agent-v2/research-agent/SKILL.md`, `workspace-code/trading-agent-v2/analysis-agent/SKILL.md`

## Confirmed Decisions

- This project is the user's personal Discord research workflow.
- BUY, SELL, and NO ACTION are decision-support labels rather than executable orders. Source: `workspace-code/trading-agent-v2/analysis-agent/SKILL.md`
- The system never calls a broker or creates an order intent. Source: `workspace-code/trading-agent-v2/analysis-agent/SKILL.md`
- The legacy `workspace-code/trading-agent/` implementation is retired and superseded by v2.

## Open Questions

- Which additional official websites and X accounts should be configured for collection?
