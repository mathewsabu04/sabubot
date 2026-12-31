#!/usr/bin/env node
/** The Tracker's checks of every open paper trade. See grok-bot/tracker.md. No command sends an order. */
import { join } from 'node:path';
import { validateConfig } from './condor/action-rules.mjs';
import { makeReport, recordUsage, runCheck, scorecard, startRun, validateSettings } from './condor/tracker.mjs';
import { readJson } from './storage/json-files.mjs';

const root = process.cwd();
const now = Date.now();
const [command, value] = process.argv.slice(2);

async function main() {
  const settings = validateSettings(await readJson(join(root, 'config/condor-tracker.json')));
  if (command === 'start') return startRun({ root, settings, now });
  const config = async () => validateConfig(await readJson(join(root, 'config/condor.json')));
  if (command === 'check') return runCheck({ root, captureId: value, settings, now, config: await config() });
  if (command === 'usage') return recordUsage({ root, percent: value, now });
  if (command === 'report') return makeReport({ root, settings, now });
  if (command === 'scorecard') return scorecard({ root, config: await config() });
  throw new Error('Use start, check <capture-id>, report, scorecard, or usage <number>');
}

main().then(result => console.log(JSON.stringify(result, null, 2)), error => {
  console.error(error.message);
  process.exitCode = 1;
});
