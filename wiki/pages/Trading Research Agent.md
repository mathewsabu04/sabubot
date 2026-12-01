---
tags: [project, trading-research, research]
created: 2026-08-01
updated: 2026-12-01
---

# Trading Research Agent

[[Trading Research Agent]] is the workspace's v2 evidence-production and analysis
system. It separates source collection and ranking from downstream signal and
summary judgments.

## Workflows

- The Research Agent checks configured official websites before configured X accounts, then uses separate filtering and ranking passes. Only approved posts scoring at least 70 are exported (raised from 60 on 2026-12-01) to the `Approved Posts` Google Sheet.
- The Analysis Agent reads approved posts, then uses separate signal and summary passes to produce validated JSON and Markdown reports.
- Code, not a sub-agent, sets each ticker's label: BUY when a primary-source-confirmed bullish impact scores 4+ out of 5 with no bearish impact at 3+, SELL for the mirror image, otherwise NO ACTION. BUY feeds a call screen and SELL a put screen in the options swing workflow.
- As of 2026-12-01 the conviction pass was removed. Across earlier runs it produced 2 BUYs and 0 SELLs in about 55 ticker labels, because it had no scoring rubric and flagged almost every impact as needing confirmation.
- Deterministic code owns collection, deduplication, score arithmetic, schema validation, state persistence, and artifact writes; delegated agents provide bounded judgments.

## Relationships

- Research runs write under `workspace-code/trading-agent-v2/outputs/runs/`.
- Analysis runs write `analysis-report.json` and `analysis-report.md` under `workspace-code/trading-agent-v2/outputs/analysis-runs/`.
- Final analysis reports can be delivered through Hermes to one daily Discord thread.

## Governance

- BUY, SELL, and NO ACTION are decision-support labels, not orders.
- The system never chooses an account, size, entry, timing, target, stop, or order type, and it never calls a broker.
- Every factual report claim must trace to supplied post IDs and URLs.
- Watermarks advance only after a successful live export; dry runs do not advance them.

## Sources

- `workspace-code/trading-agent-v2/README.md`
- `workspace-code/trading-agent-v2/research-agent/SKILL.md`
- `workspace-code/trading-agent-v2/analysis-agent/SKILL.md`
- [Project profile](../../projects/trading-agent.md)
