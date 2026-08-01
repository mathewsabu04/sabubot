# Trading Agent

## Project ID

`trading-agent`

## Purpose

Gather, verify, and organize trading research into durable conviction dossiers and
leading-indicator tracking. The system informs sabubot's decisions without giving
buy, sell, sizing, or timing advice.

## Status

ACTIVE

## Repository

- Remote: None; part of the outer workspace repository.
- Local path: `workspace-code/trading-agent/`
- Connection mode: INDEPENDENT
- Remote default branch: NONE

## Authoritative Files

- `workspace-code/trading-agent/CLAUDE.md`
- `workspace-code/trading-agent/company-research/SKILL.md`
- `workspace-code/trading-agent/twitter-research/SKILL.md`

## Important Commands

- Run: Invoke `/twitter-research` or `/company-research` in a compatible agent harness.
- Test: UNKNOWN

## Important Outputs

- Conviction dossiers in `wiki/pages/`.
- Source-verified flow in the First Squawk Live Log's `Dossier Feed` and `Indicator Panel` tabs.
- Per-run evidence deltas, catalyst calendars, and open questions.

## People or Roles

- `twitter-research`: X/Twitter discovery and verification workflow.
- `company-research`: company conviction dossier workflow.
- Hermes: downstream dispatch layer for the resulting research.

## Durable Facts

- This folder is the source of truth for the two research skills; harness skill entries point here rather than to copies. Source: `workspace-code/trading-agent/CLAUDE.md`
- Evidence from X cannot move a dossier driver until it passes the documented verification gate. Source: `workspace-code/trading-agent/CLAUDE.md`

## Confirmed Decisions

- Research is never personalized trading advice. Rationale: the workflows gather, verify, and organize evidence while sabubot makes decisions. Source: `workspace-code/trading-agent/CLAUDE.md`
- The indicator-panel roster and AI-infrastructure ecosystem map are human-curated; workflow runs propose changes for approval. Source: `workspace-code/trading-agent/CLAUDE.md`

## Open Questions

- Which additional companies or topics should receive durable dossiers beyond the current AI-infrastructure research pages?
