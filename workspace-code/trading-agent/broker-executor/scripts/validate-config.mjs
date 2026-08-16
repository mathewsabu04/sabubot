#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(readFileSync(join(root, 'primary-sources.json'), 'utf8'));
const tickers = new Set();
for (const source of cfg.sources) {
  if (tickers.has(source.ticker)) throw new Error(`duplicate ticker: ${source.ticker}`);
  tickers.add(source.ticker);
  if (!source.automatic_event_intake) continue;
  for (const field of ['ticker', 'cik', 'sec_submissions_url', 'press_release_url', 'official_x_handle']) {
    if (!source[field]) throw new Error(`${source.ticker}: missing ${field}`);
  }
  if (!/^https:\/\//.test(source.sec_submissions_url) || !/^https:\/\//.test(source.press_release_url)) {
    throw new Error(`${source.ticker}: source URLs must be HTTPS`);
  }
}
if (cfg.automatic_trading_enabled !== false && cfg.automatic_trading_enabled !== true) throw new Error('automatic_trading_enabled must be boolean');
console.log(JSON.stringify({ ok: true, automatic_trading_enabled: cfg.automatic_trading_enabled, tickers: [...tickers] }));
