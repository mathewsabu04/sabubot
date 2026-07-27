# Pending sheet writes

A **staging area**, not a backlog. The triage writes its surviving rows here,
the bot validates the column count, and then pastes them into the `Dossier Feed`
tab itself — deleting the file on success, so nothing gets pasted twice.

A file left sitting here means the paste **failed** (or the rows were malformed
and the bot refused to paste them). That's your cue to look.

## Format

One file per day: `dossier-feed-YYYY-MM-DD.tsv`, tab-separated, **no header
row** (the tab already has one). Column order is the live `Dossier Feed` schema,
13 columns A–M:

```
Logged At | Post Age | Post ID | Headline | Type | Driver | Views | Link |
Comments | Source | Confidence | Price Context | Metric ID
```

`Driver` holds e.g. `NVDA · D2 supply` or `Both · D3 competition`. A blank
`Confidence` means *never verified* — not *fine*.

## Pasting one by hand

If the bot couldn't:

```bash
LC_CTYPE=UTF-8 pbcopy < hermes/pending/<file>.tsv
```

Then click the first empty cell of column A in `Dossier Feed` and `cmd+v`.

**`LC_CTYPE=UTF-8` is not optional.** Without it `pbcopy` assumes MacRoman and
every non-ASCII character lands corrupted — `·` becomes `¬∑`, curly quotes and
em dashes likewise. `pbpaste` makes the same wrong assumption in reverse, so
round-tripping through it looks fine while the real clipboard is mangled. Check
the actual pasteboard with `osascript -e 'the clipboard as text' | xxd` instead.

Delete the file once the paste has landed.
