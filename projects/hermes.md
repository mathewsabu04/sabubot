# Hermes

## Project ID

`hermes`

## Purpose

Compose and deliver prioritized trading-research briefs from existing artifacts. Hermes
carries evidence produced elsewhere; it does not originate research or give trading
advice.

## Status

ACTIVE

## Repository

- Remote: None; part of the outer workspace repository.
- Local path: `hermes/`
- Connection mode: INDEPENDENT
- Remote default branch: NONE

## Authoritative Files

- `hermes/SKILL.md`
- `hermes/bot/README.md`
- `hermes/bot/package.json`

## Important Commands

- Run: `cd hermes/bot && npm start`
- Test: UNKNOWN

## Important Outputs

- Ranked dispatch briefs in chat or configured delivery channels.
- `hermes/dispatch-log.md` watermark and coverage history.

## People or Roles

- Hermes: dispatch layer.
- Producer workflows: `twitter-research` and `company-research`.

## Durable Facts

- The Discord bot routes authorized channel messages between a carry-only Hermes lane, producer commands, and a general-assistant lane. Source: `hermes/bot/README.md`
- Producer commands can update research artifacts, while ordinary Hermes dispatches only read and summarize them. Source: `hermes/SKILL.md`

## Confirmed Decisions

- Research is never trading advice. Rationale: preserve a strict boundary between evidence organization and investment decisions. Source: `hermes/SKILL.md`

## Open Questions

- Is the Discord bot currently deployed and running? Source documentation describes its operation but does not confirm live status.
