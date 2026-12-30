#!/usr/bin/env node
import { join } from 'node:path';
import { readJson } from './storage/json-files.mjs';
import { dailyPath, readDailyResult, validateDailyResult, writeDailyResult } from './condor/daily-result.mjs';
import { decidePremarket, marketDay, premarketLines } from './condor/premarket.mjs';

const root = process.cwd();
const now = Date.now();

async function main() {
  const [command, ...extra] = process.argv.slice(2);
  if (extra.length) throw new Error(`${command} takes no other words`);
  const config = await readJson(join(root, 'config/premarket.json'));
  if (config?.schemaVersion !== 1) throw new Error('config/premarket.json is missing or has an unknown schemaVersion');
  const day = marketDay({ config, now });
  const findingsPath = `outputs/premarket/${day.date}/findings.json`;
  switch (command) {
    case 'day':
      return { ...day, findings: findingsPath, next: !day.marketDay ? 'Market closed. Stop and send nothing.'
        : day.skip.length ? 'The calendar already rules today out. Skip the research and run decide.'
          : `Research the news and mood, write ${findingsPath}, then run decide.` };
    case 'decide': {
      const findings = await readJson(join(root, findingsPath));
      const saved = await readJson(dailyPath(root, day.date, 'research'));
      const previous = saved && validateDailyResult(saved, { check: 'research', date: day.date });
      const result = decidePremarket({ config, findings, previous, now });
      const path = await writeDailyResult({ root, result });
      return { written: path.slice(root.length + 1), lines: premarketLines(result) };
    }
    case 'show':
      return readDailyResult({ root, check: 'research', now });
    default:
      throw new Error('Usage: npm run premarket -- <day|decide|show>');
  }
}

try {
  process.stdout.write(`${JSON.stringify(await main(), null, 2)}\n`);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
