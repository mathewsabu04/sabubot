# Hermes interactive Discord bot

An always-on bridge: it listens on Discord's gateway and, for messages **from
you** in one of **two configured channels**, shells out to headless `claude -p`
and posts the reply back. Routes by channel:

| Channel | Mode | What it can do |
|---|---|---|
| `hermesChannelId` (your briefs channel) | **Hermes lane** | Reads the sabubot repo (dossiers, `wiki/log.md`, memory) and answers / composes briefs. Carry-only: no web, no verification, no thesis/panel edits, research-never-advice. Tools: `Read Grep Glob`. |
| `generalChannelId` | **General assistant** | Ask anything; can `WebSearch`/`WebFetch`. Runs in a neutral workdir, not the trading context. |

It responds **only to your user id**, **only in those two channels**. Everything
else is ignored. Context is kept per channel; send `!reset` to start a fresh
thread.

**Model:** pinned to `claude-opus-5` via `--model`, so the bot doesn't silently
drift when the CLI's default changes. Override for a one-off run with
`HERMES_CLAUDE_MODEL=<model-id> node hermes-bot.mjs`; to change it permanently,
edit `CLAUDE_MODEL` in [hermes-bot.mjs](hermes-bot.mjs) and restart the agent.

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
2. Scopes: check **bot**. Bot Permissions: check **View Channels**, **Send Messages**, **Read Message History**.
3. Copy the generated URL, open it, pick your server, authorize.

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
- **No live scraping.** The bot cannot drive your logged-in Chrome, so it can't
  run `/twitter-research`. It answers from what's already on disk and tells you
  when something needs a live session.
- **It runs Claude on your messages** with read access to the repo. It's locked
  to your user id, but anything *you* paste into a channel becomes an instruction
  to that Claude — treat pasted web text with the same caution you would anywhere.
