import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(projectRoot, 'src/analysis-cli.mjs');

test('Analysis CLI validates both sub-agent handoffs and renders reports', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'analysis-agent-e2e-'));
  const inputPath = join(workspace, 'approved.json');
  await writeFile(inputPath, JSON.stringify([{
    schema_version: 1,
    post_id: 'approved-1',
    research_run_id: 'research-1',
    source_type: 'website',
    source_name: 'Supplier',
    author_handle: null,
    published_at: '2026-08-24T12:00:00Z',
    collected_at: '2026-08-24T12:05:00Z',
    url: 'https://example.com/order',
    text: 'Supplier disclosed a signed AI accelerator order worth $2 billion.',
    supporting_sources: [],
    ai_infrastructure_category: 'accelerators-and-compute-silicon',
    companies: [{ name: 'NVIDIA', ticker: 'NVDA' }],
    filter_rationale: 'Direct infrastructure demand.',
    relevance_score: 5,
    novelty_score: 5,
    credibility_score: 5,
    materiality_score: 5,
    rank_score: 92,
    rank_verdict: 'extremely important'
  }]));

  const collected = await execFileAsync(process.execPath, [cli, 'collect', '--input', inputPath], { cwd: workspace });
  const runId = JSON.parse(collected.stdout).run_id;
  const directory = join(workspace, 'outputs/analysis-runs', runId);

  await writeFile(join(directory, 'signal-judgments.json'), JSON.stringify([{
    post_id: 'approved-1',
    stockRelevant: true,
    whatHappened: 'A signed $2 billion AI accelerator order was disclosed.',
    stockImpacts: [{
      company: 'NVIDIA', ticker: 'NVDA', direction: 'bullish', strength: 5, confirmed: true,
      why: 'The contract creates direct accelerator revenue demand.'
    }],
    rationale: 'The evidence names a public supplier and a concrete order.'
  }]));
  const signals = await execFileAsync(process.execPath, [cli, 'signals', '--run', runId], { cwd: workspace });
  assert.equal(JSON.parse(signals.stdout).stockImpacts, 1);

  await writeFile(join(directory, 'summary-judgments.json'), JSON.stringify([{
    ticker: 'NVDA', company: 'NVIDIA',
    exactNews: [{ postId: 'approved-1', sourceUrl: 'https://example.com/order', detail: 'A signed $2 billion AI accelerator order was disclosed.' }],
    disclosedInvestments: [{ postId: 'approved-1', sourceUrl: 'https://example.com/order', commitment: 'The customer committed $2 billion to the signed accelerator order.' }],
    keyEvidence: [{ postId: 'approved-1', sourceUrl: 'https://example.com/order', detail: 'The signed order creates direct, quantified supplier revenue demand.' }],
    contradictionsRisksMissingInformation: [{ kind: 'missing-information', detail: 'Delivery timing and revenue recognition were not supplied.', postIds: ['approved-1'] }],
    evidenceAssessment: 'A signed, quantified order points to more supplier revenue; delivery timing is unknown.'
  }]));
  const binDirectory = join(workspace, 'bin');
  const fakeHermesInstall = join(workspace, 'fake-hermes-agent');
  const fakeHermesPython = join(fakeHermesInstall, 'venv/bin/python');
  const deliveryLog = join(workspace, 'hermes-delivery.json');
  const threadLog = join(workspace, 'hermes-thread.json');
  const fakeHermes = join(binDirectory, 'hermes');
  await mkdir(binDirectory);
  await mkdir(dirname(fakeHermesPython), { recursive: true });
  await writeFile(fakeHermes, [
    '#!/usr/bin/env node',
    "const { readFileSync, writeFileSync } = require('node:fs');",
    'const args = process.argv.slice(2);',
    "if (args[0] === '--version') {",
    "  process.stdout.write(`Hermes v0.20.5\\nInstall directory: ${process.env.FAKE_HERMES_INSTALL}\\n`);",
    '  process.exit(0);',
    '}',
    "const fileIndex = args.indexOf('--file');",
    'writeFileSync(process.env.HERMES_DELIVERY_LOG, JSON.stringify({',
    '  args,',
    "  report: readFileSync(args[fileIndex + 1], 'utf8')",
    '}));'
  ].join('\n'));
  await writeFile(fakeHermesPython, [
    '#!/usr/bin/env node',
    "const { writeFileSync } = require('node:fs');",
    'const threadName = process.argv.at(-1);',
    "writeFileSync(process.env.HERMES_THREAD_LOG, JSON.stringify({ threadName }));",
    "process.stdout.write(JSON.stringify({ success: true, parent_channel_id: '999', thread_id: '111' }));"
  ].join('\n'));
  await chmod(fakeHermes, 0o700);
  await chmod(fakeHermesPython, 0o700);

  const finalized = await execFileAsync(
    process.execPath,
    [cli, 'finalize', '--run', runId, '--discord'],
    {
      cwd: workspace,
      env: {
        ...process.env,
        PATH: `${binDirectory}${delimiter}${process.env.PATH}`,
        FAKE_HERMES_INSTALL: fakeHermesInstall,
        HERMES_DELIVERY_LOG: deliveryLog,
        HERMES_THREAD_LOG: threadLog
      }
    }
  );
  const finalizedResult = JSON.parse(finalized.stdout);
  assert.equal(finalizedResult.buy, undefined);
  assert.equal(finalizedResult.tickersSummarized, 1);
  assert.equal(finalizedResult.discord.sent, true);
  assert.equal(finalizedResult.discord.thread.thread_id, '111');

  const report = JSON.parse(await readFile(join(directory, 'analysis-report.json'), 'utf8'));
  const markdown = await readFile(join(directory, 'analysis-report.md'), 'utf8');
  const tickerMarkdown = await readFile(join(directory, 'ticker-reports/NVDA.md'), 'utf8');
  assert.equal(report.summaries[0].decision, undefined);
  assert.match(markdown, /A signed \$2 billion AI accelerator order was disclosed\./);
  assert.match(tickerMarkdown, /## Exact news and what happened/);
  assert.match(tickerMarkdown, /A signed \$2 billion AI accelerator order was disclosed\./);
  assert.match(tickerMarkdown, /\[Open the post\]\(<https:\/\/example\.com\/order>\)/);
  assert.match(tickerMarkdown, /## What the evidence shows/);
  assert.doesNotMatch(tickerMarkdown, /\b(BUY|SELL|NO_ACTION|Decision)\b/);
  assert.match(tickerMarkdown, /\*\*Confirmed:\*\* Yes/);
  assert.equal(report.conviction_stats, undefined);

  const delivery = JSON.parse(await readFile(deliveryLog, 'utf8'));
  assert.deepEqual(delivery.args.slice(0, 4), [
    'send', '--to', 'discord:999:111', '--file'
  ]);
  assert.match(delivery.report, /## Exact news and what happened/);
  assert.match(delivery.report, /## What the evidence shows/);
  assert.deepEqual(JSON.parse(await readFile(threadLog, 'utf8')), {
    threadName: `Daily Trading Summary — ${runId.slice(0, 10)}`
  });
});
