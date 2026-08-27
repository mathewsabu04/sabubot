import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(projectRoot, 'src/analysis-cli.mjs');

test('Analysis CLI validates all three sub-agent handoffs and renders reports', async () => {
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
      company: 'NVIDIA', ticker: 'NVDA', direction: 'bullish', strength: 5,
      why: 'The contract creates direct accelerator revenue demand.'
    }],
    rationale: 'The evidence names a public supplier and a concrete order.'
  }]));
  const signals = await execFileAsync(process.execPath, [cli, 'signals', '--run', runId], { cwd: workspace });
  assert.equal(JSON.parse(signals.stdout).stockImpacts, 1);

  await writeFile(join(directory, 'conviction-judgments.json'), JSON.stringify([{
    postId: 'approved-1', company: 'NVIDIA', ticker: 'NVDA',
    scores: { materialImpact: 5, truthConfidence: 5, meaningfulnessConfidence: 5, decisionEvidenceStrength: 5 },
    evidenceConclusion: 'supports-buy', requiresConfirmation: false,
    rationale: 'The signed and quantified order is credible, direct, and financially meaningful.'
  }]));
  const conviction = await execFileAsync(process.execPath, [cli, 'conviction', '--run', runId], { cwd: workspace });
  assert.equal(JSON.parse(conviction.stdout).supportsBuy, 1);

  await writeFile(join(directory, 'summary-judgments.json'), JSON.stringify([{
    ticker: 'NVDA', company: 'NVIDIA',
    exactNews: [{ postId: 'approved-1', sourceUrl: 'https://example.com/order', detail: 'A signed $2 billion AI accelerator order was disclosed.' }],
    disclosedInvestments: [{ postId: 'approved-1', sourceUrl: 'https://example.com/order', commitment: 'The customer committed $2 billion to the signed accelerator order.' }],
    evidenceForDecision: [{ postId: 'approved-1', sourceUrl: 'https://example.com/order', detail: 'The signed order creates direct, quantified supplier revenue demand.' }],
    contradictionsRisksMissingInformation: [{ kind: 'missing-information', detail: 'Delivery timing and revenue recognition were not supplied.', postIds: ['approved-1'] }],
    decision: 'BUY',
    decisionRationale: 'The supplied evidence supports a bullish decision while delivery timing remains unknown.'
  }]));
  const finalized = await execFileAsync(process.execPath, [cli, 'finalize', '--run', runId], { cwd: workspace });
  assert.equal(JSON.parse(finalized.stdout).buy, 1);

  const report = JSON.parse(await readFile(join(directory, 'analysis-report.json'), 'utf8'));
  const markdown = await readFile(join(directory, 'analysis-report.md'), 'utf8');
  assert.equal(report.summaries[0].decision, 'BUY');
  assert.match(markdown, /signed accelerator order/);
  assert.match(markdown, /Decision support only/);
  assert.match(markdown, /No order was placed/);
});
