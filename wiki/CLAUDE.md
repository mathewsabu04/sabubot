# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

This is Mathew's personal LLM Wiki — a persistent, compounding knowledge base that lives inside the `sabubot` Obsidian vault. It is not a coding project. There is no build/lint/test step here; your job is to read sources and maintain markdown pages.

The purpose is broad: a general memory layer over whatever Mathew feeds into it — articles, notes, transcripts, docs, research, decisions from other parts of `sabubot` (e.g. `workspace-coding`), or anything else worth remembering. Don't assume a single domain (e.g. don't assume everything is about stocks) — take each source on its own terms and file it appropriately. Over time, distinct domains may emerge as their own clusters of pages (e.g. a "Stock Predictor Agent" cluster, a personal-goals cluster) — that's expected and fine.

## Layers

- `raw/` — immutable source documents (articles, notes, transcripts, PDFs, images). You read from here, you never edit these files.
- `pages/` — the wiki itself. You own this directory entirely: entity pages, concept pages, summaries, comparisons, syntheses. Mathew reads this in Obsidian; you write and maintain it.
- `index.md` — catalog of every page in `pages/`, organized by category, each with a link and one-line summary. Update it on every ingest.
- `log.md` — append-only chronological record of ingests, queries, and lint passes.
- `CLAUDE.md` (this file) — the schema. Co-evolve it with Mathew as conventions solidify; don't be shy about proposing edits here once a pattern repeats a few times.

## Page conventions

- One page per distinct entity or concept (person, company, idea, event, project, etc.), filed under `pages/`. Prefer several well-linked small pages over one sprawling page.
- Use Obsidian wikilinks (`[[Page Name]]`) for cross-references, not raw markdown links, so the graph view and backlinks work.
- Give every page YAML frontmatter with at least `tags` and `created`/`updated` dates, so Dataview queries and the index stay easy to generate. Add other fields (e.g. `source_count`, `status`) as they become useful — don't over-engineer this up front.
- When a new source contradicts or updates an existing page, don't just append — reconcile. Note what changed and why (e.g. "as of [source], this figure was revised from X to Y"), rather than leaving stale and new claims to coexist silently.
- Cite the originating source (link to the `raw/` file) on claims that came from a specific document, especially for anything factual/numeric.

## Operations

**Ingest.** When Mathew drops a new file into `raw/` and asks you to process it: read it, discuss key takeaways with him, write or update a summary page, then propagate updates across every entity/concept page it touches, then update `index.md`, then append an entry to `log.md`. Default to ingesting one source at a time with Mathew in the loop (he reads summaries and steers emphasis) rather than silently batch-processing many sources — ask if unsure which mode he wants for a given batch.

**Query.** When Mathew asks a question: read `index.md` first to find candidate pages, then read those pages before answering — don't try to answer from general knowledge. Cite which wiki pages the answer drew from. If the answer is substantial (a comparison, an analysis, a synthesis) offer to file it back into `pages/` as a new page rather than letting it live only in chat history.

**Lint.** When asked to health-check the wiki: look for contradictions between pages, claims superseded by newer sources, orphan pages with no inbound links, concepts mentioned repeatedly but lacking their own page, and missing cross-references. Suggest fixes rather than applying large silent rewrites — this is a good moment to loop Mathew in.

## Log format

Each `log.md` entry starts with a consistent header so it stays greppable:

```
## [YYYY-MM-DD] ingest | Source Title
## [YYYY-MM-DD] query | Short question summary
## [YYYY-MM-DD] lint | What was checked
```

`grep "^## \[" log.md | tail -5` should give the 5 most recent entries.

## Notes

- Images referenced by clipped articles: read the source text first, then view referenced images separately if they matter — don't assume you can read inline images in one pass.
- This schema is intentionally light. Expand it (new page types, new frontmatter fields, a search tool once `pages/` gets large) only once a real need shows up, and document the change here when it does.
