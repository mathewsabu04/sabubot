---
tags: [project, trading-research, research]
created: 2026-08-01
updated: 2026-08-01
---

# Trading Research Agent

[[Trading Research Agent]] is the evidence-production system for the workspace's
trading research. It provides two complementary workflows: X/Twitter flow discovery
and company conviction dossiers.

## Workflows

- `twitter-research` monitors configured X sources, triages posts, and verifies decision-relevant claims before they influence durable research.
- `company-research` maintains company dossiers with falsifiable drivers, dated evidence ledgers, price context, catalyst calendars, and leading indicators.
- The wiki is the source of truth for dossiers; chat contains the run delta rather than replacing durable records.

## Relationships

- Produces the research consumed by [[Hermes Dispatch]].
- Maintains the AI-infrastructure dossiers and shared [[AI Infrastructure Value Chain]].
- Uses the First Squawk Live Log for the `Dossier Feed` and `Indicator Panel`; the retired `Sheet1` is not a current research input.

## Governance

- Research, never trading advice.
- Every decision-relevant datapoint requires sourcing, confidence labeling, and a framing check.
- The indicator-panel roster and ecosystem map require sabubot's approval for structural changes.

## Sources

- `workspace-code/trading-agent/CLAUDE.md`
- `workspace-code/trading-agent/company-research/SKILL.md`
- `workspace-code/trading-agent/twitter-research/SKILL.md`
- [Project profile](../../projects/trading-agent.md)
