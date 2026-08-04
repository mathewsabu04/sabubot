import fs from "node:fs";

const CDP = "http://127.0.0.1:9333";
const SHEET_ID = "1jOW1btYVU5zSLTv8-1OnWbm4JH9jh7hyMBlzgys5KQ8";
const GID = "1605881251";
const OUT_DIR = "outputs/current-run";

const handles = [
  "WallStEngine",
  "jukan05",
  "dnystedt",
  "TheTranscript_",
  "firstadopter",
  "dylan522p",
  "SKundojjala",
  "aleabitoreddit",
  "amitisinvesting",
];

const defaultWatermarks = {
  WallStEngine: "2082605204835639486",
  jukan05: "2082460039076622629",
  dnystedt: "2082356807205601693",
  TheTranscript_: "2082608262344589755",
  firstadopter: "2082608089384022078",
  dylan522p: "2082321388736581641",
  SKundojjala: "2082392420793119121",
  aleabitoreddit: "0",
  amitisinvesting: "0",
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function json(url, options) {
  const res = await fetch(url, options);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${url}`);
  return await res.json();
}

async function getOrCreateXTarget() {
  const list = await json(`${CDP}/json/list`);
  const page =
    list.find((t) => t.type === "page" && t.url.startsWith("https://x.com/")) ||
    list.find((t) => t.type === "page");
  if (!page) {
    const created = await json(`${CDP}/json/new?${encodeURIComponent("https://x.com/home")}`);
    return created.webSocketDebuggerUrl;
  }
  return page.webSocketDebuggerUrl;
}

class Client {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.next = 1;
    this.pending = new Map();
    this.ws.addEventListener("message", (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }
  async open() {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
  }
  send(method, params = {}) {
    const id = this.next++;
    const payload = JSON.stringify({ id, method, params });
    const p = new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
    this.ws.send(payload);
    return p;
  }
  close() {
    this.ws.close();
  }
}

async function evalValue(client, expression, timeoutMs = 30000) {
  const result = await client.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
    timeout: timeoutMs,
  });
  if (result.exceptionDetails) {
    throw new Error(JSON.stringify(result.exceptionDetails));
  }
  return result.result?.value;
}

function scraperExpression(handle) {
  return `(() => {
    const handle = ${JSON.stringify(handle)};
    const low = handle.toLowerCase();
    const rows = [];
    for (const article of document.querySelectorAll('article')) {
      const links = Array.from(article.querySelectorAll('a[href*="/status/"]'));
      let status = null;
      for (const a of links) {
        const href = a.getAttribute('href') || '';
        const prefix = '/' + low + '/status/';
        const hlow = href.toLowerCase();
        if (!hlow.startsWith(prefix)) continue;
        const id = href.slice(prefix.length).split(/[/?#]/)[0];
        if (/^[0-9]+$/.test(id)) { status = { id, href }; break; }
      }
      if (!status) continue;
      const time = article.querySelector('time')?.getAttribute('datetime') || '';
      const text = article.querySelector('[data-testid="tweetText"]')?.innerText || '';
      const viewsLink = Array.from(article.querySelectorAll('a[href$="/analytics"]')).find(a => {
        const h = a.getAttribute('href') || '';
        return h.toLowerCase().includes('/' + low + '/status/');
      });
      const views = viewsLink?.getAttribute('aria-label') || '';
      rows.push({
        handle,
        id: status.id,
        iso: time,
        text: text.replace(/\\s*\\n\\s*/g, ' ').trim(),
        views: views.replace(/ views?$/i, ''),
        link: 'https://x.com/' + handle + '/status/' + status.id
      });
    }
    const seen = new Map();
    for (const row of rows) if (!seen.has(row.id)) seen.set(row.id, row);
    return Array.from(seen.values());
  })()`;
}

async function scrapeHandle(client, handle, watermark) {
  await client.send("Page.bringToFront");
  await client.send("Page.navigate", { url: `https://x.com/${handle}` });
  await sleep(5000);

  const collected = new Map();
  let crossed = false;
  let stablePasses = 0;
  for (let pass = 0; pass < 18; pass++) {
    const rows = await evalValue(client, scraperExpression(handle));
    const before = collected.size;
    for (const row of rows || []) {
      if (!row.id || !row.iso || !row.text) continue;
      collected.set(row.id, row);
      if (watermark !== "0" && BigInt(row.id) <= BigInt(watermark) && BigInt(row.id) > 2050000000000000000n) {
        crossed = true;
      }
    }
    if (collected.size === before) stablePasses += 1;
    else stablePasses = 0;
    if (crossed && pass >= 2) break;
    if (stablePasses >= 4 && pass >= 6) break;
    await client.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: 800,
      y: 700,
      deltaY: 1700,
      deltaX: 0,
    });
    await sleep(1400);
  }

  const all = Array.from(collected.values()).sort((a, b) => (BigInt(a.id) > BigInt(b.id) ? -1 : 1));
  const fresh = all.filter((row) => watermark === "0" || BigInt(row.id) > BigInt(watermark));
  return { handle, watermark, totalSeen: all.length, fresh, newest: all[0]?.id || watermark };
}

async function readSheetRows() {
  const url = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&gid=${GID}&tq=${encodeURIComponent("select C,H,J,K,L")}`;
  const res = await fetch(url);
  if (!res.ok) return { ok: false, status: res.status, text: await res.text() };
  return { ok: true, csv: await res.text() };
}

function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (ch !== "\r") cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

function watermarksFromSheet(csv) {
  const rows = parseCsv(csv).slice(1);
  const marks = { ...defaultWatermarks };
  for (const r of rows) {
    const id = (r[0] || "").replace(/^'/, "").trim();
    const link = r[1] || "";
    const src = (r[2] || "").trim();
    const m = link.match(/x\.com\/([^/]+)\/status\/([0-9]+)/i);
    const handle = (m?.[1] || src.replace(/^@/, "")).trim();
    if (!id || !handle || !/^[0-9]+$/.test(id)) continue;
    const rosterHandle = handles.find((h) => h.toLowerCase() === handle.toLowerCase());
    if (!rosterHandle) continue;
    if (!marks[rosterHandle] || BigInt(id) > BigInt(marks[rosterHandle])) marks[rosterHandle] = id;
  }
  return marks;
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const sheet = await readSheetRows();
let watermarks = { ...defaultWatermarks };
if (sheet.ok) {
  fs.writeFileSync(`${OUT_DIR}/dossier-feed-latest.csv`, sheet.csv);
  watermarks = watermarksFromSheet(sheet.csv);
} else {
  fs.writeFileSync(`${OUT_DIR}/dossier-feed-error.txt`, sheet.text || String(sheet.status));
}

const wsUrl = await getOrCreateXTarget();
const client = new Client(wsUrl);
await client.open();
await client.send("Page.enable");
await client.send("Runtime.enable");

const results = [];
for (const handle of handles) {
  const result = await scrapeHandle(client, handle, watermarks[handle] || "0");
  results.push(result);
  console.log(`${handle}: seen ${result.totalSeen}, fresh ${result.fresh.length}, newest ${result.newest}`);
}
client.close();

const fresh = results.flatMap((r) => r.fresh);
fs.writeFileSync(`${OUT_DIR}/raw-scrape.json`, JSON.stringify({ at: new Date().toISOString(), watermarks, results, fresh }, null, 2));
console.log(`fresh total: ${fresh.length}`);
