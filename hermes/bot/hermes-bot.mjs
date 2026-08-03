// Hermes interactive Discord bridge.
//
// Connects to Discord's gateway and, for messages FROM the owner in one of the
// configured channels, shells out to headless Codex/Claude and posts the reply
// back. Routes by channel:
//   • hermesChannelId  -> Hermes lane: read-only over the sabubot repo, carry
//                         never originate, research-never-advice.
//   • generalChannelId -> general assistant (can WebSearch), neutral workdir.
//
// It responds ONLY to the configured owner user id, ONLY in those channels and
// their threads. Everything else is ignored.
//
// One conversation per Discord thread: a message posted in a configured channel
// opens a NEW thread off it and starts a FRESH session there. Messages inside
// that thread continue that session. `!reset`
// inside a thread drops its context without leaving the thread.
//
// Config (all outside the vault):
//   token   : $HERMES_DISCORD_BOT_TOKEN  or  ~/.config/sabubot/discord-bot-token
//   ids     : ~/.config/sabubot/bot.json  { ownerUserId, hermesChannelId, generalChannelId }
//   sessions: ~/.config/sabubot/bot-sessions.json  (auto-managed, keyed by thread id)

import { Client, GatewayIntentBits, Events, Partials } from 'discord.js';
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scrapeRoster, loadWatermarks, saveWatermarks } from './x-scrape.mjs';
import { appendToDossierFeed } from './sheet-write.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');           // sabubot/
const CFG_DIR = join(homedir(), '.config', 'sabubot');
const TOKEN_FILE = join(CFG_DIR, 'discord-bot-token');
const CONFIG_FILE = join(CFG_DIR, 'bot.json');
const SESSIONS_FILE = join(CFG_DIR, 'bot-sessions.json');
const GENERAL_WORKDIR = join(CFG_DIR, 'general-workdir');
const RUNS_DIR = join(CFG_DIR, 'runs');            // scraped batches handed to Claude

const CLAUDE_TIMEOUT_MS = 180_000;
const RESEARCH_TIMEOUT_MS = 25 * 60_000;  // a dossier run gathers for a long time
const RESEARCH_TICK_MS = 120_000;         // how often the "still working" note updates
const MAX_DISCORD_CHARS = 1900;
const THREAD_ARCHIVE_MINUTES = 1440;   // 24h of quiet, then Discord archives it
const MAX_THREAD_NAME = 90;            // Discord's cap is 100

// Regular read-only Discord chat uses Codex/Terra. Producer lanes still use the
// Claude CLI path because they rely on Claude-specific tool allowlists.
const CODEX_BIN = process.env.HERMES_CODEX_BIN?.trim() || '/Applications/ChatGPT.app/Contents/Resources/codex';
const CODEX_MODEL = process.env.HERMES_CODEX_MODEL?.trim() || 'gpt-5.6-terra';

// Override with $HERMES_CLAUDE_MODEL if you need a one-off producer model.
const CLAUDE_MODEL = process.env.HERMES_CLAUDE_MODEL?.trim() || 'opus';

// ---- config loading ---------------------------------------------------------
function firstMeaningfulLine(text) {
  return text.split('\n').map(l => l.trim())
    .find(l => l && !l.startsWith('#')) || '';
}

function loadToken() {
  if (process.env.HERMES_DISCORD_BOT_TOKEN) return process.env.HERMES_DISCORD_BOT_TOKEN.trim();
  if (existsSync(TOKEN_FILE)) return firstMeaningfulLine(readFileSync(TOKEN_FILE, 'utf8'));
  return '';
}

function loadConfig() {
  if (!existsSync(CONFIG_FILE)) return {};
  try { return JSON.parse(readFileSync(CONFIG_FILE, 'utf8')); }
  catch (e) { console.error('bot.json is not valid JSON:', e.message); return {}; }
}

function loadSessions() {
  if (!existsSync(SESSIONS_FILE)) return {};
  try { return JSON.parse(readFileSync(SESSIONS_FILE, 'utf8')); } catch { return {}; }
}
function saveSessions(s) {
  try { writeFileSync(SESSIONS_FILE, JSON.stringify(s, null, 2), { mode: 0o600 }); }
  catch (e) { console.error('could not persist sessions:', e.message); }
}
function sessionFor(channelId, engine) {
  const s = sessions[channelId];
  return s && typeof s === 'object' && s.engine === engine ? s.id : undefined;
}
function rememberSession(channelId, engine, id) {
  if (!id) return;
  sessions[channelId] = { engine, id };
  saveSessions(sessions);
}
function writeJsonFile(file, data) {
  writeFileSync(file, JSON.stringify(data, null, 2), { mode: 0o600 });
}

const TOKEN = loadToken();
const CONFIG = loadConfig();
const sessions = loadSessions();

if (!TOKEN) {
  console.error(`No bot token. Put it in ${TOKEN_FILE} (chmod 600) or set HERMES_DISCORD_BOT_TOKEN.`);
  process.exit(1);
}
if (!existsSync(GENERAL_WORKDIR)) mkdirSync(GENERAL_WORKDIR, { recursive: true });

// ---- modes ------------------------------------------------------------------
const HERMES_SYSTEM = [
  'You are Hermes, the sabubot dispatch layer, replying to Mathew in his private Discord channel.',
  'Your working directory is the sabubot repo, so you can read the wiki dossiers (wiki/pages/),',
  'wiki/log.md, the hermes skill, and project memory.',
  '',
  'CARRY, NEVER ORIGINATE. Answer only from artifacts the producer skills already wrote.',
  'No web search, no verification, no new confidence labels, no scoring, no thesis or panel edits.',
  "Preserve the producers' labels exactly — a Rumor stays a Rumor, a Contested item stays Contested;",
  'compression must never upgrade confidence. If something needs live scraping (the X feed) or a',
  'decision, say it needs a live session / is Mathew\'s call, and name the producer skill',
  '(/twitter-research or /company-research). Never change the Indicator-Panel roster; only carry proposals.',
  '',
  'RESEARCH, NEVER ADVICE — never give buy/sell/size/timing calls.',
  'You are on Discord: be concise, plain text, no huge dumps. Lead with the answer.',
].join('\n');

const GENERAL_SYSTEM = [
  'You are a helpful general assistant replying to Mathew over Discord.',
  'Answer clearly and concisely — you are in a chat window, so keep it tight and lead with the answer.',
  'You may use WebSearch/WebFetch for current facts. This is a general channel, not trading research.',
].join('\n');

// The research lane is NOT Hermes talking — it is Hermes *launching a producer*.
// Carry-never-originate binds the dispatch layer; a company-research run is
// allowed to originate, because that is the whole point of the producer skill.
// What it is NOT allowed to do is the two things that need Mathew present:
// the X scrape and the Google Sheet write.
const RESEARCH_SYSTEM = [
  'You are running a company-research dossier update for Mathew, triggered from Discord.',
  'Invoke the `company-research` skill and follow it. Read the repo CLAUDE.md,',
  'workspace-code/trading-agent/CLAUDE.md and wiki/CLAUDE.md first; they govern this run.',
  '',
  'HEADLESS LIMITS — you are running unattended, with no browser and no Mathew:',
  '• You have NO browser, so you cannot scrape X or read/write the Google Sheet yourself.',
  '  Do the panel refresh and evidence gathering via WebSearch/WebFetch only, and never',
  '  guess at sheet contents. (The bot writes Dossier-Feed rows on its own after a',
  '  `!twitter` pass; INDICATOR PANEL updates are still deferred — list them for a live session.)',
  '• Gather INLINE. Do not spawn subagents — Mathew has not asked for the fan-out.',
  '• Propose, never apply, for anything human-curated: the Indicator-Panel roster and',
  '  the layers of the AI Infrastructure Value Chain map. Put proposals in the report.',
  '',
  'Write your findings to the wiki as the skill specifies (the dossier page, index.md,',
  'log.md) — the wiki is the deliverable, not this message. Then reply with the DELTA',
  'READ only: panel movement, driver movement, notable new datapoints, the confidence',
  'split, open questions, map/panel proposals, and what you deferred for a live session.',
  'Keep it under ~250 words and plain text — it is going into a Discord thread.',
  '',
  'RESEARCH, NEVER ADVICE — no buy/sell/size/timing calls. Honest nulls are fine:',
  'if no driver moved, say so rather than manufacturing movement.',
].join('\n');

// After a producer run, Hermes reads what it wrote and files the dispatch read.
// This is Hermes doing its actual job — carrying the producer's output — so it
// keeps every carry-only constraint. Read-only tools, no web, no new labels.
const BRIEF_SYSTEM = [
  HERMES_SYSTEM,
  '',
  'A producer run just finished and wrote to the repo. Compose the DISPATCH READ for it.',
  'Look at what changed: the newest entries in wiki/log.md, the dossier pages they touched,',
  'and hermes/dispatch-log.md for what was already delivered (do not repeat old news).',
  '',
  'Rank it the way a Hermes brief is always ranked: threshold breaches → panel movement →',
  'driver movement → unresolved/aging → awaiting-Mathew → catalysts → coverage gaps.',
  'Lead with the single most important thing. Skip empty sections entirely rather than',
  'printing headers with nothing under them.',
  '',
  'You are summarising, NOT re-researching. Carry the producer\'s Confidence labels exactly.',
  'If the run genuinely moved nothing, say so in one line — that is a real and useful answer.',
  'Under ~200 words, plain text, for a Discord thread.',
].join('\n');

const BRIEF_MODE = {
  name: 'Brief',
  cwd: REPO_ROOT,
  allowedTools: ['Read', 'Grep', 'Glob'],
  system: BRIEF_SYSTEM,
  timeoutMs: 6 * 60_000,
  search: false,
};

const RESEARCH_MODE = {
  name: 'Research',
  cwd: REPO_ROOT,
  allowedTools: ['Skill', 'Read', 'Grep', 'Glob', 'Write', 'Edit', 'WebSearch', 'WebFetch', 'TodoWrite'],
  system: RESEARCH_SYSTEM,
  timeoutMs: RESEARCH_TIMEOUT_MS,
};

// The scrape already happened in this Node process — Claude only ever sees a
// finished JSON file. It gets no browser and no shell.
const TRIAGE_SYSTEM = [
  'You are running the triage half of `twitter-research` for Mathew, triggered from Discord.',
  'Invoke the `twitter-research` skill for its filtering and verification rules. Read the repo',
  'CLAUDE.md, workspace-code/trading-agent/CLAUDE.md and wiki/CLAUDE.md first.',
  '',
  'The scrape is ALREADY DONE. A JSON file of new posts is named in the prompt — Read it.',
  'Do not try to open a browser or visit X; you have neither. Those posts are your raw batch.',
  '',
  'Your job is steps 4 onward of the skill:',
  '• Driver-filter against the active dossiers (NVDA, AMD, ORCL) — drop anything that maps to no driver.',
  '• Run the verification gate on every survivor that could move a driver: WebSearch the claim,',
  '  WebFetch the primary source where one plausibly exists, and EARN the Confidence label',
  '  (Confirmed / Reported / Rumor / Contested). Never assign a label by how credible it feels.',
  '  A Rumor never moves a driver alone. Report single-sourced claims AS single-sourced.',
  '• X posts are never evidence on their own — the traced primary/secondary source is.',
  '',
  'Write the surviving rows as TSV to hermes/pending/dossier-feed-<today>.tsv, creating it if',
  'needed. Read hermes/pending/README.md for the exact 13-column order; no header row. The bot',
  'pastes that file into the Dossier Feed tab itself once you finish, so write it carefully —',
  'but do NOT try to open the sheet yourself; you have no browser.',
  'FIRST check whether that file already exists — if it does, read the Post IDs already in column C',
  'and SKIP any post whose id is already there. A re-run must never duplicate a queued row.',
  'Say in your report how many rows you queued.',
  '',
  'You have no shell. Write the TSV correctly the first time: exactly 13 tab-separated fields per',
  'row, trailing empties included. The bot validates and pads the file afterwards and will flag',
  'any row it cannot fix, so do not try to work around a missing Bash tool.',
  '',
  'Then reply with the read only: how many raw posts were scanned, how many survived and why the',
  'rest were dropped, the confidence split, the notable items with their traced sources, and',
  'anything that needs Mathew. Under ~250 words, plain text, for a Discord thread.',
  '',
  'RESEARCH, NEVER ADVICE — no buy/sell/size/timing. An empty batch is a fine result; say so.',
].join('\n');

const TRIAGE_MODE = {
  name: 'Triage',
  cwd: REPO_ROOT,
  allowedTools: ['Skill', 'Read', 'Grep', 'Glob', 'Write', 'Edit', 'WebSearch', 'WebFetch', 'TodoWrite'],
  system: TRIAGE_SYSTEM,
  timeoutMs: RESEARCH_TIMEOUT_MS,
};

function modeForChannel(channelId) {
  if (channelId === CONFIG.hermesChannelId) {
    return { name: 'Hermes', cwd: REPO_ROOT, allowedTools: ['Read', 'Grep', 'Glob'], system: HERMES_SYSTEM, search: false };
  }
  if (channelId === CONFIG.generalChannelId) {
    return { name: 'General', cwd: GENERAL_WORKDIR, allowedTools: ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch'], system: GENERAL_SYSTEM, search: true };
  }
  return null;
}

// A message is in scope if it sits in a configured channel, or in a thread whose
// parent is one — the thread inherits the parent channel's lane.
function modeForMessage(msg) {
  const lane = msg.channel?.isThread?.() ? msg.channel.parentId : msg.channelId;
  return lane ? modeForChannel(lane) : null;
}

// ---- claude invocation ------------------------------------------------------
function runClaude(mode, prompt, sessionId) {
  return new Promise((res) => {
    const args = [
      '-p', prompt,
      '--model', CLAUDE_MODEL,
      '--output-format', 'json',
      '--append-system-prompt', mode.system,
      '--allowedTools', mode.allowedTools.join(' '),
    ];
    if (sessionId) args.push('--resume', sessionId);

    execFile('claude', args, {
      cwd: mode.cwd,
      timeout: mode.timeoutMs || CLAUDE_TIMEOUT_MS,
      maxBuffer: 32 * 1024 * 1024,
      env: process.env,
    }, (err, stdout, stderr) => {
      if (err && err.killed) return res({ ok: false, text: mode.name === 'Research'
        ? `⚠️ The run hit the ${Math.round((mode.timeoutMs || CLAUDE_TIMEOUT_MS) / 60000)}-minute cap before finishing. Anything it already wrote to the wiki is saved — check \`wiki/log.md\`. Try scoping it to one driver.`
        : '⚠️ Timed out before Hermes finished. Try a narrower question.' });
      if (err && !stdout) return res({ ok: false, text: `⚠️ claude error: ${(stderr || err.message).slice(0, 300)}` });
      try {
        const d = JSON.parse(stdout);
        if (d.is_error) return res({ ok: false, text: `⚠️ ${String(d.result || 'error').slice(0, 500)}` });
        return res({ ok: true, text: d.result || '(no output)', sessionId: d.session_id });
      } catch (e) {
        return res({ ok: false, text: `⚠️ could not parse claude output: ${e.message}` });
      }
    });
  });
}

function parseCodexJsonl(stdout) {
  let threadId = null;
  let agentText = '';
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const event = JSON.parse(trimmed);
      if (event.type === 'thread.started' && event.thread_id) threadId = event.thread_id;
      if (event.type === 'item.completed' && event.item?.type === 'agent_message') {
        agentText = event.item.text || agentText;
      }
    } catch {}
  }
  return { threadId, agentText };
}

function runCodex(mode, prompt, sessionId) {
  return new Promise((res) => {
    mkdirSync(RUNS_DIR, { recursive: true });
    const outputFile = join(RUNS_DIR, `codex-last-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`);
    const fullPrompt = [
      mode.system,
      '',
      `Allowed tool categories for this lane: ${mode.allowedTools.join(', ')}.`,
      'Follow those lane limits even if other local tools are available.',
      '',
      prompt,
    ].join('\n');

    const args = ['--ask-for-approval', 'never', '--sandbox', 'read-only', '-C', mode.cwd];
    if (mode.search) args.push('--search');
    args.push('exec');
    if (sessionId) args.push('resume', sessionId);
    args.push(
      '--model', CODEX_MODEL,
      '--skip-git-repo-check',
      '--output-last-message', outputFile,
      '--json',
      fullPrompt,
    );

    execFile(CODEX_BIN, args, {
      cwd: mode.cwd,
      timeout: mode.timeoutMs || CLAUDE_TIMEOUT_MS,
      maxBuffer: 32 * 1024 * 1024,
      env: process.env,
    }, (err, stdout, stderr) => {
      if (err && err.killed) return res({ ok: false, text: '⚠️ Timed out before Hermes finished. Try a narrower question.' });
      if (err && !stdout) return res({ ok: false, text: `⚠️ codex error: ${(stderr || err.message).slice(0, 500)}` });

      const parsed = parseCodexJsonl(stdout);
      let text = parsed.agentText;
      if (existsSync(outputFile)) {
        try { text = readFileSync(outputFile, 'utf8').trim() || text; }
        catch {}
      }
      try { rmSync(outputFile, { force: true }); } catch {}
      if (err && !text) return res({ ok: false, text: `⚠️ codex error: ${(stderr || err.message).slice(0, 500)}` });
      return res({ ok: true, text: text || '(no output)', sessionId: parsed.threadId || sessionId });
    });
  });
}

// ---- discord ----------------------------------------------------------------
function chunk(text, max = MAX_DISCORD_CHARS) {
  const out = [];
  let buf = '';
  for (const line of text.split('\n')) {
    if (buf.length + line.length + 1 > max) {
      if (buf) out.push(buf);
      buf = '';
      let rest = line;
      while (rest.length > max) { out.push(rest.slice(0, max)); rest = rest.slice(max); }
      buf = rest;
    } else {
      buf = buf ? buf + '\n' + line : line;
    }
  }
  if (buf) out.push(buf);
  return out.length ? out : ['(empty)'];
}

// ---- commands ---------------------------------------------------------------
const HELP = [
  '**Commands** — briefs channel',
  '`!run` — everything: scrape X, paste the rows, then update **every** active dossier.',
  '`!run <TICKER> [focus]` — same, but only that one dossier.',
  '`!twitter` — X roster scrape + triage only.',
  '`!research <TICKER> [focus]` — dossier update only, no scrape.',
  '   e.g. `!run` · `!run NVDA` · `!research AMD margins and MI400 traction`',
  '',
  'Every run ends with a Hermes read of what changed.',
  '`!reset` — clear the current thread\'s context without leaving it.',
  '`!help` — this list.',
  '',
  'Anything else you post in the channel opens a thread and just talks to me.',
].join('\n');

function parseTicker(rest) {
  const [first = '', ...tail] = rest.split(/\s+/).filter(Boolean);
  const bare = first.replace(/^\$/, '');
  // Tickers get normalised; a company name is passed through as typed.
  return { ticker: /^[A-Za-z]{1,5}$/.test(bare) ? bare.toUpperCase() : bare, extra: tail.join(' ') };
}

function parseCommand(content) {
  const m = content.match(/^!([a-zA-Z]+)\s*([\s\S]*)$/);
  if (!m) return null;
  const verb = m[1].toLowerCase();
  const rest = m[2].trim();
  if (verb === 'research' || verb === 'dossier') return { kind: 'research', ...parseTicker(rest) };
  if (verb === 'run' || verb === 'full')         return { kind: 'both', ...parseTicker(rest) };
  if (verb === 'twitter' || verb === 'scrape' || verb === 'feed') return { kind: 'twitter' };
  if (verb === 'help' || verb === 'commands')    return { kind: 'help' };
  return null;
}

const PRODUCER_KINDS = new Set(['research', 'twitter', 'both']);

// First line of the prompt, squeezed into a thread title.
function threadName(content) {
  const line = content.split('\n').map(l => l.trim()).find(Boolean) || 'Chat';
  const flat = line.replace(/\s+/g, ' ');
  return flat.length > MAX_THREAD_NAME ? flat.slice(0, MAX_THREAD_NAME - 1) + '…' : flat;
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent, GatewayIntentBits.DirectMessages],
  partials: [Partials.Channel],
});

// Producer runs are expensive and write to the wiki, so only one at a time —
// globally, not per-thread. They run OFF the chat queue so Hermes stays
// responsive in other threads while they grind.
let jobInFlight = null;   // { label, startedAt, threadName }

function humanMinutes(ms) {
  const m = Math.floor(ms / 60000);
  return m < 1 ? 'under a minute' : `${m} min`;
}

// A live status line that edits itself, so a 20-minute job doesn't look dead.
async function progress(channel, initial) {
  const startedAt = Date.now();
  const msg = await channel.send(initial).catch(() => null);
  let label = initial;
  const tick = setInterval(() => {
    msg?.edit(`${label} — ${humanMinutes(Date.now() - startedAt)} in`).catch(() => {});
  }, RESEARCH_TICK_MS);
  return {
    set: t => { label = t; msg?.edit(t).catch(() => {}); },
    done: t => { clearInterval(tick); msg?.edit(t).catch(() => {}); },
    elapsed: () => Date.now() - startedAt,
  };
}

async function post(channel, text) {
  for (const part of chunk(text)) await channel.send(part);
}

// The triage writes the pending TSV but has no shell to check its own work with
// — and deliberately so. Validating here keeps Bash out of Claude's tool list.
// The Dossier Feed is 13 columns A–M; short rows get padded so a paste can't
// silently shift Confidence or Price Context into the wrong column.
const PENDING_DIR = join(REPO_ROOT, 'hermes', 'pending');
const FEED_COLS = 13;

function normalisePendingTsv(day) {
  const file = join(PENDING_DIR, `dossier-feed-${day}.tsv`);
  if (!existsSync(file)) return null;

  const lines = readFileSync(file, 'utf8').split('\n').filter(l => l.trim().length);
  let padded = 0; const overlong = [];
  const fixed = lines.map((line, i) => {
    const f = line.split('\t');
    if (f.length < FEED_COLS) { padded++; return [...f, ...Array(FEED_COLS - f.length).fill('')].join('\t'); }
    if (f.length > FEED_COLS) overlong.push(i + 1);
    return line;
  });
  writeFileSync(file, fixed.join('\n') + '\n');
  return { rows: fixed.length, padded, overlong, name: `dossier-feed-${day}.tsv` };
}

// ---- the twitter pass -------------------------------------------------------
// Node scrapes; Claude triages a JSON file. Watermarks advance only after the
// triage succeeds, so a failure re-reads those posts instead of losing them.
async function runTwitter(channel, ui) {
  const p = ui || await progress(channel, '🐦 Scraping the X roster…');

  const before = loadWatermarks();
  let scrape;
  try {
    scrape = await scrapeRoster({ watermarks: before });
  } catch (e) {
    console.error('scrape threw:', e);
    p.done('🐦 X pass — failed');
    await post(channel, `⚠️ The scrape broke: ${String(e.message).slice(0, 300)}`);
    return { ok: false };
  }

  if (!scrape.ok) {
    p.done('🐦 X pass — blocked');
    await post(channel, scrape.needsLogin
      ? `🔑 ${scrape.error}\nOpen the research Chrome profile, log into X, and run this again.`
      : `⚠️ Couldn't scrape: ${scrape.error}`);
    return { ok: false };
  }

  const counts = scrape.perAccount.map(a => `${a.handle} ${a.count}`).join(' · ');
  if (!scrape.posts.length) {
    p.done('🐦 X pass — nothing new');
    await post(channel, `No new posts across the roster since the last run.\n\`${counts}\``);
    saveWatermarks(scrape.nextWatermarks);   // safe: nothing to lose
    return { ok: true, posts: 0 };
  }

  // Hand Claude a file rather than stuffing a few hundred posts into argv.
  mkdirSync(RUNS_DIR, { recursive: true });
  const batchFile = join(RUNS_DIR, `x-batch-${Date.now()}.json`);
  writeJsonFile(batchFile, { scrapedAt: scrape.scrapedAt, perAccount: scrape.perAccount, posts: scrape.posts });

  p.set(`🐦 Scraped ${scrape.posts.length} new posts — triaging…`);

  const prompt = [
    `The X roster scrape is done. ${scrape.posts.length} new posts are in this file:`,
    batchFile,
    `Per-account counts: ${counts}`,
    scrape.errors.length ? `Accounts that errored: ${scrape.errors.join('; ')}` : '',
    `Today is ${new Date().toISOString().slice(0, 10)}. Read the file and run the triage.`,
  ].filter(Boolean).join('\n');

  const r = await runClaude(TRIAGE_MODE, prompt, undefined);
  if (r.ok) {
    saveWatermarks(scrape.nextWatermarks);   // only now are these posts accounted for
    rememberSession(channel.id, 'claude', r.sessionId);
  }

  p.done(`🐦 **X pass** · ${scrape.posts.length} new posts · ${humanMinutes(p.elapsed())}`);
  await post(channel, r.text);
  if (!r.ok) await post(channel, '_Watermarks were NOT advanced — these posts will be re-read next run._');
  if (scrape.errors.length) await post(channel, `⚠️ Accounts that errored: ${scrape.errors.join('; ')}`);

  const queued = r.ok ? await pasteQueuedRows(channel) : { tickers: [], evidenceFile: null };
  return { ok: r.ok, posts: scrape.posts.length, ...queued };
}

// Which dossiers this batch actually produced evidence for, read off the Driver
// column (`NVDA · D2 supply`, `Both · D3 competition`). This is what makes the
// dossier pass follow the scrape instead of running blind beside it.
function tickersInRows(tsv) {
  const found = new Set();
  for (const line of tsv.split('\n')) {
    const driver = line.split('\t')[5] || '';
    const head = driver.split('·')[0].trim().toUpperCase();
    if (!head) continue;
    if (head === 'BOTH') { found.add('NVDA'); found.add('AMD'); }
    else if (/^[A-Z]{1,5}$/.test(head)) found.add(head);
  }
  return [...found];
}

// Validate what the triage wrote, then push it into the Dossier Feed tab.
// Returns what the batch touched so the dossier pass can act on it.
async function pasteQueuedRows(channel) {
  const day = new Date().toISOString().slice(0, 10);
  const tsv = normalisePendingTsv(day);
  if (!tsv) return { tickers: [], evidenceFile: null };

  if (tsv.padded) await post(channel, `_Padded ${tsv.padded} short row(s) out to ${FEED_COLS} columns._`);
  if (tsv.overlong.length) {
    await post(channel, `⚠️ Row(s) ${tsv.overlong.join(', ')} have MORE than ${FEED_COLS} columns. Not pasting — \`hermes/pending/${tsv.name}\` needs a look.`);
    return { tickers: [], evidenceFile: null };
  }

  const file = join(PENDING_DIR, tsv.name);
  const content = readFileSync(file, 'utf8');
  const tickers = tickersInRows(content);

  // Keep a copy the dossier pass can read after the pending file is cleared.
  mkdirSync(RUNS_DIR, { recursive: true });
  const evidenceFile = join(RUNS_DIR, `triaged-${day}-${Date.now()}.tsv`);
  writeFileSync(evidenceFile, content);

  try {
    const res = await appendToDossierFeed(content);
    if (res.ok) {
      // The sheet is the archive now; leaving the file would risk a re-paste.
      rmSync(file, { force: true });
      await post(channel, `📊 Pasted **${res.appended} rows** into Dossier Feed at \`${res.selection}\`.`);
    } else {
      await post(channel, `⚠️ Sheet write failed: ${res.error}\nThe rows are safe in \`hermes/pending/${tsv.name}\` — paste them by hand.`);
    }
  } catch (e) {
    console.error('sheet write threw:', e);
    await post(channel, `⚠️ Couldn't reach the sheet: ${String(e.message).slice(0, 250)}\nRows kept in \`hermes/pending/${tsv.name}\`.`);
  }
  return { tickers, evidenceFile };
}

// ---- the dossier pass -------------------------------------------------------
async function runResearch(channel, ticker, extra, ui, evidenceFile) {
  const p = ui || await progress(channel, `🔬 Running **company-research** on **${ticker}**…`);

  const prompt = [
    `Run a company-research dossier update for: ${ticker}.`,
    extra ? `Mathew's focus for this run: ${extra}` : '',
    // This is the link between the two skills: the scrape's verified survivors
    // become the starting evidence, rather than the dossier pass re-deriving
    // everything from scratch beside them.
    evidenceFile ? [
      '',
      'The X pass that just ran produced VERIFIED rows for this batch, here (TSV, Dossier Feed',
      `column order — see hermes/pending/README.md for the schema): ${evidenceFile}`,
      'Read it FIRST. Those rows already passed the verification gate with earned Confidence',
      'labels — carry those labels, do not re-litigate them, and do not re-verify what is',
      'already Confirmed. Score them against this dossier\'s drivers and update the ledger.',
      'Then do your normal sweep for what the feed did NOT cover (the panel refresh, the',
      'off-thesis breadth search). Lead the report with what the feed moved.',
    ].join('\n') : '',
    `Today is ${new Date().toISOString().slice(0, 10)}. Your training data is stale —`,
    'every datapoint must come from a search you actually ran, with a date and a source URL.',
  ].filter(Boolean).join('\n');

  const r = await runClaude(RESEARCH_MODE, prompt, undefined);
  // Hand the transcript to the thread so follow-ups can interrogate the run —
  // under Hermes rules, since a follow-up message runs in the Hermes lane.
  if (r.ok) rememberSession(channel.id, 'claude', r.sessionId);

  p.done(`🔬 **company-research — ${ticker}** · ${humanMinutes(p.elapsed())}`);
  await post(channel, r.text);
  if (r.ok) await post(channel, '_Wiki updated. Ask follow-ups in this thread — I\'ll answer read-only from what the run wrote._');
  return { ok: r.ok };
}

// Tickers of the active dossiers, read off the wiki so a new dossier is picked
// up without touching this file. `Company (TICKER).md` is the naming convention.
function activeDossiers() {
  try {
    return readdirSync(join(REPO_ROOT, 'wiki', 'pages'))
      .map(f => f.match(/\(([A-Z]{1,5})\)\.md$/)?.[1])
      .filter(Boolean);
  } catch { return []; }
}

// ---- both, in the order the repo specifies ----------------------------------
// Flow before conviction: the scrape feeds the dossier run, so doing it the
// other way round means redoing it. With no ticker, sweep every active dossier
// off the single scrape — the roster feeds all of them, not just one.
async function runBoth(channel, ticker, extra) {
  const p = await progress(channel, `▶️ **Full run** — X pass first, then the dossiers it moves.`);
  const t = await runTwitter(channel, p);
  if (!t.ok) {
    await post(channel, '_Stopping here — the dossier pass would be working off a stale feed. Fix the above and re-run._');
    return { ok: false };
  }

  const known = activeDossiers();
  // Follow the evidence: update the dossiers this batch actually produced rows
  // for. An explicit ticker overrides that; a batch that touched nothing known
  // falls back to a full sweep so a quiet feed still gets the panel refresh.
  let tickers, why;
  if (ticker) {
    tickers = [ticker];
    why = 'you named it';
  } else if (t.tickers?.length) {
    tickers = t.tickers.filter(tk => known.includes(tk));
    why = `the X batch produced evidence for ${tickers.join(', ')}`;
    if (!tickers.length) { tickers = known; why = 'the batch tagged no active dossier — sweeping all'; }
  } else {
    tickers = known;
    why = 'nothing new from the feed — running the full sweep anyway for the panel refresh';
  }

  if (!tickers.length) {
    await post(channel, '⚠️ No dossiers found in `wiki/pages/`. Name a ticker: `!run NVDA`.');
    return { ok: false };
  }

  const skipped = known.filter(k => !tickers.includes(k));
  await post(channel, `📌 Updating **${tickers.join(', ')}** — ${why}.`
    + (skipped.length ? ` Untouched this run: ${skipped.join(', ')}.` : ''));

  const failed = [];
  for (const [i, tk] of tickers.entries()) {
    const label = tickers.length > 1 ? ` (${i + 1} of ${tickers.length})` : '';
    const r = await runResearch(channel, tk, extra,
      await progress(channel, `🔬 Dossier${label}: **company-research** on **${tk}**…`),
      t.evidenceFile);
    if (!r.ok) failed.push(tk);
  }

  if (failed.length) await post(channel, `⚠️ Dossier pass failed for: ${failed.join(', ')}. The rest went through.`);
  return { ok: failed.length < tickers.length };
}

// ---- the Hermes read, filed after the producers -----------------------------
async function runBrief(channel, what) {
  const p = await progress(channel, '📨 Hermes is reading what that changed…');
  try {
    const prompt = [
      `The ${what} run just finished. Compose the dispatch read for it.`,
      `Today is ${new Date().toISOString().slice(0, 10)}.`,
    ].join('\n');
    const r = await runCodex(BRIEF_MODE, prompt, undefined);
    p.done(`📨 **Hermes read** · ${humanMinutes(p.elapsed())}`);
    await post(channel, r.text);

    // Keep the delivery watermark honest. Hermes stays read-only; the bot writes.
    if (r.ok) {
      try {
        const line = `\n## [${new Date().toISOString().slice(0, 10)}] dispatch | post-run brief (${what}) — delivered to Discord thread "${channel.name}"\n`;
        writeFileSync(join(REPO_ROOT, 'hermes', 'dispatch-log.md'), line, { flag: 'a' });
      } catch (e) { console.error('could not append to dispatch-log:', e.message); }
    }
  } catch (e) {
    console.error('brief error:', e);
    p.done('📨 Hermes read — failed');
    await post(channel, '⚠️ The run finished, but the Hermes summary broke. The wiki is still updated.');
  }
}

// Wrapper that owns the in-flight slot for whichever producer job runs.
async function runJob(channel, label, fn) {
  if (jobInFlight) jobInFlight.threadName = channel.name;
  try {
    const res = await fn();
    // Only brief when there was actually a successful run to carry.
    if (res?.ok !== false) await runBrief(channel, label);
  } catch (e) {
    console.error(`${label} error:`, e);
    await channel.send(`⚠️ The ${label} run broke. Check \`~/Library/Logs/hermes-bot.err.log\`.`).catch(() => {});
  } finally {
    jobInFlight = null;
  }
}

// One serial queue per channel so rapid messages don't race the same --resume.
const queues = new Map();
function enqueue(channelId, task) {
  const prev = queues.get(channelId) || Promise.resolve();
  const next = prev.then(task).catch(e => console.error('task error:', e));
  queues.set(channelId, next);
  return next;
}

client.once(Events.ClientReady, c => {
  console.log(`Hermes bot online as ${c.user.tag}`);
  console.log(`  owner: ${CONFIG.ownerUserId || '(unset)'}`);
  console.log(`  hermes channel: ${CONFIG.hermesChannelId || '(unset)'} | general channel: ${CONFIG.generalChannelId || '(unset)'}`);
});

client.on(Events.MessageCreate, async (msg) => {
  if (msg.author.bot || msg.system) return;
  if (CONFIG.ownerUserId && msg.author.id !== CONFIG.ownerUserId) return; // owner-only
  const mode = modeForMessage(msg);
  if (!mode) return;                                          // only configured channels + their threads
  const content = (msg.content || '').trim();
  if (!content) return;

  const inThread = msg.channel.isThread();

  if (content === '!reset') {
    if (!inThread) { await msg.reply('Post a message here and I\'ll open a fresh thread — nothing to reset in the channel.'); return; }
    delete sessions[msg.channelId];
    saveSessions(sessions);
    await msg.reply('🧹 Context cleared — this thread starts over from here.');
    return;
  }

  const cmd = parseCommand(content);
  if (cmd?.kind === 'help') { await msg.reply(HELP); return; }

  const isProducer = PRODUCER_KINDS.has(cmd?.kind);
  if (isProducer) {
    if (mode.name !== 'Hermes') {
      await msg.reply('Producer runs belong in the briefs channel — that\'s where the trading context lives.');
      return;
    }
    // `!run` with no ticker is a deliberate full sweep, not a mistake.
    if (cmd.kind === 'research' && !cmd.ticker) {
      await msg.reply('Which name? e.g. `!research NVDA` — or `!run` to do the scrape and every dossier.');
      return;
    }
    if (jobInFlight) {
      const b = jobInFlight;
      await msg.reply(`⏳ Already running **${b.label}** (${humanMinutes(Date.now() - b.startedAt)} in)${b.threadName ? ` in *${b.threadName}*` : ''}. One producer run at a time — they write to the wiki.`);
      return;
    }
    const label = cmd.kind === 'twitter' ? 'X roster scrape'
                : cmd.kind === 'both'    ? `full run · ${cmd.ticker || 'all dossiers'}`
                :                          `dossier · ${cmd.ticker}`;
    jobInFlight = { label, startedAt: Date.now(), threadName: null };
  }

  // In the parent channel: open a new thread and start a fresh session in it.
  // Inside a thread: keep going with that thread's session.
  let channel = msg.channel;
  if (!inThread) {
    const today = new Date().toISOString().slice(0, 10);
    const name = cmd?.kind === 'twitter'  ? `X roster · ${today}`
               : cmd?.kind === 'both'     ? `Full run: ${cmd.ticker || today}`
               : cmd?.kind === 'research' ? `Research: ${cmd.ticker}`
               :                            content;
    try {
      channel = await msg.startThread({ name: threadName(name), autoArchiveDuration: THREAD_ARCHIVE_MINUTES });
    } catch (e) {
      if (isProducer) jobInFlight = null;   // never strand the slot
      console.error('could not create thread:', e.message);
      await msg.reply(`⚠️ Couldn't open a thread (${e.message.slice(0, 150)}). The bot needs **Create Public Threads** + **Send Messages in Threads** in this channel.`).catch(() => {});
      return;
    }
  }

  // Deliberately not queued and not awaited: these take many minutes and must
  // not block chat in other threads.
  if (isProducer) {
    const run = cmd.kind === 'twitter' ? () => runTwitter(channel)
              : cmd.kind === 'both'    ? () => runBoth(channel, cmd.ticker, cmd.extra)
              :                          () => runResearch(channel, cmd.ticker, cmd.extra);
    runJob(channel, jobInFlight.label, run);
    return;
  }

  enqueue(channel.id, async () => {
    let typing = null;
    try {
      await channel.sendTyping();
      typing = setInterval(() => channel.sendTyping().catch(() => {}), 8000);
      // Read the session at run time, not queue time, so back-to-back messages
      // in one thread chain instead of racing the same --resume.
      const r = await runCodex(mode, content, sessionFor(channel.id, 'codex'));
      if (r.ok) rememberSession(channel.id, 'codex', r.sessionId);
      for (const part of chunk(r.text)) { await channel.send(part); }
    } catch (e) {
      console.error('handler error:', e);
      await channel.send('⚠️ Something broke handling that message.').catch(() => {});
    } finally {
      if (typing) clearInterval(typing);
    }
  });
});

client.login(TOKEN).catch(e => { console.error('login failed:', e.message); process.exit(1); });
