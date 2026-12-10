// X/Twitter scraping for the Hermes bot, over Chrome's DevTools protocol.
//
// This is the half of `twitter-research` that needed a live browser. It drives a
// DEDICATED Chrome profile (not Mathew's everyday one) that is logged into X and
// nothing else, so the debugging port's blast radius is that one account.
//
// Deliberately NOT an MCP server: the bot's Node process does the scraping and
// hands Claude a finished JSON array. Claude never touches the browser, never
// gets Bash, and can't reach anything this file doesn't hand it.
//
// Chrome must expose a debugging port. We spawn it ourselves if it's not up.
// Logging in is Mathew's job — we detect a logged-out profile and say so.

import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const CFG_DIR = join(homedir(), '.config', 'sabubot');
const PROFILE_DIR = join(CFG_DIR, 'chrome-research-profile');
const WATERMARK_FILE = join(CFG_DIR, 'x-watermarks.json');
const ROSTER_FILE = join(CFG_DIR, 'x-roster.json');

export const CDP_PORT = Number(process.env.SABUBOT_CDP_PORT || 9333);
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// The standing core roster plus Mathew's approved AI/lab and curated sources.
// Handle case matters for display, not for matching.
// `x.com/Jukanlosreve` is dead — the live handle is jukan05 (learned 2026-07-23).
const CORE_DOSSIER_ROSTER = [
  'wallstengine', 'TheTranscript_', 'jukan05', 'dnystedt',
  'firstadopter', 'dylan522p', 'SKundojjala',
];

const ADDITIONAL_TRUSTED_ROSTER = ['aleabitoreddit', 'amitisinvesting'];

// Source identity for this exact roster is preapproved by the trading workflow.
// Materiality, relevance, freshness, deduplication, and trading-policy checks
// still happen downstream.
const AI_LAB_AND_COMPANY_ROSTER = [
  'OpenAI', 'AnthropicAI', 'claudeai', 'GoogleDeepMind', 'GeminiApp',
  'AIatMeta', 'SpaceXSI', 'grok', 'MistralAI', 'cohere', 'Alibaba_Qwen',
  'Kimi_Moonshot', 'HuggingFace', 'nvidia', 'AMD',
];

const CURATED_AI_ROSTER = [
  'karpathy', 'steipete', 'gregisenberg', 'rileybrown', 'levelsio', 'marclou',
  'eptwts', 'vasuman', 'MengTo', 'rryssf', 'Shawnife', 'emollick', 'Hesamation',
];

// Removed after the 2026-08-16 reliability audit. Keep this denylist here so a
// stale ~/.config/sabubot/x-roster.json cannot silently re-add them.
const REMOVED_ROSTER_HANDLES = new Set([
  'AIHighlight', 'corbin_braun', 'jackfriks', 'AIFrontliner', 'EXM7777',
  'godofprompt', 'AriaWestcott', 'AmirMushich', '0xROAS', 'egeberkina',
  'TheAIColony', 'kloss_xyz', 'FutureStacked', 'AlexFinn',
].map(handle => handle.toLowerCase()));

const DEFAULT_ROSTER = [
  ...CORE_DOSSIER_ROSTER,
  ...ADDITIONAL_TRUSTED_ROSTER,
  ...AI_LAB_AND_COMPANY_ROSTER,
  ...CURATED_AI_ROSTER,
];

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- small state files ------------------------------------------------------
function readJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, data) {
  mkdirSync(CFG_DIR, { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2), { mode: 0o600 });
}
function uniqueHandles(handles) {
  const seen = new Set();
  return handles.filter(handle => {
    const key = String(handle).replace(/^@/, '').toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// A local roster file may add sources, but cannot accidentally remove the
// required standing sources above.
export const loadRoster     = () => uniqueHandles([...DEFAULT_ROSTER, ...readJson(ROSTER_FILE, [])])
  .filter(handle => !REMOVED_ROSTER_HANDLES.has(handle.replace(/^@/, '').toLowerCase()));
export const isRemovedRosterHandle = handle => REMOVED_ROSTER_HANDLES.has(
  String(handle).replace(/^@/, '').toLowerCase()
);
export const filterResearchRoster = handles => uniqueHandles(handles)
  .filter(handle => !isRemovedRosterHandle(handle));
export const loadWatermarks = () => readJson(WATERMARK_FILE, {});
export const saveWatermarks = w => writeJson(WATERMARK_FILE, w);

// ---- chrome lifecycle -------------------------------------------------------
async function cdpUp() {
  try {
    const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch { return false; }
}

export async function ensureChrome() {
  if (await cdpUp()) return { ok: true, spawned: false };
  if (!existsSync(CHROME)) return { ok: false, error: 'Google Chrome is not installed at the expected path.' };

  mkdirSync(PROFILE_DIR, { recursive: true });
  // Detached so Chrome outlives a bot restart; the profile keeps the X session.
  const p = spawn(CHROME, [
    `--user-data-dir=${PROFILE_DIR}`,
    `--remote-debugging-port=${CDP_PORT}`,   // binds 127.0.0.1 only
    '--no-first-run', '--no-default-browser-check', '--no-service-autorun',
    '--disable-features=Translate',
    'https://x.com/home',
  ], { detached: true, stdio: 'ignore' });
  p.unref();

  for (let i = 0; i < 30; i++) {
    await sleep(500);
    if (await cdpUp()) return { ok: true, spawned: true };
  }
  return { ok: false, error: 'Chrome started but never opened its debugging port.' };
}

// ---- CDP plumbing -----------------------------------------------------------
class Page {
  constructor(ws) { this.ws = ws; this.id = 0; }

  static async open() {
    const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    const target = list.find(t => t.type === 'page' && !t.url.startsWith('devtools://'));
    if (!target) throw new Error('no page open in the research Chrome');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', () => rej(new Error('could not attach to Chrome')), { once: true });
    });
    const page = new Page(ws);
    await page.send('Page.enable');
    return page;
  }

  send(method, params) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { cleanup(); reject(new Error(`${method} timed out`)); }, 30_000);
      const onMsg = ev => {
        const d = JSON.parse(ev.data);
        if (d.id !== id) return;
        cleanup();
        d.error ? reject(new Error(JSON.stringify(d.error))) : resolve(d.result);
      };
      const cleanup = () => { clearTimeout(timer); this.ws.removeEventListener('message', onMsg); };
      this.ws.addEventListener('message', onMsg);
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    return r.result?.value;
  }

  async goto(url) {
    // A 0-article read right after navigation usually means "not rendered yet",
    // not "empty account" — wait for articles before concluding anything, and
    // retry with a backoff before believing the profile is dead.
    for (let attempt = 0; attempt < 3; attempt++) {
      await this.send('Page.navigate', { url });
      for (let i = 0; i < 30; i++) {
        await sleep(500);
        if (await this.evaluate(`document.querySelectorAll('article').length > 0`)) return { ok: true };
      }
      // Distinguish "X is throttling us" from "this account has no posts" —
      // they look identical (zero articles) but mean opposite things.
      const state = await this.evaluate(`(() => {
        const t = document.body.innerText || '';
        if (/rate limit|Something went wrong|Try again/i.test(t)) return 'throttled';
        if (/doesn.t exist|account is suspended/i.test(t)) return 'gone';
        if (/hasn.t posted|no posts yet/i.test(t)) return 'empty';
        return 'unknown';
      })()`);
      if (state === 'gone')  return { ok: false, reason: 'account does not exist or is suspended' };
      if (state === 'empty') return { ok: true, empty: true };
      await sleep(5000 * (attempt + 1));   // back off before retrying
      if (state === 'throttled') await sleep(15000);
    }
    return { ok: false, reason: 'timeline never rendered (X may be throttling)' };
  }

  close() { try { this.ws.close(); } catch {} }
}

// Runs inside the page. Pulls the fields the triage actually needs.
const EXTRACT = `(() => {
  const out = [];
  for (const a of document.querySelectorAll('article')) {
    const timeEl = a.querySelector('time');
    const link = timeEl?.closest('a')?.getAttribute('href') || '';
    const m = link.match(/^\\/([^/]+)\\/status\\/(\\d+)/);
    if (!m) continue;
    const textEl = a.querySelector('[data-testid="tweetText"]');
    const social = a.querySelector('[data-testid="socialContext"]')?.innerText || '';
    out.push({
      id: m[2], handle: '@' + m[1],
      ts: timeEl?.getAttribute('datetime') || null,
      repost: /repost/i.test(social),
      pinned: /pinned/i.test(social),
      text: (textEl?.innerText || '').replace(/\\s+/g, ' ').trim(),
      url: 'https://x.com' + link,
    });
  }
  return out;
})()`;

export async function isLoggedIn(page) {
  await page.send('Page.navigate', { url: 'https://x.com/home' });
  for (let i = 0; i < 20; i++) {
    await sleep(500);
    if (await page.evaluate(`!!document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]')`)) return true;
  }
  return false;
}

/**
 * Walk one account's timeline, newest first, stopping at `since` (a status id
 * already seen). X virtualizes the list — off-screen posts leave the DOM — so
 * this reads, scrolls, and accumulates rather than reading once.
 */
export async function scrapeAccount(page, handle, since, maxScrolls = 30) {
  const clean = handle.replace(/^@/, '');
  const nav = await page.goto(`https://x.com/${clean}`);
  if (!nav.ok)  return { handle: '@' + clean, error: nav.reason, posts: [] };
  if (nav.empty) return { handle: '@' + clean, posts: [], reachedWatermark: true };

  const posts = new Map();
  const mine = p => p.handle.toLowerCase() === '@' + clean.toLowerCase();
  let hitWatermark = false, lastHeight = -1, stalls = 0, sawPinned = false;

  for (let i = 0; i <= maxScrolls && !hitWatermark; i++) {
    let batch;
    try { batch = await page.evaluate(EXTRACT); }
    catch (e) { return { handle: '@' + clean, error: e.message, posts: [...posts.values()] }; }

    // A PINNED post sits above the timeline and is usually OLD — older than the
    // watermark. Treating it as "we've caught up" stops the scrape on the first
    // screen and silently loses everything below it, which then gets skipped
    // forever when the watermark advances. Exclude pinned from both the batch
    // and the stop decision. (Found 2026-07-26 on @TheTranscript_.)
    const own = (batch || []).filter(p => mine(p) && !p.pinned);
    if ((batch || []).some(p => p.pinned)) sawPinned = true;

    for (const p of own) {
      // Status ids are monotonic and the timeline below the pin is strictly
      // reverse-chronological, so the first non-pinned post at or below the
      // mark means we're caught up. Finish the window before stopping.
      if (since && BigInt(p.id) <= BigInt(since)) { hitWatermark = true; continue; }
      if (!posts.has(p.id)) posts.set(p.id, p);
    }
    if (hitWatermark) break;

    const h = await page.evaluate(
      `(() => { const y = document.documentElement.scrollHeight; window.scrollBy(0, window.innerHeight * 0.85); return y; })()`);
    await sleep(1200);
    if (h === lastHeight) { if (++stalls >= 3) break; } else { stalls = 0; }
    lastHeight = h;
  }

  const out = [...posts.values()].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? 1 : -1));
  return {
    handle: '@' + clean,
    posts: out,
    reachedWatermark: hitWatermark,
    // If we ran out of scrolls without reaching the watermark there may be more
    // above it than we captured — the caller should know before it commits.
    exhausted: !hitWatermark && !!since,
    sawPinned,
  };
}

/**
 * Scrape the whole roster. Returns the new posts plus the advanced watermarks —
 * the caller decides when to commit them, so a crash mid-run doesn't silently
 * skip posts.
 */
export async function scrapeRoster({
  roster = loadRoster(), watermarks = loadWatermarks(), maxScrolls = 30, useConfiguredRoster = false
} = {}) {
  const chrome = await ensureChrome();
  if (!chrome.ok) return { ok: false, error: chrome.error };

  const filteredRoster = useConfiguredRoster ? uniqueHandles(roster) : filterResearchRoster(roster);
  const accountTimeoutMs = Number(process.env.SABUBOT_X_ACCOUNT_TIMEOUT_MS || 60_000);
  let page;
  const openLoggedInPage = async () => {
    const nextPage = await Page.open();
    if (!(await isLoggedIn(nextPage))) {
      nextPage.close();
      throw new Error('The research Chrome profile is not logged into X. Log in there once — I can\'t do logins.');
    }
    return nextPage;
  };

  try { page = await openLoggedInPage(); }
  catch (e) { return { ok: false, error: e.message }; }

  try {
    const results = [], errors = [];
    const nextWatermarks = { ...watermarks };

    for (const [i, handle] of filteredRoster.entries()) {
      if (i) await sleep(2000);   // don't hammer X back to back
      const key = handle.replace(/^@/, '').toLowerCase();
      const scrapePromise = scrapeAccount(page, handle, watermarks[key], maxScrolls);
      let timeout;
      let timedOut = false;
      const r = await Promise.race([
        scrapePromise,
        new Promise(resolve => {
          timeout = setTimeout(() => {
            timedOut = true;
            resolve({ handle: '@' + handle.replace(/^@/, ''), error: `scrape timed out after ${accountTimeoutMs}ms` });
          }, accountTimeoutMs);
        })
      ]);
      clearTimeout(timeout);
      if (timedOut) {
        scrapePromise.catch(() => {});
        errors.push(`${r.handle}: ${r.error}`);
        page.close();
        try {
          page = await openLoggedInPage();
        } catch (error) {
          errors.push(`research Chrome could not be reopened after ${r.handle}: ${error.message}`);
          break;
        }
        continue;
      }
      if (r.error) { errors.push(`${r.handle}: ${r.error}`); continue; }
      // Ran out of scrolls before catching up — advancing the watermark here
      // would skip the gap permanently, so flag it and leave the mark alone.
      if (r.exhausted) errors.push(`${r.handle}: hit the scroll limit before reaching the watermark — there may be more; watermark left unchanged`);
      else if (r.posts.length) nextWatermarks[key] = r.posts[0].id;   // newest seen
      results.push(r);
    }

    const posts = results.flatMap(r => r.posts).sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? 1 : -1));
    return {
      ok: true,
      posts,
      errors,
      perAccount: results.map(r => ({ handle: r.handle, count: r.posts.length, reachedWatermark: !!r.reachedWatermark })),
      nextWatermarks,
      scrapedAt: new Date().toISOString(),
    };
  } finally {
    page.close();
  }
}
