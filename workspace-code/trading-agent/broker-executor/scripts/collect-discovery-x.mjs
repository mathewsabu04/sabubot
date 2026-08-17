#!/usr/bin/env node

// Scrape the exact user-approved X roster. Original posts from these accounts
// are preverified source candidates; this collector still does not talk to
// Robinhood or decide whether a post is material or trade-eligible.
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scrapeRoster } from '../../../../hermes/bot/x-scrape.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(readFileSync(join(root, 'primary-sources.json'), 'utf8'));
const discovery = config.discovery_x;
const rebaselineAll = process.argv.includes('--rebaseline-all');
const stateDir = join(root, 'state');
const watermarkPath = join(stateDir, 'discovery-x-watermarks.json');
const metaPath = join(stateDir, 'discovery-x-meta.json');
const outputPath = join(stateDir, 'discovery-x-leads.json');
const watermarks = existsSync(watermarkPath) ? JSON.parse(readFileSync(watermarkPath, 'utf8')) : {};
const meta = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, 'utf8')) : {};
const now = Date.now();
const intervalMs = (discovery?.interval_minutes || 10) * 60_000;
const officialHandles = new Set(config.sources
  .map(source => String(source.official_x_handle || '').toLowerCase())
  .filter(Boolean));
const roster = rebaselineAll
  ? discovery.trusted_handles
  : discovery.trusted_handles
    .filter(handle => !officialHandles.has(handle.replace(/^@/, '').toLowerCase()));
const batchSize = Math.max(1, Math.min(discovery?.batch_size || 6, roster.length));
const start = Number.isInteger(meta.cursor) ? meta.cursor % roster.length : 0;
const selectedRoster = rebaselineAll
  ? roster
  : Array.from({ length: batchSize }, (_, index) => roster[(start + index) % roster.length]);
const activeWatermarks = rebaselineAll ? {} : watermarks;

function tickerMatches(post) {
  const text = `${post.text || ''} ${post.handle || ''}`.toLowerCase();
  return config.sources.filter(source => {
    const aliases = [source.ticker, source.ticker === 'SPCX' ? 'spacex' : null,
      source.ticker === 'NVDA' ? 'nvidia' : null,
      source.ticker === 'AMD' ? 'advanced micro devices' : null,
      source.ticker === 'ORCL' ? 'oracle' : null,
      source.ticker === 'MSFT' ? 'microsoft' : null,
      source.ticker === 'AMZN' ? 'amazon' : null,
      source.ticker === 'ADBE' ? 'adobe' : null].filter(Boolean);
    return aliases.some(alias => new RegExp(`\\b${alias.toLowerCase().replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}\\b`, 'i').test(text));
  }).map(source => source.ticker);
}

mkdirSync(stateDir, { recursive: true });
if (!discovery?.enabled) {
  writeFileSync(outputPath, JSON.stringify({ collected_at: new Date().toISOString(), disabled: true, leads: [] }, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify({ disabled: true }));
  process.exit(0);
}
if (!rebaselineAll && meta.last_success_at && now - Date.parse(meta.last_success_at) < intervalMs) {
  console.log(JSON.stringify({ skipped: true, reason: 'discovery interval not due' }));
  process.exit(0);
}

const result = await scrapeRoster({
  roster: selectedRoster,
  watermarks: activeWatermarks,
  maxScrolls: discovery.max_scrolls ?? 0
});
if (!result.ok || result.errors?.length) {
  writeFileSync(outputPath, JSON.stringify({
    collected_at: new Date().toISOString(), healthy: false,
    error: result.error || (result.errors || []).join('; '), leads: []
  }, null, 2) + '\n', { mode: 0o600 });
  // This source lane is supplementary. A degraded pass does not invalidate
  // an independently verified SEC or issuer event.
  console.log(JSON.stringify({ healthy: false, lead_count: 0 }));
  process.exit(0);
}

const previouslySeen = new Set(Object.keys(activeWatermarks));
const leads = result.posts
  .filter(post => !post.repost)
  // An account's first visit only establishes its personal watermark. This
  // prevents its historical timeline becoming a new discovery event.
  .filter(post => previouslySeen.has(post.handle.replace(/^@/, '').toLowerCase()))
  .map(post => ({
    tickers: tickerMatches(post),
    source_type: 'trusted_x',
    source_verification: 'preverified_account',
    confidence: 'Confirmed',
    confidence_basis: 'trusted_x_roster',
    claim_verification_required: false,
    execution_eligible: true,
    policy_evaluation_required: true,
    observed_at: result.scrapedAt,
    ...post
  }))
  .filter(lead => lead.tickers.length);

writeFileSync(watermarkPath, JSON.stringify(result.nextWatermarks, null, 2) + '\n', { mode: 0o600 });
writeFileSync(metaPath, JSON.stringify({
  last_success_at: result.scrapedAt,
  cursor: rebaselineAll ? 0 : (start + selectedRoster.length) % roster.length
}, null, 2) + '\n', { mode: 0o600 });
writeFileSync(outputPath, JSON.stringify({
  collected_at: result.scrapedAt, healthy: true, leads,
  rebaseline: rebaselineAll,
  baseline_accounts: selectedRoster.filter(handle => !previouslySeen.has(handle.replace(/^@/, '').toLowerCase())),
  accounts: result.perAccount
}, null, 2) + '\n', { mode: 0o600 });
console.log(JSON.stringify({
  healthy: true,
  rebaseline: rebaselineAll,
  lead_count: leads.length,
  accounts_checked: selectedRoster.length
}));
