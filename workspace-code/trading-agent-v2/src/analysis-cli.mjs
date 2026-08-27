#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createConvictionSubagent } from './analysis/conviction.mjs';
import {
  createGoogleSheetsAnalysisReader,
  normalizeAnalysisItems,
  researchResultToAnalysisItems,
  sheetValuesToAnalysisItems
} from './analysis/input.mjs';
import { createImpactDecisionLookup } from './analysis/lookups.mjs';
import { createSignalSubagent } from './analysis/signal.mjs';
import { createSummarySubagent } from './analysis/summary.mjs';
import { loadConfig } from './core/config.mjs';
import { createServiceAccountTokenProvider, loadServiceAccount } from './export/google-auth.mjs';
import { createDecisionLookup } from './judgment/file-provider.mjs';
import { createTickerDecisionLookup } from './analysis/lookups.mjs';
import { readJson, writeJsonAtomic, writeTextAtomic } from './storage/json-files.mjs';

const parsed = parseArgs({
  allowPositionals: true,
  options: {
    input: { type: 'string' },
    'research-run': { type: 'string' },
    run: { type: 'string' },
    'signal-judgments': { type: 'string' },
    'conviction-judgments': { type: 'string' },
    'summary-judgments': { type: 'string' },
    'spreadsheet-id': { type: 'string' },
    'service-account': { type: 'string' }
  }
});

const command = parsed.positionals[0];
const root = process.cwd();
const researchOutputRoot = resolve(root, 'outputs/runs');
const analysisOutputRoot = resolve(root, 'outputs/analysis-runs');

function newRunId() {
  return `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
}

function validRunId(value, flag) {
  if (!value || !/^[A-Za-z0-9._:-]+$/.test(value)) throw new Error(`${flag} must be a valid run ID`);
  return value;
}

function parseTsv(text) {
  return String(text).trimEnd().split(/\r?\n/).map(line => line.split('\t'));
}

async function readFixture(path) {
  const absolute = resolve(path);
  if (extname(absolute).toLowerCase() === '.tsv') {
    return sheetValuesToAnalysisItems(parseTsv(await readFile(absolute, 'utf8')));
  }
  const payload = JSON.parse(await readFile(absolute, 'utf8'));
  if (Array.isArray(payload)) return normalizeAnalysisItems(payload);
  if (Array.isArray(payload?.items)) return normalizeAnalysisItems(payload.items);
  if (Array.isArray(payload?.approved_for_export)) return researchResultToAnalysisItems(payload);
  throw new Error('Analysis input JSON must be an array, { items }, or a Research Agent final result');
}

async function createSheetReader() {
  const config = await loadConfig({ root });
  const spreadsheetId = parsed.values['spreadsheet-id'] || process.env.GOOGLE_SHEETS_ID;
  if (!spreadsheetId) throw new Error('Set GOOGLE_SHEETS_ID or pass --spreadsheet-id');
  let getAccessToken;
  if (process.env.GOOGLE_ACCESS_TOKEN) {
    getAccessToken = async () => process.env.GOOGLE_ACCESS_TOKEN;
  } else {
    const serviceAccountPath = parsed.values['service-account'] || process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    if (!serviceAccountPath) throw new Error('Set GOOGLE_SERVICE_ACCOUNT_JSON, GOOGLE_ACCESS_TOKEN, or pass --service-account');
    const serviceAccount = await loadServiceAccount(resolve(serviceAccountPath));
    getAccessToken = createServiceAccountTokenProvider({ serviceAccount });
  }
  return createGoogleSheetsAnalysisReader({ spreadsheetId, tab: config.google_sheets.tab, getAccessToken });
}

async function collect() {
  const runId = newRunId();
  const directory = join(analysisOutputRoot, runId);
  let items;
  let source;
  if (parsed.values.input) {
    items = await readFixture(parsed.values.input);
    source = { type: 'fixture', path: resolve(parsed.values.input) };
  } else if (parsed.values['research-run']) {
    const researchRunId = validRunId(parsed.values['research-run'], '--research-run');
    const result = await readJson(join(researchOutputRoot, researchRunId, 'final-result.json'));
    items = researchResultToAnalysisItems(result);
    source = { type: 'research-run', run_id: researchRunId };
  } else {
    const reader = await createSheetReader();
    items = await reader.readApproved();
    source = { type: 'google-sheet', tab: 'Approved Posts' };
  }
  const artifact = {
    schema_version: 1,
    run_id: runId,
    collected_at: new Date().toISOString(),
    source,
    items
  };
  await writeJsonAtomic(join(directory, 'input.json'), artifact);
  process.stdout.write(`${JSON.stringify({ run_id: runId, items: items.length, source, next: `Create ${join(directory, 'signal-judgments.json')}` }, null, 2)}\n`);
}

async function loadRun(runId) {
  const id = validRunId(runId, '--run');
  const directory = join(analysisOutputRoot, id);
  return { directory, input: await readJson(join(directory, 'input.json')) };
}

async function signals() {
  const { directory, input } = await loadRun(parsed.values.run);
  const judgmentPath = resolve(
    parsed.values['signal-judgments'] || join(directory, 'signal-judgments.json')
  );
  const judgments = await readJson(judgmentPath, input.items.length === 0 ? [] : undefined);
  const subagent = createSignalSubagent({
    judgmentProvider: createDecisionLookup(judgments, { kind: 'signal' })
  });
  const result = await subagent.analyze(input.items);
  await writeJsonAtomic(join(directory, 'signal-results.json'), result);
  process.stdout.write(`${JSON.stringify({ run_id: input.run_id, ...result.stats, next: `Create ${join(directory, 'conviction-judgments.json')}` }, null, 2)}\n`);
}

async function conviction() {
  const { directory, input } = await loadRun(parsed.values.run);
  const signalResult = await readJson(join(directory, 'signal-results.json'));
  const judgmentPath = resolve(
    parsed.values['conviction-judgments'] || join(directory, 'conviction-judgments.json')
  );
  const judgments = await readJson(
    judgmentPath,
    signalResult.stats.stockImpacts === 0 ? [] : undefined
  );
  const subagent = createConvictionSubagent({
    judgmentProvider: createImpactDecisionLookup(judgments)
  });
  const result = await subagent.assess(signalResult);
  await writeJsonAtomic(join(directory, 'conviction-results.json'), result);
  process.stdout.write(`${JSON.stringify({ run_id: input.run_id, ...result.stats, next: `Create ${join(directory, 'summary-judgments.json')}` }, null, 2)}\n`);
}

async function finalize() {
  const { directory, input } = await loadRun(parsed.values.run);
  const signalResult = await readJson(join(directory, 'signal-results.json'));
  const convictionResult = await readJson(join(directory, 'conviction-results.json'));
  const judgmentPath = resolve(
    parsed.values['summary-judgments'] || join(directory, 'summary-judgments.json')
  );
  const judgments = await readJson(
    judgmentPath,
    convictionResult.stats.impactsAssessed === 0 ? [] : undefined
  );
  const subagent = createSummarySubagent({
    judgmentProvider: createTickerDecisionLookup(judgments)
  });
  const result = await subagent.summarize(signalResult, convictionResult);
  const report = {
    schema_version: 1,
    run_id: input.run_id,
    created_at: new Date().toISOString(),
    source: input.source,
    input_items: input.items.length,
    signal_stats: signalResult.stats,
    conviction_stats: convictionResult.stats,
    summary_stats: result.stats,
    summaries: result.summaries
  };
  await writeJsonAtomic(join(directory, 'analysis-report.json'), report);
  await writeTextAtomic(join(directory, 'analysis-report.md'), result.markdown);
  process.stdout.write(`${JSON.stringify({
    run_id: input.run_id,
    items: input.items.length,
    ...result.stats,
    report_json: join(directory, 'analysis-report.json'),
    report_markdown: join(directory, 'analysis-report.md')
  }, null, 2)}\n`);
}

try {
  if (command === 'collect') await collect();
  else if (command === 'signals') await signals();
  else if (command === 'conviction') await conviction();
  else if (command === 'finalize') await finalize();
  else throw new Error('Usage: node src/analysis-cli.mjs <collect|signals|conviction|finalize> [options]');
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
