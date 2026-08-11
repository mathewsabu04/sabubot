// Hermes interactive Discord bridge.
//
// Connects to Discord's gateway and, for messages FROM the owner in one of the
// configured channels, shells out to headless Codex and posts the reply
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
import { analyzeOhlcv } from '../../workspace-code/trading-agent/scripts/technical-analysis.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');           // sabubot/
const CFG_DIR = join(homedir(), '.config', 'sabubot');
const TOKEN_FILE = join(CFG_DIR, 'discord-bot-token');
const CONFIG_FILE = join(CFG_DIR, 'bot.json');
const SESSIONS_FILE = join(CFG_DIR, 'bot-sessions.json');
const GENERAL_WORKDIR = join(CFG_DIR, 'general-workdir');
const RUNS_DIR = join(CFG_DIR, 'runs');            // scraped batches handed to Codex

// Codex starts a fresh agent turn for every ordinary Discord message and may
// need to read the repo instructions before it can answer. Three minutes made
// normal Hermes chat fail under routine service latency, so give it a useful
// interactive budget without changing the longer producer caps below.
const CODEX_TIMEOUT_MS = 8 * 60_000;
const RESEARCH_TIMEOUT_MS = 25 * 60_000;  // a dossier run gathers for a long time
const FULL_RUN_TIMEOUT_MS = 90 * 60_000;  // canonical /run may update every active dossier
const RESEARCH_TICK_MS = 120_000;         // how often the "still working" note updates
const MAX_DISCORD_CHARS = 1900;
const THREAD_ARCHIVE_MINUTES = 1440;   // 24h of quiet, then Discord archives it
const MAX_THREAD_NAME = 90;            // Discord's cap is 100

// Every Discord lane uses Codex. Sol provides the strongest reasoning for both
// carry-only Hermes replies and the research producer lanes; the Node process
// retains browser/sheet I/O.
const CODEX_BIN = process.env.HERMES_CODEX_BIN?.trim() || '/Applications/ChatGPT.app/Contents/Resources/codex';
const CODEX_MODEL = process.env.HERMES_CODEX_MODEL?.trim() || 'gpt-5.6-sol';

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
  '(/twitter-research or /company-research). Carry the producer artifacts without changing them.',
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
  '  Do evidence gathering via WebSearch/WebFetch only, and never',
  '  guess at sheet contents. (The bot writes Dossier-Feed rows on its own after a',
  '  `!twitter` pass.)',
  '• Gather INLINE. Do not spawn subagents — Mathew has not asked for the fan-out.',
  '• Propose, never apply, changes to the layers of the AI Infrastructure Value Chain map.',
  '',
  'Write your findings to the wiki as the skill specifies (the dossier page, index.md,',
  'log.md) — the wiki is the deliverable, not this message. Then reply with the DELTA',
  'READ only: driver movement, notable new datapoints, the confidence split, open questions,',
  'map proposals, and what you deferred for a live session.',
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
  'hermes/dispatch-log.md for what was already delivered (do not repeat old news), and the newest',
  'workspace-code/trading-agent/outputs/action-agent audit report created by this run.',
  '',
  'Rank it the way a Hermes brief is always ranked: driver movement → unresolved/aging →',
  'awaiting-Mathew → catalysts → coverage gaps.',
  'Lead with the single most important thing. Skip empty sections entirely rather than',
  'printing headers with nothing under them.',
  '',
  'For every touched dossier, state an explicit **Conviction change**: Raised, Unchanged,',
  'Lowered, or Insufficient evidence. Explain why using only fresh, verified driver evidence;',
  'say `none` when conviction did not change. Never infer a raise from a favorable chart alone.',
  '',
  'Also state **Policy-review readiness** from the persisted analysis-agent packet: ready for',
  'Mathew\'s policy review, or blocked (and name the blocker). Use its research gate, driver',
  'state, and technical-confirmation result exactly. A supportive chart may add confirmation only',
  'after fresh strengthening research; a mixed, adverse, or unavailable chart is not a research',
  'blocker. Never call a stock investable, recommend an investment, or give buy/sell/size/timing advice.',
  '',
  'When the audit report contains an order result, add one factual **Paper action** line: ticker,',
  'BUY or SELL, shares, broker status, and fill price when available. A completed SELL may state',
  'its broker-derived realized P/L before fees. A completed BUY must say amount spent and',
  '`unrealized P/L pending`; a pending or rejected order must not be called a completed trade.',
  'For an open scoped position with broker-reported unrealized P/L, include that current P/L even',
  'when no new order was submitted. This is an execution receipt, not investment advice.',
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
  sandbox: 'read-only',
};

const RESEARCH_MODE = {
  name: 'Research',
  cwd: REPO_ROOT,
  allowedTools: ['Skill', 'Read', 'Grep', 'Glob', 'Write', 'Edit', 'WebSearch', 'WebFetch', 'TodoWrite'],
  system: RESEARCH_SYSTEM,
  timeoutMs: RESEARCH_TIMEOUT_MS,
  search: true,
  sandbox: 'workspace-write',
};

// `!run` is the Discord transport for the project's canonical `/run` skill.
// The one intentional transport exception is X/Sheets: the bot already did
// that authenticated browser work before this mode starts, then hands its
// triaged result to the skill for the remaining authoritative steps.
const FULL_RUN_SYSTEM = [
  'You are executing the canonical project-level `/run` workflow for Mathew.',
  'Read workspace-code/trading-agent/run/SKILL.md in full before acting, then follow it exactly.',
  'Also read the complete instructions for company-research, technical-analysis, analysis-agent, and action-agent',
  'that the run skill requires, together with the repository and wiki instructions it names.',
  '',
  'DISCORD HANDOFF: Hermes already completed `/run` step 3 in its dedicated authenticated',
  'browser: X collection, whole-feed triage, material-claim verification, Dossier Feed append, and watermark handling.',
  'The prompt supplies the resulting triaged TSV. Do not scrape X, attempt login, or write the sheet.',
  'Treat that successful handoff as the completed feed-intake step and continue with canonical steps 4–8.',
  '',
  'For an explicit ticker, process only that dossier. With no ticker, process every active dossier',
  'listed by the canonical workflow. Use the skill’s local Alpaca technical-data adapter; if it lacks',
  'usable credentials or data, report technical availability honestly and keep research unchanged.',
  'Persist each analysis-agent packet, including its wiki index and log updates, as `/run` requires.',
  'Then invoke action-agent only for this run\'s selected ticker scope. `/run` is authorized to execute',
  'only policy-approved orders against the Alpaca paper endpoint. Carry ticker, side, shares, broker',
  'status, fill price, and the correct realized/unrealized P/L label from the broker receipt.',
  'Run the action command from workspace-code/trading-agent so it can resolve its local policy and .env.',
  'Gather inline; do not spawn subagents. Never make a discretionary trading recommendation.',
  'Reply only with the canonical concise end-of-run read for Discord.',
].join('\n');

const FULL_RUN_MODE = {
  name: 'Full run',
  cwd: REPO_ROOT,
  allowedTools: ['Read', 'Grep', 'Glob', 'Write', 'Edit', 'WebSearch', 'WebFetch', 'Shell', 'TodoWrite'],
  system: FULL_RUN_SYSTEM,
  timeoutMs: FULL_RUN_TIMEOUT_MS,
  search: true,
  sandbox: 'workspace-write',
};

// This is a read-only interpretation pass over a completed dossier update and
// a locally computed chart packet. It owns the research gate; the chart packet
// cannot create a research-supported result by itself.
const ANALYSIS_SYSTEM = [
  'You are running a research-first analysis packet for Mathew after a completed company-research run.',
  'Invoke the `analysis-agent` skill and follow its guardrails. Read the repo CLAUDE.md and',
  'workspace-code/trading-agent/CLAUDE.md first.',
  '',
  'HEADLESS LIMITS: no browser, no Google Sheet, and no web search. Read the current dossier and',
  'the technical JSON file named in the prompt. The dossier update that just completed is the',
  'research source of truth for this pass. Do not invent feed coverage you cannot inspect.',
  '',
  'Apply the research gate FIRST. Weakening, Contested, Stale, Insufficient, or materially adverse',
  'verified research means `blocked_by_research`; no chart result can change that. Only fresh,',
  'Strengthening research may receive technical confirmation. If research is supported but technicals',
  'are mixed, adverse, missing, or unavailable, say `no technical confirmation` and leave the',
  'research result unchanged. Never treat a negative chart as a blocker.',
  '',
  'Reply with a concise Technical Analysis section: research gate, daily state, two-hour state,',
  '9/20 EMA, RSI, volume, pattern candidates/confirmations, technical-confirmation status, and',
  'data limitations. Under 180 words, plain text for Discord. Do not write wiki files and do not',
  'give buy/sell/size/timing advice.',
].join('\n');

const ANALYSIS_MODE = {
  name: 'Analysis',
  cwd: REPO_ROOT,
  allowedTools: ['Skill', 'Read', 'Grep', 'Glob'],
  system: ANALYSIS_SYSTEM,
  timeoutMs: 6 * 60_000,
  search: false,
  sandbox: 'read-only',
};

// The scrape already happened in this Node process — Codex only ever sees a
// finished JSON file. It gets no browser and no shell.
const TRIAGE_SYSTEM = [
  'You are running the triage half of `twitter-research` for Mathew, triggered from Discord.',
  'Do NOT invoke the `twitter-research` skill: its full workflow begins a live-browser scrape,',
  'which already happened in the bot process. Read the repo CLAUDE.md,',
  'workspace-code/trading-agent/CLAUDE.md and wiki/CLAUDE.md first. You may read the skill file',
  'only for its whole-feed triage and verification rules, never to run its browser or sheet steps.',
  '',
  'The scrape is ALREADY DONE. A JSON file of new posts is named in the prompt — Read it.',
  'Do not try to open a browser or visit X; you have neither. Those posts are your raw batch.',
  'The bot has already completed X authentication, so never report an X login problem.',
  '',
  'Your job is steps 4 onward of the skill:',
  '• Triage every unique raw post against the active dossiers named in the wiki: classify it as',
  '  existing-driver evidence, disconfirming/emerging risk, possible new driver/ecosystem implication,',
  '  or irrelevant. Retain every row in the TSV. Use the Driver field labels from twitter-research:',
  '  normal/Discovery driver tags, `Review · <ticker> · disconfirming|emerging risk|new driver`, or',
  '  `Ignored · outside active research scope`. Do not drop a post merely because it has no current driver.',
  '• Run the verification gate on every non-ignored row that could materially move a driver or',
  '  justify a new one: WebSearch the claim,',
  '  WebFetch the primary source where one plausibly exists, and EARN the Confidence label',
  '  (Confirmed / Reported / Rumor / Contested). Never assign a label by how credible it feels.',
  '  A Rumor never moves a driver alone. Report single-sourced claims AS single-sourced.',
  '• X posts are never evidence on their own — the traced primary/secondary source is.',
  '',
  'Write every triaged row as TSV to hermes/pending/dossier-feed-<today>.tsv, creating it if',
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
  'Then reply with the read only: how many raw posts were scanned; counts for existing-driver,',
  'disconfirming/emerging, possible-new-driver, and irrelevant rows; the confidence split for',
  'material rows; notable items with traced sources; and anything that needs Mathew. Under ~250',
  'words, plain text, for a Discord thread.',
  '',
  'RESEARCH, NEVER ADVICE — no buy/sell/size/timing. An empty batch is a fine result; say so.',
].join('\n');

const TRIAGE_MODE = {
  name: 'Triage',
  cwd: REPO_ROOT,
  allowedTools: ['Read', 'Grep', 'Glob', 'Write', 'Edit', 'WebSearch', 'WebFetch', 'TodoWrite'],
  system: TRIAGE_SYSTEM,
  timeoutMs: RESEARCH_TIMEOUT_MS,
  search: true,
  sandbox: 'workspace-write',
};

function modeForChannel(channelId) {
  if (channelId === CONFIG.hermesChannelId) {
    return { name: 'Hermes', cwd: REPO_ROOT, allowedTools: ['Read', 'Grep', 'Glob'], system: HERMES_SYSTEM, search: false, sandbox: 'read-only' };
  }
  if (channelId === CONFIG.generalChannelId) {
    return { name: 'General', cwd: GENERAL_WORKDIR, allowedTools: ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch'], system: GENERAL_SYSTEM, search: true, sandbox: 'read-only' };
  }
  return null;
}

// A message is in scope if it sits in a configured channel, or in a thread whose
// parent is one — the thread inherits the parent channel's lane.
function modeForMessage(msg) {
  const lane = msg.channel?.isThread?.() ? msg.channel.parentId : msg.channelId;
  return lane ? modeForChannel(lane) : null;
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
    const startedAt = Date.now();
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

    const args = ['--ask-for-approval', 'never', '--sandbox', mode.sandbox || 'read-only', '-C', mode.cwd];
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

    const child = execFile(CODEX_BIN, args, {
      cwd: mode.cwd,
      timeout: mode.timeoutMs || CODEX_TIMEOUT_MS,
      maxBuffer: 32 * 1024 * 1024,
      env: process.env,
    }, (err, stdout, stderr) => {
      if (err && err.killed) {
        console.error(`codex ${mode.name} timed out after ${humanMinutes(Date.now() - startedAt)} (limit ${humanMinutes(mode.timeoutMs || CODEX_TIMEOUT_MS)})`);
        return res({ ok: false, text: `⚠️ Hermes reached its ${Math.round((mode.timeoutMs || CODEX_TIMEOUT_MS) / 60000)}-minute response limit. Try again, or send \`!reset\` in this thread if it keeps happening.` });
      }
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
    // Codex receives its prompt as an argument. Closing stdin prevents it from
    // waiting for additional input when Hermes runs under launchd.
    child.stdin?.end();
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
  '`!run` — runs the canonical `/run` workflow: scrape X, paste rows, update dossiers, technical context, and analysis packets.',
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
// — and deliberately so. Validating here keeps shell access out of the triage
// instructions and prevents malformed rows from reaching the sheet.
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
// Node scrapes; Codex triages a JSON file. Watermarks advance only after the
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

  // Hand Codex a file rather than stuffing a few hundred posts into argv.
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

  const r = await runCodex(TRIAGE_MODE, prompt, undefined);
  if (r.ok) {
    saveWatermarks(scrape.nextWatermarks);   // only now are these posts accounted for
    rememberSession(channel.id, 'codex', r.sessionId);
  }

  p.done(`🐦 **X pass** · ${scrape.posts.length} new posts · ${humanMinutes(p.elapsed())}`);
  await post(channel, r.text);
  if (!r.ok) await post(channel, '_Watermarks were NOT advanced — these posts will be re-read next run._');
  if (scrape.errors.length) await post(channel, `⚠️ Accounts that errored: ${scrape.errors.join('; ')}`);

  const queued = r.ok ? await pasteQueuedRows(channel) : { tickers: [], evidenceFile: null };
  return { ok: r.ok, posts: scrape.posts.length, ...queued };
}

// Which dossiers this batch materially concerns, read from all ticker tokens in
// the Driver column (`NVDA · D2 supply`, `Review · NVDA · emerging risk`, or
// `Discovery · AMD · D3 competition`). This lets a review item reach its dossier
// pass even before it maps to a pre-existing driver.
function tickersInRows(tsv) {
  const found = new Set();
  const active = new Set(activeDossiers().map((ticker) => ticker.toUpperCase()));
  for (const line of tsv.split('\n')) {
    const driver = line.split('\t')[5] || '';
    const labels = driver.split('·').map((label) => label.trim().toUpperCase());
    if (labels.includes('BOTH')) { found.add('NVDA'); found.add('AMD'); }
    for (const label of labels) {
      if (active.has(label)) found.add(label);
    }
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
    // This is the link between the two skills: the scrape's triaged rows become
    // the starting evidence and review queue, rather than the dossier pass
    // re-deriving everything from scratch beside them.
    evidenceFile ? [
      '',
      'The X pass that just ran produced triaged rows for this batch, here (TSV, Dossier Feed',
      `column order — see hermes/pending/README.md for the schema): ${evidenceFile}`,
      'Read it FIRST. Retain every row in the feed read. Carry earned Confidence labels, do not',
      're-litigate them, and do not re-verify what is already Confirmed. Assess normal driver',
      'rows plus `Review` rows for disconfirming evidence, emerging risks, or new drivers; count',
      '`Ignored` rows without deep research. Only verified material evidence can update the ledger.',
      'Then do your normal off-thesis breadth search for what the feed did NOT cover.',
      'Lead the report with what the feed moved.',
    ].join('\n') : '',
    `Today is ${new Date().toISOString().slice(0, 10)}. Your training data is stale —`,
    'every datapoint must come from a search you actually ran, with a date and a source URL.',
  ].filter(Boolean).join('\n');

  const r = await runCodex(RESEARCH_MODE, prompt, undefined);
  // Hand the transcript to the thread so follow-ups can interrogate the run —
  // under Hermes rules, since a follow-up message runs in the Hermes lane.
  if (r.ok) rememberSession(channel.id, 'codex', r.sessionId);

  p.done(`🔬 **company-research — ${ticker}** · ${humanMinutes(p.elapsed())}`);
  await post(channel, r.text);
  if (r.ok) await post(channel, '_Wiki updated. Ask follow-ups in this thread — I\'ll answer read-only from what the run wrote._');
  return { ok: r.ok };
}

async function runCanonicalFullRun(channel, ticker, extra, evidenceFile) {
  const scope = ticker ? `**${ticker}**` : '**all active dossiers**';
  const p = await progress(channel, `🔬 Running the canonical **/run** workflow for ${scope}…`);
  const prompt = [
    ticker ? `Run /run ${ticker}.` : 'Run /run for all active dossiers.',
    extra ? `Mathew's focus for this run: ${extra}` : '',
    '',
    'The Discord transport has already completed the X/feed intake successfully.',
    `Triaged feed TSV for this run: ${evidenceFile || '(the feed was empty; no TSV was needed)'}.`,
    'Read that file first when it is present. Its rows were triaged and appended to Dossier Feed by',
    'the bot; carry verified labels without re-running intake, assess `Review` rows for emerging',
    'risks or new drivers, and count `Ignored` rows without deep research.',
    `Today is ${new Date().toISOString().slice(0, 10)}.`,
  ].filter(Boolean).join('\n');
  const r = await runCodex(FULL_RUN_MODE, prompt, undefined);
  if (r.ok) rememberSession(channel.id, 'codex', r.sessionId);
  p.done(`🔬 **canonical /run** · ${humanMinutes(p.elapsed())}`);
  await post(channel, r.text);
  if (r.ok) await post(channel, '_Canonical run artifacts are saved to the wiki. Follow-ups here stay read-only._');
  return { ok: r.ok };
}

// Yahoo's chart endpoint is deliberately isolated here so a paid/licensed
// provider can replace it later without changing the technical-analysis engine.
// The result is always labelled with its provider and adjustment limitations.
async function fetchYahooBars(ticker, interval, range) {
  const url = new URL(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}`);
  url.searchParams.set('interval', interval);
  url.searchParams.set('range', range);
  url.searchParams.set('events', 'history');
  url.searchParams.set('includeAdjustedClose', 'true');
  url.searchParams.set('includePrePost', 'false');

  const response = await fetch(url, { headers: { 'User-Agent': 'sabubot-research/1.0' } });
  if (!response.ok) throw new Error(`Yahoo Finance ${interval} request returned HTTP ${response.status}`);
  const payload = await response.json();
  const result = payload?.chart?.result?.[0];
  const issue = payload?.chart?.error?.description;
  if (!result || issue) throw new Error(issue || `Yahoo Finance returned no ${interval} data`);
  if (result.meta?.dataGranularity && result.meta.dataGranularity !== interval) {
    throw new Error(`Yahoo Finance returned ${result.meta.dataGranularity} data instead of requested ${interval} bars`);
  }

  const quote = result.indicators?.quote?.[0] || {};
  const adjusted = result.indicators?.adjclose?.[0]?.adjclose || [];
  const timestamps = result.timestamp || [];
  const bars = timestamps.map((seconds, index) => ({
    timestamp: new Date(seconds * 1000).toISOString(),
    open: quote.open?.[index],
    high: quote.high?.[index],
    low: quote.low?.[index],
    close: quote.close?.[index],
    adjustedClose: adjusted[index] ?? quote.close?.[index],
    volume: quote.volume?.[index],
    completed: true,
    regularSession: true,
  }));
  // Dropping the final provider bar is conservative: it may be the current
  // in-progress daily or intraday bar, and therefore must not create a signal.
  return { bars: bars.slice(0, -1), timezone: result.meta?.exchangeTimezoneName || 'unknown' };
}

async function technicalSnapshot(ticker) {
  const [dailyResult, twoHourResult] = await Promise.allSettled([
    fetchYahooBars(ticker, '1d', '2y'),
    fetchYahooBars(ticker, '2h', '2y'),
  ]);
  if (dailyResult.status !== 'fulfilled') throw dailyResult.reason;

  const packet = analyzeOhlcv({
    symbol: ticker,
    provider: 'Yahoo Finance chart endpoint',
    timezone: dailyResult.value.timezone,
    adjustmentMethod: 'provider adjusted close; intraday adjusted-close availability may vary',
    retrievedAt: new Date().toISOString(),
    researchGate: 'research_unknown',
    daily: dailyResult.value.bars,
    twoHour: twoHourResult.status === 'fulfilled' ? twoHourResult.value.bars : undefined,
  });
  if (twoHourResult.status !== 'fulfilled') {
    packet.twoHour = { timeframe: 'two_hour', state: 'unavailable', reason: String(twoHourResult.reason?.message || twoHourResult.reason) };
    packet.technicalState = packet.daily.state === 'supportive' ? 'supportive' : packet.daily.state;
    packet.technicalConfirmation = 'absent';
  }
  return packet;
}

async function runTechnicalReview(channel, ticker) {
  const p = await progress(channel, `📈 Computing **technical context** for **${ticker}**…`);
  try {
    const packet = await technicalSnapshot(ticker);
    mkdirSync(RUNS_DIR, { recursive: true });
    const file = join(RUNS_DIR, `technical-${ticker}-${Date.now()}.json`);
    writeJsonFile(file, packet);
    const prompt = [
      `Analyze the completed research update for ${ticker} using this technical packet: ${file}`,
      'The packet is raw descriptive chart context and intentionally has `researchGate: research_unknown`.',
      'Determine the research gate from the freshly updated dossier, then apply the asymmetric rule in your system prompt.',
      `Today is ${new Date().toISOString().slice(0, 10)}.`,
    ].join('\n');
    const analysis = await runCodex(ANALYSIS_MODE, prompt, undefined);
    p.done(`📈 **technical analysis — ${ticker}** · ${humanMinutes(p.elapsed())}`);
    await post(channel, analysis.text);
    return { ok: analysis.ok };
  } catch (error) {
    p.done(`📈 **technical analysis — ${ticker}** · unavailable`);
    await post(channel, `⚠️ Technical context unavailable for **${ticker}**: ${String(error.message || error).slice(0, 250)}. Research results are unchanged.`);
    return { ok: false };
  }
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

// ---- canonical full run, with Discord handling the authenticated intake -----
// Flow before conviction: the bot completes the X/Sheet portion first, then
// hands it to the project's `/run` workflow for every remaining canonical step.
async function runBoth(channel, ticker, extra) {
  const p = await progress(channel, '▶️ **Full run** — X intake first, then the canonical /run workflow.');
  const t = await runTwitter(channel, p);
  if (!t.ok) {
    await post(channel, '_Stopping here — canonical /run would be working off a stale feed. Fix the above and re-run._');
    return { ok: false };
  }
  return runCanonicalFullRun(channel, ticker, extra, t.evidenceFile);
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

async function removeAccidentalSlashRunCommand() {
  if (!CONFIG.hermesChannelId) return;
  const channel = await client.channels.fetch(CONFIG.hermesChannelId);
  if (!channel?.guild) return;
  const command = (await channel.guild.commands.fetch()).find(c => c.name === 'run');
  if (command) {
    await command.delete();
    console.log('Removed the accidental Discord /run command; use !run.');
  }
}

function fullRunLabel(ticker) {
  return `full run · ${ticker || 'all dossiers'}`;
}

function fullRunThreadName(ticker) {
  const today = new Date().toISOString().slice(0, 10);
  return `Full run: ${ticker || today}`;
}

// One serial queue per channel so rapid messages don't race the same --resume.
const queues = new Map();
function enqueue(channelId, task) {
  const prev = queues.get(channelId) || Promise.resolve();
  const next = prev.then(task).catch(e => console.error('task error:', e));
  queues.set(channelId, next);
  return next;
}

client.once(Events.ClientReady, async c => {
  console.log(`Hermes bot online as ${c.user.tag}`);
  console.log(`  owner: ${CONFIG.ownerUserId || '(unset)'}`);
  console.log(`  hermes channel: ${CONFIG.hermesChannelId || '(unset)'} | general channel: ${CONFIG.generalChannelId || '(unset)'}`);
  try {
    await removeAccidentalSlashRunCommand();
  } catch (e) {
    console.error('could not remove accidental /run:', e.message);
  }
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
                : cmd.kind === 'both'    ? fullRunLabel(cmd.ticker)
                :                          `dossier · ${cmd.ticker}`;
    jobInFlight = { label, startedAt: Date.now(), threadName: null };
  }

  // In the parent channel: open a new thread and start a fresh session in it.
  // Inside a thread: keep going with that thread's session.
  let channel = msg.channel;
  if (!inThread) {
    const today = new Date().toISOString().slice(0, 10);
    const name = cmd?.kind === 'twitter'  ? `X roster · ${today}`
               : cmd?.kind === 'both'     ? fullRunThreadName(cmd.ticker)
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
