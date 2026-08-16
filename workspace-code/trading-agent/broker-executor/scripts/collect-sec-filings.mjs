#!/usr/bin/env node

// Detect *new* SEC filings only. This collector never evaluates a filing and
// never talks to Robinhood; the executor must apply the full policy afterwards.
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const configPath = join(root, 'primary-sources.json');
const stateDir = join(root, 'state');
const statePath = join(stateDir, 'sec-watermarks.json');
const outputPath = join(stateDir, 'sec-candidates.json');

const config = JSON.parse(readFileSync(configPath, 'utf8'));
const prior = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {};
const next = { ...prior };
const candidates = [];
let initialized = !existsSync(statePath);

for (const source of config.sources.filter(s => s.automatic_event_intake && s.sec_submissions_url)) {
  const response = await fetch(source.sec_submissions_url, {
    headers: { 'User-Agent': 'sabubot-primary-source-monitor/1.0 contact=local' },
    signal: AbortSignal.timeout(20_000)
  });
  if (!response.ok) throw new Error(`${source.ticker}: SEC returned ${response.status}`);
  const data = await response.json();
  const recent = data.filings?.recent;
  if (!recent?.accessionNumber?.length) throw new Error(`${source.ticker}: SEC response has no recent filings`);

  const watermark = prior[source.ticker];
  const rows = recent.accessionNumber.map((accession, i) => ({
    accession,
    form: recent.form?.[i],
    filing_date: recent.filingDate?.[i],
    acceptance_datetime: recent.acceptanceDateTime?.[i] || null,
    primary_document: recent.primaryDocument?.[i] || null,
    url: `https://www.sec.gov/Archives/edgar/data/${Number(source.cik)}/${accession.replaceAll('-', '')}/`
  }));
  const fresh = watermark ? rows.slice(0, rows.findIndex(r => r.accession === watermark) < 0 ? rows.length : rows.findIndex(r => r.accession === watermark)) : [];

  // First run seeds state only so a historical SEC filing can never become an order.
  if (!initialized) candidates.push(...fresh.map(filing => ({ ...filing, ticker: source.ticker, source_type: 'sec' })));
  next[source.ticker] = rows[0].accession;
}

mkdirSync(stateDir, { recursive: true });
writeFileSync(statePath, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
writeFileSync(outputPath, JSON.stringify({
  collected_at: new Date().toISOString(),
  initialized,
  candidates: initialized ? [] : candidates
}, null, 2) + '\n', { mode: 0o600 });

console.log(JSON.stringify({ initialized, candidate_count: initialized ? 0 : candidates.length, output: outputPath }));
