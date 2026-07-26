// Hermes interactive Discord bridge.
//
// Connects to Discord's gateway and, for messages FROM the owner in one of the
// configured channels, shells out to headless `claude -p` and posts the reply
// back. Routes by channel:
//   • hermesChannelId  -> Hermes lane: read-only over the sabubot repo, carry
//                         never originate, research-never-advice.
//   • generalChannelId -> general assistant (can WebSearch), neutral workdir.
//
// It responds ONLY to the configured owner user id, ONLY in the two configured
// channels. Everything else is ignored. Conversation continuity is preserved
// per channel via claude's --resume; `!reset` starts a fresh thread.
//
// Config (all outside the vault):
//   token   : $HERMES_DISCORD_BOT_TOKEN  or  ~/.config/sabubot/discord-bot-token
//   ids     : ~/.config/sabubot/bot.json  { ownerUserId, hermesChannelId, generalChannelId }
//   sessions: ~/.config/sabubot/bot-sessions.json  (auto-managed)

import { Client, GatewayIntentBits, Events, Partials } from 'discord.js';
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');           // sabubot/
const CFG_DIR = join(homedir(), '.config', 'sabubot');
const TOKEN_FILE = join(CFG_DIR, 'discord-bot-token');
const CONFIG_FILE = join(CFG_DIR, 'bot.json');
const SESSIONS_FILE = join(CFG_DIR, 'bot-sessions.json');
const GENERAL_WORKDIR = join(CFG_DIR, 'general-workdir');

const CLAUDE_TIMEOUT_MS = 180_000;
const MAX_DISCORD_CHARS = 1900;

// Pinned so the bot doesn't silently drift with the CLI's default model.
// Override with $HERMES_CLAUDE_MODEL if you need a one-off.
const CLAUDE_MODEL = process.env.HERMES_CLAUDE_MODEL?.trim() || 'claude-opus-5';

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

function modeForChannel(channelId) {
  if (channelId === CONFIG.hermesChannelId) {
    return { name: 'Hermes', cwd: REPO_ROOT, allowedTools: ['Read', 'Grep', 'Glob'], system: HERMES_SYSTEM };
  }
  if (channelId === CONFIG.generalChannelId) {
    return { name: 'General', cwd: GENERAL_WORKDIR, allowedTools: ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch'], system: GENERAL_SYSTEM };
  }
  return null;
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
      timeout: CLAUDE_TIMEOUT_MS,
      maxBuffer: 32 * 1024 * 1024,
      env: process.env,
    }, (err, stdout, stderr) => {
      if (err && err.killed) return res({ ok: false, text: '⚠️ Timed out before Hermes finished. Try a narrower question.' });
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

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent, GatewayIntentBits.DirectMessages],
  partials: [Partials.Channel],
});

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
  if (msg.author.bot) return;
  if (CONFIG.ownerUserId && msg.author.id !== CONFIG.ownerUserId) return; // owner-only
  const mode = modeForChannel(msg.channelId);
  if (!mode) return;                                                       // only configured channels
  const content = (msg.content || '').trim();
  if (!content) return;

  if (content === '!reset') {
    delete sessions[msg.channelId];
    saveSessions(sessions);
    await msg.reply('🧵 Fresh thread — previous context cleared.');
    return;
  }

  enqueue(msg.channelId, async () => {
    let typing = null;
    try {
      await msg.channel.sendTyping();
      typing = setInterval(() => msg.channel.sendTyping().catch(() => {}), 8000);
      const r = await runClaude(mode, content, sessions[msg.channelId]);
      if (r.ok && r.sessionId) { sessions[msg.channelId] = r.sessionId; saveSessions(sessions); }
      for (const part of chunk(r.text)) { await msg.channel.send(part); }
    } catch (e) {
      console.error('handler error:', e);
      await msg.channel.send('⚠️ Something broke handling that message.').catch(() => {});
    } finally {
      if (typing) clearInterval(typing);
    }
  });
});

client.login(TOKEN).catch(e => { console.error('login failed:', e.message); process.exit(1); });
