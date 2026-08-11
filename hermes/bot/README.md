# Hermes interactive Discord bot

An always-on bridge: it listens on Discord's gateway and, for messages **from
you** in one of **two configured channels**, shells out to headless Codex
and posts the reply back. Routes by channel:

| Channel | Mode | What it can do |
|---|---|---|
| `hermesChannelId` (your briefs channel) | **Hermes lane** | Uses Codex `gpt-5.6-sol` in read-only mode. Reads the sabubot repo (dossiers, `wiki/log.md`, memory) and answers / composes briefs. Carry-only: no web, no verification, no thesis/panel edits, research-never-advice. |
| `hermesChannelId` + `!run` / `!twitter` / `!research` | **Producer lane** | Uses Codex in workspace-write mode for triage and research. The bot itself scrapes X and writes Dossier Feed rows. See [Running the producers](#running-the-producers-from-discord). |
| `generalChannelId` | **General assistant** | Uses Codex `gpt-5.6-sol` in read-only mode with web search enabled. Runs in a neutral workdir, not the trading context. |

It responds **only to your user id**, **only in those two channels** (and threads
underneath them). Everything else is ignored.

## One conversation per thread

Post in the channel → the bot **opens a Discord thread off your message** and
answers inside it, starting from a **fresh session with no memory of earlier
conversations**. Keep talking in that thread and it remembers everything in
*that* thread. Start a new topic by posting in the channel again — new thread,
clean slate. The channel itself stays a tidy list of conversation starters.

The thread is titled from the first line of your message. Threads archive
themselves after 24h of quiet; posting in one revives it with its context
intact. `!reset` **inside a thread** wipes that thread's context without making
you leave it.

> Threads inherit the lane of the channel they hang off, so a thread under your
> briefs channel is still Hermes (carry-only, no web) and one under the general
> channel is still the general assistant.

## Running the producers from Discord

In the **briefs channel**:

```
!run               ← the canonical /run workflow, delivered through Discord
!run NVDA          ← same, but only that dossier
!twitter           ← X roster scrape + triage only
!research NVDA     ← dossier update only, no scrape
```

`!run` does the X pass first because the canonical `/run` workflow requires
fresh, verified feed intake before dossier work. If the scrape fails, it stops
rather than building conviction on a stale feed.

**`!run` is not a parallel workflow.** The bot owns only the authenticated
browser transport: X scrape, verification/triage, watermark handling, and the
`Dossier Feed` append. It then hands the verified TSV to the project's canonical
`/run` skill, which performs the dossier updates, technical analysis, persisted
analysis-agent packets, wiki/index/log updates, paper-only action-policy check,
and concise end-of-run read. The action step executes only policy-approved
orders and only for the ticker scope of that `!run`.
Confidence labels earned in triage are carried, not re-litigated.

An explicit ticker (`!run NVDA`) processes only that dossier. With no ticker,
the canonical workflow processes every active dossier, even on a quiet feed.

The dossier list comes from `wiki/pages/` at run time (currently AMD, NVDA,
ORCL), so a new dossier is picked up without touching the code. A dossier that
fails doesn't stop the others; the run says which fell over.

After each successful dossier update, canonical `/run` uses the configured
technical-data adapter and runs `technical-analysis` plus `analysis-agent`,
persisting an analysis packet for the next comparison baseline. It reports
9/20 EMA state, RSI, volume, and candidate/confirmed wedges or double bottoms.

The ordering is intentional: research is the hard gate. A supportive chart can
add technical confirmation only after fresh, strengthening research; a mixed or
negative chart does not block a research-supported result; and no chart can
override weakening, contested, stale, insufficient, or materially adverse
verified research. If market data is unavailable or too short, the bot reports
that limitation and leaves the research result unchanged.

Each opens its own thread and posts a live status line that updates as it goes.
Follow-ups in that thread resume the run's transcript under normal Hermes rules
(read-only), so you can interrogate what it just did.

**Every producer run ends with a Hermes read.** Once the producer finishes, the
bot runs a carry-only Hermes pass over what was just written — wiki/log.md, the
touched dossiers, `dispatch-log.md` — and posts the ranked dispatch summary in
the same thread. So you get two things: the producer's own account of its work,
then Hermes telling you what it means and what to look at first. Hermes stays
read-only for this; the bot appends the delivery line to `dispatch-log.md`
itself so the watermark stays honest without widening Hermes's tools.

For each touched dossier, the dispatch explicitly says whether conviction was
**Raised, Unchanged, Lowered, or Insufficient evidence**, and gives the fresh,
verified driver evidence behind that result. It also carries the analysis
packet's **policy-review readiness** — ready for Mathew's own policy review or
blocked, with the blocker — rather than making an investment recommendation.
When the action policy submits an order, the Hermes read also carries a factual
paper-execution receipt: ticker, BUY/SELL, shares, broker status, fill price,
and realized P/L for completed sales. A new buy says its amount spent and that
unrealized P/L is pending; it never claims a profit at entry.

This is the one place the bot **originates** rather than carries. That's
deliberate and it isn't Hermes breaking its guardrail: these commands are the
dispatcher *launching a producer*, which is the producer's job. Ordinary chat in
the briefs channel is still carry-only.

### How the X pass works

The bot's **own Node code** does the scraping ([x-scrape.mjs](x-scrape.mjs)) and
hands Codex a finished JSON file. Codex never touches the browser or the sheet;
it does the triage half —
driver filter, verification gate, earned Confidence labels.

It drives a **dedicated Chrome profile** at
`~/.config/sabubot/chrome-research-profile`, on debugging port 9333 bound to
`127.0.0.1`. Your everyday Chrome is untouched. The bot starts that Chrome
itself if it isn't running, and the X session survives the restart.

**Logging in is yours.** If the profile is signed out, the run says so and
stops — it will not attempt a login.

### The sheet write

Triaged rows now go into the `Dossier Feed` tab **automatically**
([sheet-write.mjs](sheet-write.mjs)). That profile is signed into Mathew's
Google account, so the same CDP session that scrapes X can drive the sheet.

It finds the append row by walking with Cmd+arrows and reading the Name Box —
never by pixel coordinates or by typing into the Name Box, both of which have
mis-targeted this sheet before. It refuses to paste if the cell it lands on
isn't empty or isn't one row below the last filled one, and it verifies the
pasted range afterwards (`A176:M190`), failing loudly if the row count or the
last column is wrong.

**`LC_CTYPE=UTF-8` matters.** A launchd-spawned Node has no locale set, and
`pbcopy` then assumes MacRoman — `·` reaches the sheet as `¬∑`. `pbpaste` makes
the same mistake in reverse, so a round-trip test looks clean while the
clipboard is corrupt. Verify against the real pasteboard
(`osascript -e 'the clipboard as text' | xxd`).

### Still deferred

| | |
|---|---|
| Subagent fan-out | Gathers inline, per the standing rule. |
| Value-chain map edits | Proposes only; you approve. |

**Guard rails:** one producer run at a time (they write to the wiki), a
25-minute cap on each Codex producer pass, and they run off the chat queue so other
threads stay responsive. Watermarks advance **only after a triage succeeds**, so
a failed run re-reads those posts instead of losing them.

### Known sharp edges

- **X throttles.** Under heavy repeated scraping, profiles start returning empty
  pages. The scraper detects this, backs off, and retries; if it still fails the
  account is reported as errored and its watermark is left alone.
- **Scroll limit.** An account far behind its watermark may not be reachable in
  30 scrolls. That case is reported and the watermark is **not** advanced, so
  the gap is recoverable rather than silently skipped.
- **This reads X's page structure**, which X reshuffles periodically. When they
  do, extraction breaks and needs a patch. Not if — when.

**Model:** every Discord lane uses Codex `gpt-5.6-sol` via `codex exec`.
Override it with `HERMES_CODEX_MODEL=<model-id> node hermes-bot.mjs`, or edit
`CODEX_MODEL` in [hermes-bot.mjs](hermes-bot.mjs) and restart the agent.

## What only you can do (one-time Discord setup)

I can't log into Discord, so you create the bot and copy three ids.

### 1 · Create the bot application + token
1. Go to <https://discord.com/developers/applications> → **New Application**, name it `Hermes`.
2. Left sidebar → **Bot**. (You can name it, give it an avatar.)
3. Under **Privileged Gateway Intents**, turn ON **Message Content Intent**. Save. *(Required — without it the bot can't read your messages.)*
4. Click **Reset Token** → **Copy**. Paste it as the only non-comment line of:
   ```
   ~/.config/sabubot/discord-bot-token
   ```

### 2 · Invite the bot to your server
1. Left sidebar → **OAuth2** → **URL Generator**.
2. Scopes: check **bot**. Bot Permissions: check **View Channels**, **Send Messages**,
   **Read Message History**, **Create Public Threads**, and **Send Messages in Threads**.
3. Copy the generated URL, open it, pick your server, authorize.

> **Already invited with the old, narrower permission set?** The two thread
> permissions are new — without them the bot can't open a thread and will say so
> instead of answering. Either re-open that OAuth URL with the boxes above
> checked, or just tick **Create Public Threads** + **Send Messages in Threads**
> on the bot's role in **Server Settings → Roles**.

### 3 · Copy the three ids into `~/.config/sabubot/bot.json`
Enable **Developer Mode** first: Discord Settings → **Advanced** → Developer Mode ON.
- **Your user id**: right-click your name → *Copy User ID* → `ownerUserId`.
- **Briefs channel id**: right-click the channel → *Copy Channel ID* → `hermesChannelId`.
- **General channel id**: right-click that channel → *Copy Channel ID* → `generalChannelId`.

Then tell me — I'll start it and we'll test live.

## Running it

**Foreground (for a quick test):**
```bash
node /Users/mathewsabu/Desktop/code/sabubot/hermes/bot/hermes-bot.mjs
```

**As an auto-restarting background agent (launchd):**
```bash
cp /Users/mathewsabu/Desktop/code/sabubot/hermes/bot/com.sabubot.hermes-bot.plist ~/Library/LaunchAgents/
launchctl load ~/Library/LaunchAgents/com.sabubot.hermes-bot.plist
```
Stop / restart:
```bash
launchctl unload ~/Library/LaunchAgents/com.sabubot.hermes-bot.plist
launchctl load   ~/Library/LaunchAgents/com.sabubot.hermes-bot.plist
```
Logs: `~/Library/Logs/hermes-bot.log` and `hermes-bot.err.log`.

## Limits (be honest about these)
- **Answers only while your Mac is awake and online.** launchd restarts it on
  crash/login, but a sleeping/off Mac = no replies. True 24/7-from-anywhere would
  need a small always-on server.
- **The Mac has to be awake with the research Chrome able to run.** A sleeping or
  shut laptop means no scrape and no runs, same as before.
- **The research Chrome holds a full Google session** (Mathew's choice,
  2026-07-26). Anything that can reach the debugging port can act on that Google
  account, not just X. Treat that browser as sensitive.
- **It runs Codex on your messages**, and `!research` gives Codex
  **write access to the wiki**. It's locked to your user id, but anything *you*
  paste into a channel becomes an instruction to it — and since 2026-07-26 a bad
  instruction can now edit dossier pages, not just produce a wrong answer. Treat
  pasted web text with real caution, and `git diff` the wiki after a run you
  didn't watch. Chat outside `!research` is still read-only.
