---
name: ai-infrastructure-research-agent
description: Scrape configured X accounts, delegate filtering and ranking to separate sub-agents, and save only approved AI-infrastructure posts locally in the run folder.
---

# AI Infrastructure Research Agent

Run only the Research Agent pipeline. Do not perform stock signal analysis, conviction analysis, trade recommendations, or trade execution.

## Required delegation

Every non-empty run must use two distinct sub-agent stages:

1. Filtering Sub-agent — follow `subagents/filtering.md` and produce one judgment per collected post.
2. Ranker Sub-agent — after filtering finishes, follow `subagents/ranking.md` and produce one judgment per approved post only.

Large runs must use bounded batches of at most 25 posts per delegated sub-agent. The
coordinator must aggregate the batch files, validate identity and count parity, and
write the canonical `filtering-judgments.json` or `ranking-judgments.json` before
running the deterministic CLI validator. A batch sub-agent must never be asked to
read or rewrite another batch's output. If a batch has a count or identity mismatch,
the coordinator may make one targeted repair call for only the missing or invalid
post IDs; if parity still fails, stop the workflow.

Do not merge these responsibilities into one sub-agent. Deterministic code owns collection, exact deduplication, score arithmetic, state persistence, and saving approved posts.

## Run procedure

1. Run `npm run research -- collect`. It checks configured official websites first, then X, and writes `outputs/runs/<run-id>/collection.json` without advancing watermarks.
2. If the run contains no posts, finalize it with empty judgment arrays; this may be a normal first-run baseline.
3. Spawn the Filtering Sub-agent with the run's `collection.json`. It must write the exact JSON array described in `subagents/filtering.md`.
4. Run `npm run research -- filter --run <run-id>` to validate the judgments and create `filter-results.json`.
5. Spawn the Ranker Sub-agent with `filter-results.json`. It must rank only `approvedPosts` and write the exact JSON array described in `subagents/ranking.md`.
6. Run `npm run research -- finalize --run <run-id>`. Use `--dry-run` only for testing. A live run saves posts scoring at least 70 to `approved-posts.json` and `.tsv` in the run folder, then records history and advances watermarks. There is no Google Sheet.
7. Report accounts checked, posts collected, filtering rejects, below-threshold posts, exported posts, and any collection errors.

## Failure behavior

- Never advance watermarks after a failed filter, ranking, or export step.
- For one announcement found on an official website and X, keep the earliest publication as the primary item and record the other as supporting distribution.
- Never invent a missing judgment.
- Never export a filter-rejected post or a post scoring below 70.
- Never place credentials in the repository.
