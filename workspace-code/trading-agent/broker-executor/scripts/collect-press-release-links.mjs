#!/usr/bin/env node

// Detect new links exposed by the issuer's own press-release page. The source
// page is only a discovery index: the executor must open each link, prove it is
// an issuer release, and obtain a precise publication time before it can pass
// the fast-event gate.
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(readFileSync(join(root, 'primary-sources.json'), 'utf8'));
const stateDir = join(root, 'state');
const statePath = join(stateDir, 'press-release-links.json');
const outputPath = join(stateDir, 'press-release-candidates.json');
const prior = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {};
const initialized = !existsSync(statePath);
const next = { ...prior };
const candidates = [];

function linksFrom(html, baseUrl) {
  const out = new Map();
  for (const item of html.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const body = item[1];
    const link = body.match(/<link>([^<]+)<\/link>/i)?.[1]?.trim();
    const title = body.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i)?.[1]
      ?.replace(/^<!\[CDATA\[/, '').replace(/\]\]>$/, '').replace(/\s+/g, ' ').trim();
    if (link?.startsWith('https://')) out.set(link, title || 'Untitled issuer release');
  }
  for (const match of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    try {
      const url = new URL(match[1], baseUrl).href;
      const title = match[2].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
      if (url.startsWith('https://')) out.set(url, title);
    } catch {}
  }
  return [...out].map(([url, title]) => ({ url, title }));
}

for (const source of config.sources.filter(s => s.automatic_event_intake && s.press_release_url && s.press_release_collection !== 'browser_only')) {
  const response = await fetch(source.press_release_url, {
    headers: { 'User-Agent': 'sabubot-primary-source-monitor/1.0 contact=local' },
    signal: AbortSignal.timeout(20_000)
  });
  if (!response.ok) throw new Error(`${source.ticker}: issuer page returned ${response.status}`);
  const current = linksFrom(await response.text(), source.press_release_url);
  if (!current.length) throw new Error(`${source.ticker}: no links found on issuer page`);
  const known = new Set(prior[source.ticker] || []);
  if (!initialized) {
    for (const link of current) if (!known.has(link.url)) candidates.push({ ticker: source.ticker, source_type: 'issuer_press_release', ...link });
  }
  next[source.ticker] = current.map(link => link.url);
}

mkdirSync(stateDir, { recursive: true });
writeFileSync(statePath, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
writeFileSync(outputPath, JSON.stringify({
  collected_at: new Date().toISOString(),
  initialized,
  candidates: initialized ? [] : candidates
}, null, 2) + '\n', { mode: 0o600 });
console.log(JSON.stringify({ initialized, candidate_count: initialized ? 0 : candidates.length, output: outputPath }));
