import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(projectRoot, 'src/cli.mjs');

test('CLI collect, filter, and dry-run finalize work end to end', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'research-agent-e2e-'));
  await mkdir(join(workspace, 'config'), { recursive: true });
  await copyFile(join(projectRoot, 'config/research.json'), join(workspace, 'config/research.json'));
  await copyFile(join(projectRoot, 'config/websites.json'), join(workspace, 'config/websites.json'));
  await copyFile(join(projectRoot, 'config/accounts.example.json'), join(workspace, 'config/accounts.example.json'));

  const inputPath = join(workspace, 'posts.json');
  await writeFile(inputPath, JSON.stringify([{
    id: '987654321', handle: '@source', ts: '2026-08-23T12:00:00Z',
    text: 'NVIDIA supplier announces a large AI server order.',
    url: 'https://x.com/source/status/987654321'
  }]));

  const collected = await execFileAsync(process.execPath, [cli, 'collect', '--input', inputPath], { cwd: workspace });
  const runId = JSON.parse(collected.stdout).run_id;
  const runDirectory = join(workspace, 'outputs/runs', runId);
  await writeFile(join(runDirectory, 'filtering-judgments.json'), JSON.stringify([{
    post_id: '987654321',
    category: 'servers-and-data-center-hardware',
    companies: [{ name: 'NVIDIA', ticker: 'NVDA' }],
    scores: { relevance: 5, novelty: 4, credibility: 4, materiality: 4 },
    flags: {
      genericCommentary: false, marketing: false, lowQualitySpeculation: false,
      unlikelyToAffectInvestmentExpectations: false
    },
    semanticDuplicateOf: null,
    rationale: 'Concrete AI server order tied directly to NVIDIA.'
  }]));
  await writeFile(join(runDirectory, 'ranking-judgments.json'), JSON.stringify([{
    post_id: '987654321',
    ratings: {
      aiInfrastructureRelevance: 5, potentialStockImpact: 4, evidenceSourceQuality: 4,
      materiality: 4, novelty: 4, directnessToCompany: 5
    },
    penalties: {},
    bonuses: { concreteNearTermAction: true }
  }]));

  const filtered = await execFileAsync(process.execPath, [cli, 'filter', '--run', runId], { cwd: workspace });
  assert.equal(JSON.parse(filtered.stdout).approved, 1);
  const finalized = await execFileAsync(process.execPath, [cli, 'finalize', '--run', runId, '--dry-run'], { cwd: workspace });
  assert.equal(JSON.parse(finalized.stdout).exported, 1);

  const tsv = await readFile(join(runDirectory, 'approved-posts.tsv'), 'utf8');
  assert.match(tsv, /NVIDIA supplier announces a large AI server order/);
  assert.match(tsv, /extremely important/);

  const browserConfirmed = await execFileAsync(process.execPath, [
    cli, 'finalize', '--run', runId, '--browser-confirmed',
    '--spreadsheet-id', 'browser-verified-sheet'
  ], { cwd: workspace });
  assert.equal(JSON.parse(browserConfirmed.stdout).browser_confirmed, true);
  const committedResult = JSON.parse(await readFile(join(runDirectory, 'final-result.json'), 'utf8'));
  assert.equal(committedResult.export.mode, 'google-sheets-browser-confirmed');
  assert.equal(committedResult.export.appended, 1);
  assert.equal(JSON.parse(await readFile(join(workspace, 'state/reviewed-posts.json'), 'utf8')).length, 1);
});
