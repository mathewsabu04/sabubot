#!/usr/bin/env node

// Pull only issuer X accounts declared in primary-sources.json. The broader
// Hermes discovery roster is intentionally not imported as a trigger source.
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scrapeRoster } from '../../../../hermes/bot/x-scrape.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const config = JSON.parse(readFileSync(join(root, 'primary-sources.json'), 'utf8'));
const stateDir = join(root, 'state');
const watermarkPath = join(stateDir, 'official-x-watermarks.json');
const outputPath = join(stateDir, 'official-x-candidates.json');
const watermarks = existsSync(watermarkPath) ? JSON.parse(readFileSync(watermarkPath, 'utf8')) : {};
const roster = config.sources
  .filter(s => s.automatic_event_intake && s.official_x_handle)
  .map(s => s.official_x_handle);

const result = await scrapeRoster({ roster, watermarks, maxScrolls: 2 });
if (!result.ok || result.errors?.length) {
  throw new Error(result.error || `official X collector incomplete: ${(result.errors || []).join('; ')}`);
}

const initialized = !existsSync(watermarkPath);
const tickerFor = new Map(config.sources.map(s => [String(s.official_x_handle || '').toLowerCase(), s.ticker]));
const candidates = initialized ? [] : result.posts
  .filter(post => !post.repost)
  .map(post => ({
    ticker: tickerFor.get(post.handle.replace(/^@/, '').toLowerCase()),
    source_type: 'official_x',
    observed_at: result.scrapedAt,
    ...post
  }));

mkdirSync(stateDir, { recursive: true });
writeFileSync(watermarkPath, JSON.stringify(result.nextWatermarks, null, 2) + '\n', { mode: 0o600 });
writeFileSync(outputPath, JSON.stringify({
  collected_at: result.scrapedAt,
  initialized,
  candidates,
  accounts: result.perAccount
}, null, 2) + '\n', { mode: 0o600 });
console.log(JSON.stringify({ initialized, candidate_count: candidates.length, output: outputPath }));
