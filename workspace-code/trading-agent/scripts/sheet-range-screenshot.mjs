import fs from "node:fs";

const CDP = "http://127.0.0.1:9333";
const SHEET_ID = "1jOW1btYVU5zSLTv8-1OnWbm4JH9jh7hyMBlzgys5KQ8";
const GID = "1605881251";
const RANGE = process.argv[2] || "A351";
const OUT = `outputs/current-run/sheet-${RANGE}.png`;

async function json(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${url}`);
  return await res.json();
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
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      }
    });
  }
  async open() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
  }
  send(method, params = {}) {
    const id = this.next++;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
}

const list = await json(`${CDP}/json/list`);
const page = list.find((t) => t.type === "page" && t.url.includes(SHEET_ID) && t.url.includes(`gid=${GID}`))
  || list.find((t) => t.type === "page" && t.url.includes(SHEET_ID));
if (!page) throw new Error("No Google Sheet page found");

const client = new Client(page.webSocketDebuggerUrl);
await client.open();
await client.send("Page.enable");
await client.send("Page.bringToFront");
const url = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit?gid=${GID}&range=${RANGE}#gid=${GID}&range=${RANGE}`;
await client.send("Page.navigate", { url });
await new Promise((resolve) => setTimeout(resolve, 8000));
const shot = await client.send("Page.captureScreenshot", { format: "png", fromSurface: true });
fs.writeFileSync(OUT, Buffer.from(shot.data, "base64"));
console.log(OUT);
