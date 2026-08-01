---
tags: [project, trading-research, dispatch]
created: 2026-08-01
updated: 2026-08-01
---

# Hermes Dispatch

[[Hermes Dispatch]] is the dispatch layer for the workspace's trading research. It
reads existing conviction dossiers, `wiki/log.md`, the indicator panel, the dossier
feed, and dispatch history to produce one ranked research brief.

## Role

- Carries and compresses existing evidence; it does not search, verify, score, or edit theses during a dispatch.
- Preserves source confidence labels and hedges when summarizing.
- Ranks threshold breaches, panel movement, driver movement, unresolved items, pending decisions, catalysts, and coverage gaps.

## Interfaces

- Reads the dossiers and research history maintained by [[Trading Research Agent]].
- Can send an approved brief through configured Discord or iMessage delivery paths.
- The Discord bot can launch producer workflows through `!run`, `!twitter`, and `!research`; those actions run under producer rules rather than the carry-only Hermes lane.

## Guardrails

- Research, never trading advice.
- No web research, verification, confidence reassessment, thesis edits, or panel-roster changes in a dispatch.
- External sends require the approval safeguards documented in the Hermes skill.

## Sources

- `hermes/SKILL.md`
- `hermes/bot/README.md`
- [Project profile](../../projects/hermes.md)
