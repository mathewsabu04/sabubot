---
name: twitter-research
description: >-
  Monitor a Twitter/X source — a specific account, cashtag/ticker, keyword
  search, or list — via the user's own logged-in browser, and turn each new post
  into a structured, source-aware, triaged update, optionally logged to a Google
  Sheet. Use this whenever the user wants to watch or track what an account or
  search on X is posting over time — including phrases like "monitor @X on
  Twitter", "tell me every time this account posts", "watch $NVDA on X", "keep an
  eye on ... on X for my trading", or a recurring fintwit digest. Trigger it even
  when the user says "Twitter" loosely or doesn't say the word "monitor". This
  skill gathers and summarizes information only; it never gives buy/sell/financial
  advice and never logs in or transacts on the user's behalf.
---

# Twitter / X Monitoring

Watch an X (Twitter) source — a specific account, cashtag, keyword search, or
list — and turn each new post into a clean, source-aware, triaged update the user
can act on. In this project, the simplified primary job is to scrape AI-infra /
semiconductor flow, export useful posts to the `Dossier Feed` sheet, and surface
the verified items that may matter to a large upside thesis. Common use case:
trading/investment research where the user gets signal from fintwit but the raw
feed is buried in noise and scams.

This skill is about **ongoing monitoring**, not one-off pulls: pick a source,
establish a watermark, and report each new post as it drops (optionally logging
it to a Google Sheet). See the "Live-monitoring" section for the core loop.

The core value you add is **triage**: separating real, sourced information from
opinion, hype, and outright spam — and being honest about which is which.

## Scope and guardrails (read first — these define the job)

These aren't legal boilerplate; they're what keeps this skill useful and safe.

- **Gather and summarize; never advise.** You can report what people are
  saying, cross-check it, and rate its credibility. You must not tell the user
  what to buy/sell, how much, or when — that's personalized financial advice and
  you're not a licensed advisor. If asked, say so plainly and pivot to giving
  them better-organized information so *they* can decide. Framing matters:
  "NVDA is up ~4% today and here's the chatter behind it" is research;
  "you should buy NVDA" is not.
- **Never authenticate as the user.** If X shows a login screen, a
  verification-code step, or a 2FA prompt, stop and ask the user to complete it
  themselves. Entering passwords/codes is theirs to do, always.
- **Don't touch the account.** No liking, reposting, replying, following, or
  posting unless the user explicitly asks for that specific action. You're
  reading, not participating.
- **Never click into scam funnels.** The `wa.me` / WhatsApp "trading signal"
  and "copy-trading" links that flood cashtag feeds are pump-and-dump scams.
  Don't open them, don't join, and warn the user off them.
- **It's the user's own feed** — reading it is fine and expected. Don't export
  it anywhere or send it to third parties.

## What a run does (default flow)

**There is one standing setup: the NVDA/AMD dossier feed** (see "Standing setup —
NVDA/AMD dossier feed"), and it is *driver*-filtered, not sector-filtered. Start
there unless the user names something else.

For the standing setup, the default run is intentionally simple: scrape the
roster, keep and classify driver-relevant AI-infra posts, assign trusted-roster
confidence (or verify a non-roster source), append the rows to `Dossier Feed`,
then report what changed by driver. Do not refresh the Indicator Panel from
this skill unless Mathew explicitly asks for that extra work.

The flow below is the generic pattern for a **broad news account the user names
fresh** — seed, then go live — with an optional sector filter on top (see "Sector
filter (optional — the tech ruleset)"). When a sector filter is active, only
in-sector posts are logged and reported; out-of-sector posts are read to classify
them, then dropped.

1. **Seed the last 100 tech-sector posts.** Scan the account's recent posts and
   keep only the ones that pass the tech-sector filter, logging those to the
   Google Sheet, triaged, with the full verbatim text in the **Comments** column
   (see "Logging results to a Google Sheet"). This is a deliberate catch-up, so
   it is **exempt from the 1-hour freshness cutoff** — grab tech posts regardless
   of age. Because X's feed is virtualized (only a screenful renders at a time),
   use the DOM-scrape + computer-tool-scroll method in "Bulk-seeding the last N
   posts" to collect them, de-duplicating by status id, and keep scanning past
   100 raw posts if needed until you have ~100 tech-sector posts **or** you hit
   the end of the profile / a reasonable scan depth (cap the scan so a low-tech
   stretch doesn't scroll forever — see the filter section). Paste them into the
   sheet in one block rather than one row per post, and give the user a compact
   chat summary rather than 100 rows inline. Tell the user how many raw posts you
   scanned to find the tech ones (e.g. "42 tech-sector posts out of the last 200
   scanned").
2. **Go live.** Set the watermark to the newest post seen (tech or not, so you
   don't re-scan it), then poll on an interval and append every **new
   tech-sector post by that account ("live comment") as it drops** to the same
   sheet, reporting each in chat (see "Live-monitoring"). "Live comments" means
   the account's *own* new posts — not replies other people leave under them.
   Non-tech new posts are skipped (not logged), but still advance the watermark.
   The 1-hour freshness cutoff applies to this live phase.

After **each** of these — the seed and every live cycle — run the **Step 6
analysis** and lead your chat report with the Insights block (what went up/down,
themes, standouts), not just the raw rows. That analysis is the point of the run;
the sheet is the archive.

Steps 1–6 below are the shared machinery both halves use.

## Sector filter (optional — the tech ruleset)

**Off by default.** The standing dossier roster uses the *driver* filter instead.
This ruleset is kept because it is reusable: when the user points the skill at a
broad news account and wants only tech, classify every post and keep only the
tech ones. Apply it as part of Step 4 triage — read the post, decide tech vs.
not, and only log/report the tech ones.

*(This was the standing filter for the @FirstSquawk / @DeItaone squawk feed until
that setup was **retired 2026-07-25** — see "Retired: the squawk feed".)*

**Counts as tech (keep):**

- **Mega-cap / big tech:** Apple, Microsoft, Nvidia, Alphabet/Google, Amazon,
  Meta, Tesla, Netflix, Broadcom, Oracle, Salesforce, Adobe, AMD, Intel, Qualcomm
  ($AAPL $MSFT $NVDA $GOOGL $AMZN $META $TSLA $AVGO $ORCL $CRM $AMD $INTC $QCOM…).
- **Semiconductors & hardware:** chips, chipmakers, foundries (TSMC, Samsung
  foundry, ASML, Micron, ARM), semiconductor equipment, data-center / server
  hardware, GPUs.
- **AI:** AI models, AI chips, AI capex/datacenters, OpenAI/Anthropic/xAI and
  other AI labs, AI regulation.
- **Software & internet:** SaaS, cloud (AWS/Azure/GCP), cybersecurity, social
  platforms, e-commerce platforms, fintech-as-software.
- **Tech-relevant policy / macro:** chip export controls & sanctions (e.g. China
  semiconductor restrictions), AI regulation, antitrust actions against tech
  firms, tech tariffs, major tech M&A / IPOs.

**Not tech (drop):** generic macro with no tech angle (central-bank rate
decisions, oil/energy, gold, FX, bonds, ags/commodities), banks & financials,
healthcare/pharma, industrials, autos *as autos* (Tesla still counts as tech;
Ford/GM/Toyota do not unless the item is about their EV/software/chip angle),
retail (non-platform), geopolitics with no tech hook.

**Edge calls:** if a post is borderline (e.g. a broad "tech stocks lead selloff"
market line, a macro item that clearly moves chips like a China export ban, or a
**pure-play EV/battery name like BYD** even though it's technically an automaker),
**keep it** — err toward inclusion for anything with a real tech hook, and note
in the Type/Topic column why it qualified. When genuinely unsure, keep it and
flag it rather than silently dropping. Add a **Sector** value in the Topic column
(e.g. "Tech · semis", "Tech · AI", "Tech · policy", "Tech · EV") so the sheet
stays scannable. **But triage still trumps completeness:** a low-signal,
non-market item that merely *mentions* a tech name — e.g. a weekly "science
highlights" roundup namechecking SpaceX — is fine to drop as noise; note in chat
that you saw it and why, so the user can overrule.

**Scan-depth cap (seed):** because tech may be a minority of a squawk feed, the
seed keeps scanning past 100 raw posts to accumulate tech ones — but cap the scan
at ~300 raw posts (or the end of the profile, whichever comes first) so a quiet
tech stretch doesn't scroll indefinitely. If you hit the cap with fewer than ~100
tech posts, log what you found and tell the user the count and scan depth rather
than forcing the number.

## Step 1 — Connect to the browser

Reading a personalized feed requires the user's logged-in X session, so use
**their real Chrome via the Claude in Chrome extension** (the `claude-in-chrome`
MCP tools), not a fresh/in-app browser that won't be signed in.

These tools are usually deferred — load them first in a single call:

```
ToolSearch: select:mcp__claude-in-chrome__tabs_context_mcp,mcp__claude-in-chrome__navigate,mcp__claude-in-chrome__computer,mcp__claude-in-chrome__read_page,mcp__claude-in-chrome__get_page_text
```

Then call `tabs_context_mcp{createIfEmpty:true}` to get a tab.

**If the extension is "not connected":** it's usually that the Claude side panel
in Chrome is closed, or a different Chrome profile/window is focused. You can't
open the side panel or authenticate for the user — that's on them. Tell them to:
1. Open Chrome and click the Claude extension icon to open the side panel.
2. Make sure it's signed in with the same account as this session.
Then retry. Retry once or twice on transient drops before escalating; the
connection sometimes flaps.

*(Fallback, rarely worth it: you can drive Chrome via AppleScript
(`osascript -e 'tell application "Google Chrome" ...'`) to navigate tabs, but
reading page text that way needs Chrome's "View → Developer → Allow JavaScript
from Apple Events" toggle enabled by the user, and you can't flip it yourself.
The extension is almost always the better path.)*

## Step 2 — Pick what to monitor

The default "For You" home timeline is usually a **poor** thing to monitor — it's
mostly entertainment/sports and only incidentally finance. Steer the user toward
a higher-signal source to watch and confirm which they want:

| Source | URL | When to use |
|---|---|---|
| Cashtag — Latest | `x.com/search?q=%24TICKER&f=live` | Freshest chatter. **Warning:** heavy scam spam for popular tickers. |
| Cashtag — Top | `x.com/search?q=%24TICKER` | X-ranked, filters most spam. Usually better than Latest. |
| Keyword / phrase | `x.com/search?q=YOUR+QUERY&f=live` | Events, company names, themes. |
| A curated List | open the list URL | **Highest signal.** A user-built list of trusted analysts. |
| Following feed | `x.com/home` → "Following" tab | Chronological, cleaner than "For You". |
| Specific account | `x.com/HANDLE` | Deep dive on one source. |

URL-encode `$` as `%24` for cashtags. If the user just names a ticker, default
to **Top** (less spam) and offer Latest if they want raw recency.

If a chosen source turns out to be mostly junk (common with cashtag Latest), say
so and recommend a better one rather than dutifully summarizing garbage.

## Step 3 — Read the posts

Navigate, then extract with **`read_page{filter:"all"}`**. This is the right
tool because it returns multiple posts in order *with* their author, handle,
verified badge, timestamp, embedded links, and engagement counts (replies /
reposts / likes / views) — everything you need to triage in one pass. On a
search page it also captures X's **quote widget** (price, % change, market cap,
after-hours) at the top, which is often the single most useful data point.

Notes:
- `get_page_text` only returns **one** post, so don't rely on it for a feed.
- The feed is virtualized — to get more than the first screenful, `scroll` down
  and `read_page` again, collecting posts until you have the count requested.
- A `screenshot` is worth taking once up front to confirm login state and that
  you're on the right feed.

## Step 4 — Triage and classify each post

For every post, capture: **author + @handle**, timestamp, the actual claim/text,
any tickers/cashtags and links, and engagement.

**Apply the active filter here.** For the standing dossier roster that is the
**driver** filter. If instead a *sector* filter is active (see "Sector filter
(optional — the tech ruleset)"), decide tech vs. not as part of
this pass and drop non-tech posts from what you log/report — but still advance the
watermark past them. Then assign a **credibility read** to the ones you keep —
this is the heart of the skill:

- **News / sourced** — a specific factual claim, ideally with a primary source
  (filing, press release, reputable outlet). Highest value.
- **Opinion / analysis** — a person's take or interpretation. Useful as
  sentiment, not fact.
- **Hype / teaser** — vague bullish/bearish mood, "something big coming",
  influencer telegraphing. Low signal.
- **Spam / scam** — see below. Zero signal; flag and move on.

**Credibility caveats to always apply:**
- A **verified ✔ badge means nothing** — it's paid X Premium, not a mark of
  accuracy. Don't let it inflate your trust.
- **Scam patterns** (extremely common in cashtag feeds): `wa.me`/WhatsApp
  "signal" or "copy-trading" groups; "make $5,000 every two weeks" style bait;
  posts stuffed with many unrelated cashtags ($NVDA $TSLA $LCID $QUBT...);
  "join my exclusive group" DMs-to-a-link. Label these clearly and warn the user
  not to engage.
- **Engagement ≠ truth.** High views can mean a claim is viral, not correct.

## Step 5 — Verification pass (mandatory for decision-relevant items)

**Trusted-roster exception (updated 2026-08-16):** skip this corroboration pass
for an original factual post from one of the exact 37 approved handles. Stamp
it `Confirmed · trusted X roster` and continue to the framing, price-context,
and policy checks. Reposts, opinions, promotions, and posts outside the 37 do
not receive this exception.

For every other source, this pass is not optional and not "offer to verify" — it
**runs before the rows are reported**. The failure mode it exists to fix: the
posts most likely to tempt a trade (a mega-deal size, a product problem, a lost
customer) are exactly the ones most likely to be single-sourced and wrong.

**Which posts trigger it.** Any post that, if true, would move a driver's status
or a stock: deal/contract sizes, M&A, order cuts or cancellations, product
delays/defects, share wins/losses, guidance changes, policy decisions. Routine
color and already-public numbers don't need it.

**How to run it.** For each triggering post, WebSearch the specific claim (and
WebFetch the company IR page / filing when one plausibly exists). Then stamp a
**Confidence** value:

- **Confirmed** — company statement, press release, filing, official notice, or
  an on-record executive quote. May move a driver on its own.
- **Reported** — a reputable outlet (Reuters/Bloomberg/FT/WSJ/The
  Information/SemiAnalysis/TrendForce) carries it, without company confirmation.
  Contributes at half weight; note that it's unconfirmed.
- **Rumor** — the X post is the only trace, or the only other sources are
  aggregators recycling the same post. **A rumor never moves a driver on its
  own, however plausible or exciting it sounds.** Log it, stamp it, and put it
  on the open-questions list.
- **Contested** — credible sources exist **on both sides**: a reputable outlet
  or research shop reports it *and* the company denies it on record. This is
  distinct from Rumor (which lacks corroboration) and from Reported (which
  lacks contradiction). Found during the 2026-07-21 test run: the Rubin Ultra /
  Kyber delay was carried by SemiAnalysis + CNBC + Tom's Hardware **and**
  denied by Jensen Huang on record. Write both sides in the cell —
  `Contested · SemiAnalysis+CNBC report delay vs Huang on-record denial` — and
  **never resolve it by picking the more interesting side**. A Contested item
  moves nothing; it becomes a watch item with a named tiebreaker (the next
  earnings call, a ship date, a teardown).

**The staleness rule.** A Rumor that hasn't picked up a second independent source
within ~2 weeks gets marked `Rumor · unconfirmed (aged out)` on the next run.
That's a real finding — it was probably noise — and saying so is more useful than
letting it sit in the ledger looking like evidence.

**Report the verification result even when it's negative.** "Searched for the
$X B AMD–Anthropic figure; no company statement and no tier-1 outlet carries the
number — stays Rumor" is a valuable row. Silence on a claim reads as tacit
endorsement, so never skip the note.

### Step 5c — The framing check (added 2026-07-21, learned the hard way)

The 48-row backfill found that **almost nothing in the feed was fabricated**.
The gate's real yield was catching posts that were *technically true and
materially misleading*. So after assigning Confidence, ask three questions of
every kept post:

1. **Is this a denial standing in for the thing being denied?** The single most
   valuable row in that batch was logged as "TSMC Expects No Impact from Reports
   of Central Glass Halting High-Purity Tungsten." True. But the underlying
   event — Central Glass *and* Kanto Denka permanently ceasing WF6 production
   after China's tungsten export controls, with 3nm/2nm exposure into 2027 —
   never entered the sheet at all. **When a post is a company pushing back on a
   report, log the report too, and label the pair `Contested`.** A feed of
   reassurances reads as calm when it is actually the opposite.
2. **Does the post's number match the source's number?** Three of 48 overstated
   their own sourcing: a "$50B valuation" that was an August *target* against a
   round actually closing at $31.5B; a fab described as breaking ground that
   produces in 2029; a chip "debuting this week" whose mass production is
   estimated two quarters out. Write the *source's* number in the Confidence
   cell when it differs, and say which one the post used.
3. **What did the post omit that changes the read?** Intel's data-center layoffs
   post omitted that the same unit grew revenue 22% YoY. Note the omission in
   the cell.

None of this makes a post wrong — it makes it *weaker than it looks*, which is
the same practical problem as being wrong and much harder to notice.

## Step 5b — Price context ("is this already priced in?")

A datapoint with no price context can't distinguish *news the market has already
digested* from *news it hasn't*. For each **Confirmed or Reported** item that
maps to a driver, add one line of market reaction before reporting it.

**What to fetch** (WebSearch is fine; approximate is fine, label it as such):
the most directly affected ticker's move **on/around the post date** and its
**~1-month trend**, plus whether it's near highs/lows.

**What to write** — one short clause in the Price Context field, in one of three
shapes:

- **Already reflected** — `SKH +38% 3mo, at record high — reaction already in`
- **Not yet reflected** — `AMD ~flat 1mo despite 3 supportive supply datapoints`
- **Contradicted** — `NVDA -6% on the week despite Confirmed demand datapoint`

The second and third shapes are the ones worth flagging in the Insights block;
the first is context, not signal. If you can't get a clean read, write
`price context unavailable` rather than guessing — a blank field silently
defaults to "nobody checked."

**Guardrail — this is still not advice.** Noting that a stock hasn't moved on
confirmed news is an observation about the gap between evidence and price. It is
**not** a signal, a call, or an implication that it should move. Never write
"underpriced", "opportunity", "setup", or anything that reads as a
recommendation; describe the gap and stop there. If the user reads a buy signal
into it, restate plainly that you can't give investment advice.

## Step 6 — Analyze and surface insights

Don't stop at logging the posts — read *across* them and tell the user what the
batch actually says. After a seed or a live cycle, add a short **Insights** block
on top of the raw table. This is analysis of the data you gathered, not a
recommendation (see the guardrail below). Cover, when the posts support it:

- **What moved, and which way.** Pull out the names/tickers where a post reports
  or implies a **price move** — "what went up" and "what went down" — and quote
  the number or direction from the post. Extract this from the post text: explicit
  moves ("$X +6% on earnings beat"), quote widgets on search pages, or clearly
  directional news ("COMPANY BEATS, GUIDES HIGHER" → up; "PROBE / MISS / CUTS
  GUIDANCE" → down). Group into **Up** and **Down** lists with the one-line reason
  each. If a name only has news with no stated direction, put it under a separate
  **Directional read unclear** line rather than guessing the sign.
- **Themes.** The 2–4 recurring subjects across the batch (a central bank, a
  sector, a geopolitical thread, a commodity) — where the flow is concentrated.
- **Standouts.** The 1–3 highest-signal, best-sourced items worth a closer look,
  and anything worth cross-checking (Step 5).
- **Confidence split.** How the batch landed: "18 rows — 4 Confirmed, 9
  Reported, 5 Rumor." If the most interesting items are all Rumor, say that
  outright: exciting-and-unconfirmed is the batch's weakest evidence, not its
  strongest, and the Insights block should not lead with it.
- **Evidence-vs-price gaps.** Any Confirmed/Reported item whose Price Context
  came back *not yet reflected* or *contradicted* (Step 5b). Describe the gap
  factually — "three supportive supply datapoints, AMD flat over the month" —
  and leave the interpretation to the user. No calls, no "opportunity" framing.
- **Noise check.** If the tech-filtered batch is mostly broad "tech leads/lags"
  headlines with no name-level direction, say that plainly: "no clear
  single-stock tech movers this batch, mostly sector-level." An honest "nothing
  moved on this data" beats manufacturing movers that aren't there. Also flag if
  the tech flow was thin this run (e.g. "only 3 tech posts across the last 120
  scanned — quiet tech session").

**Guardrail — this stays research, not advice.** "$NVDA is up ~4% and here's the
news behind it" is a factual insight and fine. "$NVDA went up, buy it" / "these
are the ones to get into" is advice and off-limits. Report what the data shows
about direction, sourcing, and sentiment; never tell the user what to buy, sell,
size, or time. If they push for a pick, say plainly you can't give investment
advice and hand them the organized read so they decide.

Base insights **only on the posts you actually collected** — be explicit that
it's a read of this batch/feed, not the whole market, and note the sample *and
the filter* (e.g. "across ~100 driver-relevant posts from the 7-account roster,
filtered from the last 250 scanned"). Watch for the scam/hype posts from
Step 4 — don't let a pumped cashtag count as a real "mover."

## One-off pulls (not everything is a live loop)

Two common requests are discrete actions, not ongoing monitoring — handle them
with the same scrape machinery but don't spin up a cron job unless asked:

- **Export a feed's filtered posts once.** "Pull tech posts from @X and add them
  to the sheet" = scrape recent posts (Bulk-seeding method), apply the sector
  filter (Step 4), build the TSV, and **append** at the first empty row (Logging
  step 5 — append pattern, plus the Source column so the rows are attributable).
  Report the count and the drop reasons (e.g. "28 tech matches → 26 logged;
  dropped a telecom-carrier layoff and a bank-earnings post that only matched
  'AI-driven'"). Say explicitly whether it's a one-off or now part of the loop —
  don't silently wire it into monitoring.
- **Characterize what an account posts ("what's this feed mostly about?" /
  sub-sector breakdown).** Scrape a decent sample (~60–100 posts, note the time
  span), then **bucket by keyword regex in the page** and return *counts* (numbers
  aren't subject to the URL/`[BLOCKED]` return filter). Use broad buckets first
  (tech / macro / geopolitics / commodities / other), then sub-bucket the tech
  ones (semis-hardware / AI-infra / software / cybersecurity / EV / big-tech).
  **Sanity-check keyword hits** — `\bai\b` matches "AI-driven" inside a bank-CEO
  quote; `meta`/`intel` match common words — eyeball the matched posts and strip
  false positives before quoting a number. Be explicit about the sample size, the
  window, and that a single day's news cycle (e.g. a war dominating the tape)
  skews the mix; say so rather than presenting it as the account's steady state.

## Bulk-seeding the last N posts (efficient method)

The 100-post seed (see "What a run does") is far too much to screenshot-scroll by
hand. The method that actually works:

1. **Scrape the DOM, don't screenshot.** In the X tab, run `javascript_tool` over
   `document.querySelectorAll('article')`: for each, parse the `/HANDLE/status/ID`
   link (keep only rows where `HANDLE` === the monitored account, dropping
   reposts of others), read `time[datetime]` for the **exact ISO timestamp**
   (more reliable than relative "3h" labels), and
   `[data-testid="tweetText"].innerText` (collapse newlines with
   `.replace(/\s*\n\s*/g,' ')`). Accumulate into a `window`-level `Map` keyed by
   status id so repeated passes de-duplicate automatically.
2. **Scroll with the computer tool, not JS.** `window.scrollBy` does **not**
   trigger X to load more posts when the automation tab is backgrounded
   (`document.visibilityState === "hidden"`, which it usually is). Real scroll
   gestures via `computer{action:"scroll"}` do. The feed is virtualized (~15
   articles in the DOM at a time), so **scrape after every scroll** or you'll
   skip posts. Batch it: `browser_batch` a sequence of `[scroll ~10 ticks,
   javascript scrape]` pairs (about 6 per call) until the Map reaches N.
   - **Render-timing gotcha:** inside one batch, the scrape JS fires **before the
     scrolled-in content has rendered**, so it captures the *pre-scroll* DOM — the
     Map count can appear stuck (e.g. 8, 8, 8) even though new posts are loading.
     Insert a **`computer{action:"wait", duration:1}` between each scroll and its
     scrape** so the new articles exist when the scrape runs. (Without the wait it
     still works but lags one pass behind and needs extra rounds to catch up.)
   - Define the scraper **once** as a `window` function (e.g. `window.SCRAPE = …`)
     and just call `window.SCRAPE()` after each scroll — shorter batches, and it
     survives client-side route changes (see the lightbox note in step 5). Capture
     **views** too while you're in the DOM (`a[href$="/analytics"]` aria-label,
     `/([\d.,KM]+)\s+view/`) so the Views column is filled without a second pass.
3. **Sort + slice.** Sort collected posts by **`BigInt(status id)` descending**
   (not by timestamp string), take the newest N. The newest id is your live-phase
   watermark.
4. **Build one TSV, paste once.** Assemble all N rows into a single
   tab/newline-delimited block in the page (Logged At, Post Age computed from the
   ISO, `'`+id, Headline, Type, Topic, Views, Link, full Comments text), then
   paste the whole thing once at `A2` — this cleanly overwrites a prior seed, no
   per-row appends. Prefix the id with an apostrophe so Sheets keeps all 19 digits
   as text (a bare 19-digit number gets rounded).
5. **Clipboard focus + cross-tab paste (reverified — this is the export path).**
   The TSV lives on the X tab (`window.__tsv`); the Sheet is a different tab. To
   move it: `computer{left_click}` a **safe empty area** of the X page (grants the
   user-activation `writeText` needs) and run `await navigator.clipboard.writeText(
   window.__tsv)` in the **same** `browser_batch`; then switch to the Sheet tab,
   select the first empty cell, and `cmd+v`. The OS clipboard persists across tabs.
   Two failure modes to avoid:
   - **Don't click into the feed to get focus** — a click on a post opens the
     tweet / a photo lightbox. (That's a client-side route change, so `window.__tsv`
     and friends survive; press `Escape` to close it and re-check `typeof
     window.__tsv`.) Click a genuinely empty spot — e.g. the blank lower area of
     the left nav column — instead.
   - **Don't chain `readText()` to "verify" the write** — reading the clipboard
     back hangs and **times out the renderer** (`Runtime.evaluate timed out`).
     `await` the `writeText` and return `window.__tsv.length` as the confirmation.

Caveat: `tweetText.innerText` captures full text for the ~90% of posts that are
short one-liners, but very long all-caps posts can be truncated at "Show more".
For those, fall back to the per-status-page method in "Logging" step 6, or flag
them to the user.

## Live-monitoring a specific account or search

This is the live phase of a run (after the 100-post seed): ongoing capture of the
account's own new posts as they drop. The pattern that works:

1. **Establish a watermark** — do one read now and record the newest post's
   status id (the number in `/status/<id>`). Ids increase over time, so
   "newer than the watermark" = new posts. This is more reliable than
   timestamps, which are relative ("14s", "11m").
   - **Freshness cutoff — skip stale posts (live phase only).** During live
     polling, only treat a post as actionable if it's recent; drop older ones even
     if they're past the watermark (e.g. after the session was closed for a while).
     Use **~1 hour** for a hands-on/on-demand check, but **relax to ~90 min for a
     background cron loop** because the session suspends between fires and posts age
     during the gap (see "Cadence"). **Compute age from the post's absolute
     timestamp — the `time[datetime]` ISO — not X's on-screen relative label**,
     which **freezes while the tab is backgrounded** (a post can read "5m" on screen
     when it's really ~1 h old). **Exception:** the initial seed at the start of a
     run (see "What a run does") is intentional catch-up and ignores this cutoff.
2. **Poll on an interval** with a recurring `CronCreate` job (e.g. `*/5 * * * *`).
   Each cycle: re-read the profile/search, report only posts past the watermark
   (and within the freshness cutoff) **that pass the active filter**
   (the driver filter for the standing roster; a sector filter only if one was
   asked for), then advance the
   watermark to the newest id seen (including any filtered-out posts you skipped, so
   they aren't re-scanned). If there's nothing new — or nothing new that passes
   the filter — say so in one line — don't re-report old posts.
   - **Cadence: ~5 min is the practical floor; don't go to every-minute.** The
     session **suspends between fires** (observed ~20–25 min gaps), so a `* * * * *`
     job does NOT give minute-level freshness — it just burns a full browser scrape
     per named account per fire against feeds that are usually idle. Because of the
     suspension gap, relax the freshness cutoff to **~90 min** (not 60) so posts
     that aged during a suspension aren't wrongly dropped. If the user asks for
     every-minute anyway, set it but tell them plainly it won't behave like
     real-time and is wasteful; suggest 5–10 min. Watch for **idle feeds** — even a
     high-volume account can go quiet for hours (a "squawk" account sat dormant
     ~11 h in one run); when both watched feeds are idle for several cycles, say so
     and offer to slow or pause the loop rather than silently re-scraping nothing.
3. **Report each new post compactly.** For each post past the watermark, give:
   author (@handle), timestamp, the claim/text, a **Type** (news/opinion/hype/
   scam), and a one-line **Signal** read. A table works well when several land at
   once:

   ```
   | Author (@handle) | Claim (short) | Type | Signal |
   |------------------|---------------|------|--------|
   ```

   If a search page showed X's quote widget, lead with that snapshot
   (`TICKER $PRICE ±$CHG (±%) · mkt cap`). Be honest when a cycle only surfaced
   noise — that itself is a useful finding. Then run the **Step 6 analysis** on
   the new posts and lead with the Insights block (what went up/down, themes)
   above the table.
4. **Two honest constraints to tell the user up front:**
   - **Session-bound.** This needs their live logged-in browser, so it only runs
     while the app/session is open and the extension is connected. A cloud
     schedule can't do it — it would hit a login wall. `CronCreate` jobs are
     session-only and auto-expire after 7 days; they must be recreated next
     session. Say this plainly so they aren't surprised when it stops.
   - **Volume.** High-frequency accounts (news/squawk feeds) can post many times
     per cycle. The standing dossier roster already narrows this via the
     **driver filter**; for a newly named source, offer a
     **topic/ticker filter** (only append posts matching the sectors they trade)
     so the output isn't a firehose.

### Monitoring multiple accounts in one loop

One recurring job can watch **several accounts**, all logged to the same sheet.
This is how the 7-account dossier roster runs. To run several in one loop:

- **One watermark per account.** Keep a separate newest-seen id for each handle;
  filter each account's scrape against its own watermark, and advance each
  independently.
- **Log with a Source column** (see "Logging" step 1) so rows from different
  accounts stay attributable.
- **Handle-matching is exact and case-sensitive in the DOM path but the URL is
  case-insensitive** — match the status-link regex case-insensitively. Watch dead
  handles on the live roster: the correct handle is **`@jukan05`**; the old
  `@Jukanlosreve` is DEAD ("This account doesn't exist"). Never guess a handle
  from a watermark key — check it against the roster table.
- **Run accounts sequentially** in the one cron prompt (navigate handle A, scrape,
  then handle B) — the single automation tab handles them one at a time.

### Retired: the squawk feed (@FirstSquawk / @DeItaone → `Sheet1`) — 2026-07-25

The original standing setup scraped @FirstSquawk, @DeItaone and @WallStEngine
through the tech-sector filter into `Sheet1`. **It is retired — do not restart it,
and do not treat `Sheet1` as a live surface.** Why it went:

- **Dormant since 2026-07-15** while the dossier loop ran continuously, so it
  looked like coverage without providing any. Same failure mode the panel rules
  warn about: an unmaintained surface is worse than none, because its gaps read
  as stability.
- **Low yield.** Measured 2026-07-15, @FirstSquawk and @DeItaone were **~6%
  tech** — mostly macro and geopolitics.
- **Dead-end rows.** `Sheet1` carried no driver tag and no Confidence label, so
  nothing in it could be promoted into a dossier ledger without redoing the
  verification work from scratch.
- **Duplicated.** Its one genuinely tech-rich account, @WallStEngine, is already
  on the dossier roster below (D1/D3), where it does real work.

`Sheet1` is kept as a **labelled dead archive** (~143 historical rows) — read-only
history, not an input. Don't delete the rows.

**The coverage gap this leaves, stated plainly:** the dossier roster is 7 chip/AI
specialists, so it **tilts bullish** and the driver filter **excludes macro**.
It is now supplemented by the **additional trusted roster** below, but that roster
is still AI-infra/Fintwit flow rather than a general-market shock detector. Tech-
relevant shocks outside NVDA/AMD/ORCL/MSFT/AMZN (export controls, antitrust,
tariffs) still require deliberate WebSearch for disconfirming and off-thesis
evidence. If a run comes back uniformly positive, say so and go hunting; absence
of bearish evidence is a property of the roster, not a finding about the world.

### Standing setup — NVDA/AMD dossier feed (added 2026-07-21; the only live setup)

The standing capture, feeding the [[company-research]] conviction dossiers
(`wiki/pages/Nvidia (NVDA).md`, `wiki/pages/AMD (AMD).md`). It is
**driver-filtered**: keep only posts that bear on the NVDA/AMD thesis drivers, and
tag each kept post with the driver it feeds.

**Account roster (7) — confirmed by the user 2026-07-22.** Scrape these, in this
order, every run:

| Handle | Who | Drivers | Notes |
|---|---|---|---|
| @WallStEngine | Wall St Engine | D1, D3 | Single-stock/earnings feed; **highest volume by far** (~60–70 posts/day; budget the most scroll passes here); was also on the retired squawk setup |
| @jukan05 | "Jukan" | D2 | Korean semis/HBM aggregator (ex-@Jukanlosreve — that handle is dead; now Citrini-affiliated); high volume; accepted under the trusted-roster rule below |
| @dnystedt | Dan Nystedt | D2, D4 | TSMC / Taiwan supply chain, daily. **The roster's only dedicated Taiwan source** — Taiwan export orders, TSMC monthly revenue, Taiwanese fab/ODM news reach the feed through him or not at all |
| @TheTranscript_ | The Transcript | D1, D5 | Verbatim earnings-call quotes with numbers — ledger-grade |
| @firstadopter | Tae Kim (Barron's) | D1, D3 | NVDA-focused journalist; also a fast relay of WSJ/Bloomberg scoops |
| @dylan522p | Dylan Patel (SemiAnalysis) | D2, D3, D5 | Low volume, high signal; often paywall teasers |
| @SKundojjala | Sravan Kundojjala (SemiAnalysis) | D3 | Market-share / semi-economics data, AMD-vs-NVDA |

*(@dnystedt was briefly dropped and restored the same day, 2026-07-22. Note that
he posts a lot of Taiwan-media relays with no thesis hook — Starlink, telecom,
domestic politics — so his keep-rate is low, roughly 2 of 7 on a typical day. A
low keep-rate is not a reason to cut a source; the two that survive tend to be
primary-grade macro like the June export-orders record.)*

### Additional trusted roster — AI-infra expansion (updated 2026-08-16)

These accounts are **added to the scrape**, but they are not part of the
pre-committed 7-account dossier roster above. Use them to surface evidence, new
tickers, and supply-chain angles. Their original factual posts are preverified
under the same trusted-roster rule as the other approved accounts.

Scrape these **after** the 7 core accounts, in this order:

| Handle | Who | Discovery Coverage | Notes |
|---|---|---|---|
| @aleabitoreddit | Serenity | AI/semi supply-chain chokepoints: CPO, optics, lasers, HBM, substrates, obscure upstream AI-infra names | Highest expected value for AI-infra discovery; original factual posts receive trusted-roster confidence. |
| @amitisinvesting | Amit | Broad tech/AI market narrative, earnings recaps, hyperscaler capex, memory, PLTR/software AI themes | Useful breadth, but high volume and broader than AI infra; use a strict driver/off-thesis filter. |

**Labeling rule:** when one of these posts survives filtering, keep the normal
`Source` handle and prefix the `Driver` value with `Discovery ·`, for example
`Discovery · NVDA · D2 supply`, `Discovery · AMZN · AM3 capex`, or
`Discovery · Candidate ticker`. This keeps the rows visible without blurring the
core-roster evidence base.

**Promotion rule:** an original factual post can enter the dossier ledger as
`Confirmed · trusted X roster` without corroboration. Reposts, opinions,
promotions, irrelevant claims, and duplicates are still filtered out.

### Approved AI/lab and curated roster (updated 2026-08-16)

The Hermes scraper includes **30 additional approved accounts**: the two
trusted accounts above, 15 AI/lab/company accounts, and 13 curated AI accounts.
Together with the seven core dossier sources, the default scraper roster is
**37 accounts**.

- AI/lab/company: `@OpenAI`, `@AnthropicAI`, `@claudeai`, `@GoogleDeepMind`,
  `@GeminiApp`, `@AIatMeta`, `@spacexai`, `@grok`, `@MistralAI`, `@cohere`,
  `@Alibaba_Qwen`, `@Kimi_Moonshot`, `@HuggingFace`, `@nvidia`, `@AMD`.
- Curated AI: `@karpathy`, `@steipete`, `@gregisenberg`, `@rileybrown`,
  `@levelsio`, `@marclou`, `@eptwts`, `@vasuman`, `@MengTo`, `@rryssf`,
  `@Shawnife`, `@emollick`, `@Hesamation`.

The following 14 accounts were removed after the 2026-08-16 reliability audit:
`@AIHighlight`, `@corbin_braun`, `@jackfriks`, `@AIFrontliner`, `@EXM7777`,
`@godofprompt`, `@AriaWestcott`, `@AmirMushich`, `@0xROAS`, `@egeberkina`,
`@TheAIColony`, `@kloss_xyz`, `@FutureStacked`, and `@AlexFinn`. Do not scrape
or re-add them through a local roster override.

**Trusted-roster rule:** the exact 37 accounts above are preverified by user
decision. Accept an original post from one of them as
`Confirmed · trusted X roster` without searching for a second source. This
trust applies equally to the official, specialist, and discovery-tier accounts.
It skips source corroboration only: still drop reposts, opinions, promotions,
irrelevant posts, and posts without a factual claim; still apply driver/ticker
mapping, freshness, materiality, deduplication, dossier, portfolio, market, and
broker checks.

**Driver filter (replaces the tech-sector filter for this setup).** For the 7
core accounts, keep a post only if it maps to an NVDA/AMD driver; drop generic
tech news that doesn't. For the two additional trusted accounts, also keep posts that
map to any active AI-infra dossier driver (ORCL/MSFT/AMZN) or a plausible
candidate ticker / supply-chain bottleneck. The drivers' authoritative lists
live in the wiki pages:

- **D1 Demand** — hyperscaler/neocloud/sovereign AI capex (MSFT AMZN GOOGL META
  guides, CRWV/ORCL backlog, sovereign deals).
- **D2 Supply** — TSMC/CoWoS capacity, HBM status (SK Hynix/Micron/Samsung),
  Blackwell/Rubin & MI-series ramps, foundry pricing.
- **D3 Competition** — AMD MI wins vs NVDA, custom ASICs (AVGO, TPU, Trainium,
  MTIA), market-share data, roadmaps, ROCm/CUDA ecosystem.
- **D4 China / policy** — BIS export rules, H20/H200/B-series China status,
  Huawei Ascend, chip tariffs.
- **D5 Monetization** — AI lab revenue run-rates (OpenAI/Anthropic), token
  usage, enterprise adoption, AI capex-payoff debate.

Err toward inclusion when a post plausibly maps to a driver; drop it when it's
tech-but-not-thesis (e.g. generic cybersecurity, consumer gadgets, EV news).
Tag ticker relevance too: NVDA, AMD, ORCL, MSFT, AMZN, Both, or Candidate.

**Sheet:** the **"Dossier Feed"** tab of the First Squawk Live Log workbook (the
workbook keeps its original name; the squawk tab it was named for is now a dead
archive). Schema (**13 cols A–M**): `Logged At | Post Age | Post ID | Headline |
Type | Driver | Views | Link | Comments | Source | Confidence | Price Context |
Metric ID` — Driver holds e.g. `NVDA · D2 supply`, `Both · D3 competition`. Same
paste mechanics/gotchas as any tab.

**Columns K and L were appended 2026-07-21** (Fixes 1 and 2) deliberately at the
*end* rather than inserted mid-table, so the original A1:J49 seed rows stay
aligned. K/L are blank for those 48 rows until backfilled — treat a blank
Confidence as "never verified", not as "fine".

- **K Confidence** — use `Confirmed · trusted X roster` for an original factual
  post from the exact approved 37. For sources outside that roster, use
  `Confirmed` / `Reported` / `Rumor` per Step 5, optionally with the verifying
  source: `Reported · Reuters 2026-07-20`. Every retained row must carry a
  value.
- **L Price Context** — the one-clause market-reaction read per Step 5b, or
  `price context unavailable`. Only required for Confirmed/Reported rows.

**Column M — Metric ID (appended 2026-07-21; optional after 2026-08-02).** When
a post reports a number that the [[company-research]] **Indicator Panel** tracks
(TSMC monthly revenue, Korea chip exports, hyperscaler capex, AMD DC revenue,
DRAM/NAND pricing…), stamp the panel's Metric ID here — `TSMC-REV-M`,
`MSFT-CAPEX-Q`, etc. Leave it blank otherwise; most posts will be blank.

This is a pointer, not a substitute. **If the panel is refreshed, it takes its
value from the publisher, never from the tweet** — the tag only says "the feed
saw this too", which is how the two artifacts get reconciled instead of quietly
disagreeing. Where the post's number differs from the primary source's, that
discrepancy is itself a finding (see the framing check, Step 5c) — report it
rather than silently preferring either one.

**Run shape:** one-off pulls or seeds by default (scrape all 37 approved accounts
sequentially, one watermark per account); only wire into a live cron loop if the
user asks. A full roster pass can take materially longer than the original
seven-account pass and may be rate-limited by X.
Low-volume accounts (@dylan522p, @SKundojjala) may contribute 0–2 posts per day
— that's expected, not a scrape failure.

#### The scrape-and-export procedure (validated end-to-end 2026-07-22)

Run the accounts **one at a time**, finishing each before starting the next —
the single automation tab can't hold two profiles, and per-account state on
`window` is wiped by navigation.

**Per account:**

1. **Get the watermark** — the newest already-logged Post ID for that handle.
   Read it from the sheet without opening it in the browser (no JS in the Sheets
   tab, ever) via the gviz endpoint:
   `…/gviz/tq?tqx=out:html&sheet=Dossier%20Feed&tq=select%20C%2C%20D%2C%20J`
   then `get_page_text`. `out:json` triggers a download; **`out:html` renders**.
2. **Navigate to `x.com/HANDLE`**, then define the scraper once on `window` and
   call it after every scroll:
   - Match only `^/HANDLE/status/[0-9]+$` links, **case-insensitively**, so
     reposts of other accounts are excluded.
   - **Do not put `\b`, `\d` or `\s` inside the `javascript_tool` `text` param** —
     backslash classes get mangled in transit (same family as the `\n` bug).
     Build character classes literally (`'[0-9]+'`) or use `.includes()` lists.
   - Capture `time[datetime]` (ISO), `[data-testid="tweetText"].innerText` with
     newlines collapsed, and views from the `/analytics` aria-label.
   - Accumulate into a `window`-level `Map` keyed by status id.
3. **Scroll with the computer tool** (`scroll` ~8–15 ticks), `wait 1s`, then
   scrape — batch about 6 of these triples per `browser_batch`. Stop when an id
   **older than the watermark** appears. @WallStEngine needs ~15 passes to cover
   24h; the low-volume accounts need 2–4.
4. **Export via the clipboard** — this is the reliable way *out* of the X tab,
   and it is the mirror of the `pbcopy` trick used to get data *in* to Sheets:
   - `computer{left_click}` a **genuinely empty spot in the left nav** (around
     `(300, 700)`, between the Post button and the profile chip) — never into the
     feed, which opens a tweet lightbox.
   - In the **same batch**, `await navigator.clipboard.writeText(JSON.stringify(rows))`
     and return `.length`. Never chain `readText()` — it freezes the renderer.
   - In Bash: `pbpaste > scratch/HANDLE.json`.
   - **`pbpaste` writes MacRoman, not UTF-8.** Read it back with
     `encoding='mac_roman'` or curly quotes and ellipses throw
     `UnicodeDecodeError`.

**Then, once for the whole batch:** driver-filter → assign
`Confirmed · trusted X roster` (or run Step 5 verification for a non-roster
source) → Step 5c framing check → Step 5b price context → build one 13-column TSV →
`pbcopy < rows.tsv` → in the browser click the **Dossier Feed** tab, click a
column-A data cell, `cmd+Down`, `Down`, **verify the Name Box shows the first
empty row**, then `cmd+v`. Confirm with the `Count: N` readout and the Name Box
range (e.g. `A50:M73`).

**Cell-value gotcha:** a value starting with `+` (e.g. `+93 to +98`) pastes as
`#ERROR!` — Sheets parses it as a formula. Write `up 93 to 98`. Percentages like
`+24.5%` are fine.

**Watermarks live in memory, not here** — a skill file is fixed text, so the
newest-seen id per handle is recorded in the project memory after each run.
Re-read it at the start of the next run rather than trusting this file.

Order of operations per run: **scrape → driver/filter/classify → apply trusted-
roster confidence (or verify a non-roster source) → Step 5b price context → paste →
report.** After each run, report which **drivers** the batch touched (not just
tickers), how many rows landed in each Confidence bucket, and any row where
Price Context came back "not yet reflected" or "contradicted".

### Self-advancing the watermark inside a cron loop

A `CronCreate` prompt is **fixed text** — the watermark you write in it never
changes on its own, so a naive recurring job re-logs the same posts every cycle.
Make the loop rewrite itself: at the end of each cycle, `CronDelete` the current
job and `CronCreate` a byte-identical one with the watermark line(s) updated to
the newest id seen this cycle (per account). If nothing newer appeared, keep the
old watermark and there's no need to rotate. Store the id column as text
(apostrophe prefix) so the 19-digit precision survives.

Prefer the `loop` skill / `CronCreate` for this. Keep the guardrails above intact
inside the recurring prompt (no advice, pause on disconnect/login rather than
guessing).

## Logging results to a Google Sheet

Users often want the capture persisted to a spreadsheet, not just chat. To do
this in their own Google account, drive Sheets in the same browser:

1. **Open/create the sheet** — `https://sheets.new` makes a fresh one; rename it
   (click the title, `cmd+a`, type, Enter). Or open an existing sheet they name.
   Set a clear header row: e.g. `Logged At | Post Age | Post ID | Headline |
   Type | Topic | Views | Link | Comments`. Note the distinction between a short
   **Headline** (a trimmed label) and **Comments** (the full verbatim post text) —
   users often want the complete post stored, not the truncated timeline version.
   **When one sheet logs more than one account** (see "Monitoring multiple
   accounts"), add a **Source** column (e.g. `@jukan05` / `@dnystedt`) as the
   **last** column so rows stay attributable — the Link column also encodes the
   handle, but an explicit Source column is far easier to scan/filter. Put Source
   last, not in the middle, so inserting it can't shift existing columns.
1a. **PREFERRED METHOD — `pbcopy` (macOS). Use this first; it is the only
   approach that worked reliably.** Write the finished TSV to a file, then
   `pbcopy < file.tsv` from Bash. In the browser: click the target cell,
   **verify the Name Box** with `computer{action:"zoom"}` over the toolbar
   region, then `cmd+v`. No clipboard API, no JS in the Sheets tab — which is
   what makes it safe. Confirm the paste with the `Count: N` readout
   (bottom-right) and the Name Box showing the range (e.g. `K1:L49`). This
   landed 98 cells in one action after ~96 scripted cell-writes had failed.
1b. **The failure modes this replaced (added 2026-07-21) — don't retry them.** A whole backfill run was lost to four separate
   failures, so probe before committing to a method:
   - **Never run `javascript_tool` against the Google Sheets tab.** It crashed
     Sheets twice ("An error occurred", blank grid), *before* any paste. Build
     TSV in a different tab or not at all.
   - The other-tab route needs that tab genuinely focused. Run
     `document.visibilityState` in it first — if it returns `hidden`, the tab
     can't be foregrounded here and `clipboard.writeText` will **freeze the
     renderer** (CDP `Runtime.evaluate` timeout at 45s). Abort the clipboard
     plan rather than retrying.
   - **`computer{action:"key", repeat:N}` is throttled** — 6 Returns moved the
     cursor 2 rows and silently dropped values into wrong rows. Issue one
     keypress per action, or don't rely on keys for navigation.
   - **Coordinates go stale inside a batch.** The viewport scrolled/resized
     between the screenshot and the clicks in the *same* `browser_batch`, so
     values landed in column N once and column K another time. Keep batches
     short and screenshot after every one.
   - **Selecting a cell via Tab from A1 makes Enter wrap back to column A** — it
     overwrote A2:A5 of live data once. **Click the target cell directly.**
   - `cmd+z` reliably restores overwritten cells; verify with the Name Box plus
     a screenshot, not from memory.
   **When these fail, don't grind.** Write the finished block to a `.tsv` file
   and hand the user a one-action paste (open file → select all → copy → click
   the target cell → `cmd+v`). That is faster *and* safer than 96 scripted cell
   writes, and it puts an irreversible write under the user's control. What did
   work reliably: click the exact target cell → type → single Return →
   screenshot to verify, one small batch at a time.
2. **Entering rows — use clipboard paste, not tab-typing.** Typing a string with
   `\t` between values does **not** split across columns in Sheets — it lands as
   one cell. Build a tab-separated (TSV) string in `javascript_tool`, put it on
   the clipboard with `navigator.clipboard.writeText(tsv)`, select the target
   cell, and press `cmd+v`. Sheets parses tabs→columns and newlines→rows on paste.
   Verify with a screenshot. **Build the string with `String.fromCharCode(9)` for
   tabs and `String.fromCharCode(10)` for newlines** — a literal `'\t'`/`'\n'` in
   the `javascript_tool` `text` param can get mangled into a real tab/newline in
   transit and throw a `SyntaxError`.
3. **Focus gotcha (this bites every time).** `clipboard.writeText` silently
   no-ops / throws `NotAllowedError` unless the Sheets tab has focus — and when it
   fails, a **stale** OS-clipboard value pastes instead (once pasted a lone
   `Deltaone` cell). So: `computer{left_click}` a cell in the Sheets tab and run
   the `writeText` **in the same `browser_batch`**, then paste in a **separate**
   batch (the gap lets the async write settle). Confirm the clipboard is right
   before pasting.
4. **Async / return-value gotchas in `javascript_tool`.** An `async` IIFE returns
   a Promise that serializes as `{}` — you can't read an `await`ed value back.
   Build synchronously, stash on `window.__x`, and return a plain value (e.g.
   `window.__x.length`) to confirm. Also, returning a string that **contains a
   URL** can trip a `[BLOCKED: Cookie/query string data]` filter — return lengths
   / slices without URLs instead.
5. **Selecting the target cell — the Name Box is unreliable** (it has errored
   "name given to this range is invalid" and pasted into the wrong columns; a
   `Tab`/`cmd+Down` chain right after a fresh click has also mis-targeted, once
   dropping a Source column onto the Type column). Reliable patterns:
   - **Overwrite/reseed:** click a cell, `cmd+a`, `Delete` to clear everything,
     then paste the full rebuilt block (header + all rows) at `A1`. Cleaner than
     patching in place.
   - **Append:** click a column-A data cell, `cmd+Down` to jump to the last filled
     row, `Down` once to the first empty row; **verify the Name Box shows that
     row** before `cmd+v`. If a paste misfires, `cmd+z` and retry — never leave a
     half-written row.
6. **Recovering a post's timestamp from its id (snowflake).** If you've navigated
   away and lost the scraped ISO, derive it from the id:
   `new Date(Number((BigInt(id) >> 22n) + 1288834974657n))` (Twitter epoch). Handy
   for computing Post Age at paste time without re-scraping.
7. **Long ids lose precision.** A 19-digit status id pasted into a numeric cell
   gets rounded by Sheets. Prefix it with an apostrophe (`'`+id) to force text, and
   keep the canonical reference in a **Link** column
   (`https://x.com/HANDLE/status/<id>`, stored as text/URL) — that stays exact.
8. **Storing full verbatim post text.** The timeline / `read_page` text is often
   truncated (X shows "Show more" on long posts). To capture the complete post,
   open its status page (`.../status/<id>`) and read the tweet text node via
   `javascript_tool`: `document.querySelector('article [data-testid="tweetText"]')
   .innerText`. Collapse in-post line breaks first
   (`.replace(/\s*\n\s*/g, ' ')`) so each post stays in one cell — a raw newline
   would split it into extra rows on paste. To fill just one column (e.g. a
   Comments column), put newline-separated values on the clipboard and paste at
   its header cell (e.g. `I1`); with no tabs, each value lands in its own row.

Writing to the user's own sheet at their request is fine. Don't change sharing
permissions, and don't send the data anywhere the user didn't ask for.
