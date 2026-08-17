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
const accumulated = cfg.accumulated_evidence;
if (!accumulated || typeof accumulated !== 'object') throw new Error('missing accumulated_evidence configuration');
if (accumulated.enabled !== false && accumulated.enabled !== true) throw new Error('accumulated_evidence.enabled must be boolean');
if (!Number.isInteger(accumulated.minimum_distinct_facts) || accumulated.minimum_distinct_facts < 2) throw new Error('accumulated_evidence.minimum_distinct_facts must be an integer >= 2');
if (!Number.isInteger(accumulated.lookback_calendar_days) || accumulated.lookback_calendar_days < 1) throw new Error('accumulated_evidence.lookback_calendar_days must be a positive integer');
if (accumulated.required_confidence !== 'Confirmed') throw new Error('accumulated_evidence.required_confidence must be Confirmed');
if (accumulated.require_same_driver !== true) throw new Error('accumulated_evidence.require_same_driver must be true');
if (accumulated.reuse_consumed_evidence !== false) throw new Error('accumulated_evidence.reuse_consumed_evidence must be false');
const trustedX = cfg.discovery_x;
if (!trustedX || typeof trustedX !== 'object') throw new Error('missing discovery_x configuration');
if (trustedX.execution_role !== 'trusted_candidate') throw new Error('discovery_x.execution_role must be trusted_candidate');
if (trustedX.assume_verified !== true) throw new Error('discovery_x.assume_verified must be true');
if (!Array.isArray(trustedX.trusted_handles) || trustedX.trusted_handles.length !== 37) throw new Error('discovery_x.trusted_handles must contain exactly 37 handles');
if (!Array.isArray(trustedX.excluded_handles) || trustedX.excluded_handles.length !== 14) throw new Error('discovery_x.excluded_handles must contain exactly 14 handles');
const normalizeHandle = value => String(value).replace(/^@/, '').toLowerCase();
const trustedHandles = new Set(trustedX.trusted_handles.map(normalizeHandle));
const excludedHandles = new Set(trustedX.excluded_handles.map(normalizeHandle));
if (trustedHandles.size !== trustedX.trusted_handles.length) throw new Error('discovery_x.trusted_handles contains duplicates');
if (excludedHandles.size !== trustedX.excluded_handles.length) throw new Error('discovery_x.excluded_handles contains duplicates');
for (const handle of trustedHandles) if (excludedHandles.has(handle)) throw new Error(`X handle is both trusted and excluded: ${handle}`);
console.log(JSON.stringify({
  ok: true,
  automatic_trading_enabled: cfg.automatic_trading_enabled,
  accumulated_evidence: accumulated,
  trusted_x_accounts: trustedHandles.size,
  excluded_x_accounts: excludedHandles.size,
  tickers: [...tickers],
}));
