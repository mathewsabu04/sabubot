// Google Sheets writing for the Hermes bot, through the research Chrome profile.
//
// That profile is signed into Mathew's Google account (his choice, 2026-07-26),
// so the sheet is reachable from the same CDP session that scrapes X. No API
// key, no service account — the browser carries the session.
//
// Position is read from the Name Box (`#t-name-box`) after keyboard navigation.
// gviz and the CSV export endpoint both refuse this sheet even from a
// signed-in tab — gviz answers ACCESS_DENIED ("requires an OAuth credential")
// and the export fetch is CORS-blocked (both verified 2026-07-26). The Name Box
// is a plain DOM read and needs no extra grant.
//
// Writes go through the real clipboard: the TSV goes on the OS clipboard via
// pbcopy, then a paste command is dispatched to a focused grid. Sheets only
// splits a TSV into columns on a genuine paste — typing tabs does not work,
// and neither does setting cell values one at a time.

import { execFile } from 'node:child_process';
import { CDP_PORT, ensureChrome } from './x-scrape.mjs';

const SHEET_ID = '1jOW1btYVU5zSLTv8-1OnWbm4JH9jh7hyMBlzgys5KQ8';
const DOSSIER_FEED_GID = '1605881251';
const SHEET_URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit?gid=${DOSSIER_FEED_GID}`;

const sleep = ms => new Promise(r => setTimeout(r, ms));

// pbcopy/pbpaste convert using LC_CTYPE. With it unset — which is exactly the
// case for a launchd-spawned Node process — they assume MacRoman, so UTF-8
// input like `·` (c2 b7) lands on the pasteboard as `¬∑`. pbpaste makes the
// same wrong assumption in reverse, so a naive round-trip test looks clean
// while the actual clipboard is corrupt. Verified against the real pasteboard
// 2026-07-26; forcing UTF-8 fixes both directions.
const CLIPBOARD_ENV = { ...process.env, LC_CTYPE: 'UTF-8', LANG: process.env.LANG || 'en_US.UTF-8' };

function pbcopy(text) {
  return new Promise((resolve, reject) => {
    const p = execFile('pbcopy', { env: CLIPBOARD_ENV }, err => (err ? reject(err) : resolve()));
    p.stdin.end(text, 'utf8');
  });
}
function pbpaste() {
  return new Promise((resolve, reject) =>
    execFile('pbpaste', { env: CLIPBOARD_ENV, encoding: 'utf8' },
      (err, out) => (err ? reject(err) : resolve(out))));
}

// ---- CDP attach to the sheet tab -------------------------------------------
class SheetTab {
  constructor(ws, id) { this.ws = ws; this.targetId = id; this.n = 0; }

  static async open() {
    const chrome = await ensureChrome();
    if (!chrome.ok) throw new Error(chrome.error);

    let list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    let target = list.find(t => t.type === 'page' && t.url.includes(`/spreadsheets/d/${SHEET_ID}`));
    if (!target) {
      await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?${encodeURIComponent(SHEET_URL)}`, { method: 'PUT' });
      for (let i = 0; i < 40 && !target; i++) {
        await sleep(500);
        list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
        target = list.find(t => t.type === 'page' && t.url.includes(`/spreadsheets/d/${SHEET_ID}`));
      }
    }
    if (!target) throw new Error('could not open the spreadsheet tab');

    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', () => rej(new Error('could not attach to the sheet tab')), { once: true });
    });
    const tab = new SheetTab(ws, target.id);
    await tab.send('Page.enable');
    await tab.send('Runtime.enable');
    return tab;
  }

  send(method, params) {
    const id = ++this.n;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { cleanup(); reject(new Error(`${method} timed out`)); }, 45_000);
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
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'evaluate threw');
    return r.result?.value;
  }

  // Only ever READ the Sheets DOM. Running heavy JS in this app has wedged the
  // tab before; a single querySelector is safe, DOM surgery is not.
  nameBox() { return this.evaluate(`document.querySelector("#t-name-box")?.value`); }

  async key(text, { modifiers = 0, code, keyCode, commands } = {}) {
    const base = { modifiers, key: text, code: code || text, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode };
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, ...(commands ? { commands } : {}) });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }

  /** Click the middle of the grid so keystrokes actually reach it. */
  async focusGrid() {
    await this.send('Page.bringToFront');
    await sleep(700);
    const box = await this.evaluate(`(() => {
      const c = document.querySelector('.grid-container') || document.querySelector('canvas');
      if (!c) return null;
      const r = c.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    })()`);
    if (!box) throw new Error('could not find the grid to click');
    for (const type of ['mousePressed', 'mouseReleased']) {
      await this.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
    }
    await sleep(500);
  }

  /** Contents of the active cell — '' means empty. */
  async activeCellText() {
    const t = await this.evaluate(`document.querySelector("#t-formula-bar-input")?.innerText`);
    return String(t ?? '').trim();
  }

  /**
   * Land on the first empty cell of column A, coordinate-free.
   *
   * Cmd+Down from a filled cell skips over gaps to the next filled cell, and
   * only lands on an EMPTY cell when it has run off the end of the data. So:
   * fall to the bottom, then Cmd+Up once (which from an empty cell snaps back
   * to the last filled one), then a single Down. Self-correcting, and it does
   * not assume the data is contiguous.
   *
   * Clicking a computed pixel and typing into the Name Box have both
   * mis-targeted this sheet before; walking with Cmd+arrows has not.
   */
  async gotoAppendRow() {
    const META = 4;
    const rowOf = s => Number(String(s || '').replace(/[^0-9]/g, ''));

    await this.key('ArrowLeft', { modifiers: META, code: 'ArrowLeft', keyCode: 37 });
    await sleep(350);

    let pos = await this.nameBox();
    for (let i = 0; i < 25; i++) {
      await this.key('ArrowDown', { modifiers: META, code: 'ArrowDown', keyCode: 40 });
      await sleep(500);
      const next = await this.nameBox();
      const empty = (await this.activeCellText()) === '';
      if (empty || next === pos) { pos = next; break; }   // ran off the end of the data
      pos = next;
    }

    await this.key('ArrowUp', { modifiers: META, code: 'ArrowUp', keyCode: 38 });
    await sleep(500);
    const lastFilled = await this.nameBox();
    if ((await this.activeCellText()) === '') {
      throw new Error(`expected the last filled cell but ${lastFilled} is empty — refusing to paste`);
    }

    await this.key('ArrowDown', { code: 'ArrowDown', keyCode: 40 });
    await sleep(400);
    const target = await this.nameBox();

    if (!/^A\d+$/.test(String(target)) || rowOf(target) !== rowOf(lastFilled) + 1) {
      throw new Error(`landed on ${target} after ${lastFilled} — refusing to paste somewhere unexpected`);
    }
    if ((await this.activeCellText()) !== '') {
      throw new Error(`${target} is not empty — refusing to overwrite it`);
    }
    return { lastFilled, target };
  }

  close() { try { this.ws.close(); } catch {} }
}

/**
 * Append TSV rows to the bottom of the Dossier Feed.
 *
 * Returns { ok, before, after, appended } — `after` is re-read from the sheet,
 * so a silent no-op paste is caught rather than reported as success.
 */
export async function appendToDossierFeed(tsv) {
  const rows = tsv.split('\n').filter(l => l.trim().length);
  if (!rows.length) return { ok: true, appended: 0, note: 'nothing to paste' };

  const tab = await SheetTab.open();
  try {
    // Put the block on the OS clipboard and verify it actually took — a stale
    // clipboard has silently pasted the wrong thing into this sheet before.
    await pbcopy(rows.join('\n'));
    const check = await pbpaste();
    if (check.slice(0, 40) !== rows[0].slice(0, 40)) {
      return { ok: false, error: 'the clipboard did not take the TSV — something else overwrote it' };
    }

    await tab.focusGrid();
    const { lastFilled, target } = await tab.gotoAppendRow();

    // A synthesized Cmd+V does not paste on its own; the `commands` array is
    // what tells the renderer to run the real paste command.
    await tab.key('v', { modifiers: 4, code: 'KeyV', keyCode: 86, commands: ['paste'] });

    // Sheets applies a paste asynchronously and leaves the pasted block
    // selected, so the Name Box becomes the receipt: A174 -> A174:M188.
    let selection = target;
    for (let i = 0; i < 20; i++) {
      await sleep(1200);
      selection = await tab.nameBox();
      if (String(selection).includes(':')) break;
    }

    const m = String(selection).match(/^A(\d+):([A-Z]+)(\d+)$/);
    if (!m) {
      return { ok: false, target, selection,
               error: `the paste did not land — the sheet still shows ${selection}. Nothing was written.` };
    }
    const appended = Number(m[3]) - Number(m[1]) + 1;
    const lastCol = m[2];
    const result = { ok: true, lastFilled, target, selection, appended, lastCol };

    if (appended !== rows.length) {
      return { ...result, ok: false,
               error: `expected ${rows.length} rows but the sheet selected ${appended} (${selection}) — check it before pasting again` };
    }
    if (lastCol !== 'M') {
      return { ...result, ok: false,
               error: `pasted block ends at column ${lastCol}, not M (${selection}) — the columns are misaligned` };
    }
    return result;
  } finally {
    tab.close();
  }
}

/** Where the next paste would land, without writing anything. */
export async function dossierFeedAppendTarget() {
  const tab = await SheetTab.open();
  try {
    await tab.focusGrid();
    return await tab.gotoAppendRow();
  } finally { tab.close(); }
}
