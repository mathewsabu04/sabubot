import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { researchPosts } from '../src/analysis/research-runs.mjs';
import { readJson, writeJsonAtomic } from '../src/storage/json-files.mjs';

// News saved by a news-only run reaches the next run's picks (Mathew's decision, 2026-12-28).
const run = promisify(execFile);
const [analysisCli, swingCli, researchCli] = ['src/analysis-cli.mjs', 'src/swing-cli.mjs', 'src/cli.mjs'].map(path => resolve(path));
const FRI_2PM = '2026-12-25T19-00-00-000Z-aaaaaaaa';
const MON_10AM = '2026-12-28T15-00-00-000Z-bbbbbbbb';
const MON_2PM = '2026-12-28T19-00-00-000Z-cccccccc';
const TUE_10AM = '2026-12-29T15-00-00-000Z-dddddddd';

async function inTemp(work) {
  const root = await mkdtemp(join(tmpdir(), 'analysis-carry-'));
  try {
    await work(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** A finalized Research run with these approved post IDs. */
const research = (root, runId, ids, { live = true, text = 'News.' } = {}) => writeJsonAtomic(join(root, 'outputs/runs', runId, 'final-result.json'), {
  run_id: runId, ...(live === null ? {} : { live }),
  approved_for_export: ids.map(id => ({ post: { post_id: id, url: `https://example.com/${id}`, text, posted_at: '2026-12-28T17:00:00Z' },
    filter: { companies: [{ name: 'Advanced Micro Devices', ticker: 'AMD' }] }, rank: { finalScore: 80, verdict: 'important' } }))
});
/** An analysis of that run; without a report it never finished. */
async function analysis(root, id, source, { finished = true } = {}) {
  await writeJsonAtomic(join(root, 'outputs/analysis-runs', id, 'input.json'), { run_id: id, source });
  if (finished) await writeJsonAtomic(join(root, 'outputs/analysis-runs', id, 'analysis-report.json'), { run_id: id, source });
}
const ids = posts => posts.items.map(item => item.post_id);

test("Tuesday's run also uses Monday's 2 PM news, and nothing Monday's picks already used", () => inTemp(async root => {
  await research(root, FRI_2PM, ['fri-2pm']);
  await research(root, MON_10AM, ['mon-10am']);
  assert.deepEqual(ids(await researchPosts({ root, runId: MON_10AM })), ['mon-10am', 'fri-2pm'], 'the weekend gap is covered');
  await analysis(root, 'a1', { type: 'research-run', run_id: MON_10AM, carried_runs: [{ run_id: FRI_2PM, posts: 1 }] });

  await research(root, MON_2PM, ['mon-2pm']);
  await research(root, TUE_10AM, ['tue-10am']);
  const tuesday = await researchPosts({ root, runId: TUE_10AM });
  assert.deepEqual(ids(tuesday), ['tue-10am', 'mon-2pm']);
  assert.deepEqual(tuesday.carried, [{ run_id: MON_2PM, posts: 1 }]);
  assert.deepEqual(tuesday.items.map(item => item.research_run_id), [TUE_10AM, MON_2PM]);

  await analysis(root, 'a2', { type: 'research-run', run_id: TUE_10AM, carried_runs: tuesday.carried });
  assert.deepEqual(ids(await researchPosts({ root, runId: TUE_10AM })), ['tue-10am', 'mon-2pm'], 'the same run can be analyzed again');
  const wednesday = '2026-12-30T15-00-00-000Z-eeeeeeee';
  await research(root, wednesday, []);
  assert.deepEqual(await researchPosts({ root, runId: wednesday }), { items: [], carried: [] }, 'each post is used once');
}));

test('a morning run with nothing of its own still hands on the 2 PM news', () => inTemp(async root => {
  await research(root, MON_2PM, ['mon-2pm']);
  await research(root, TUE_10AM, []);
  const evidence = JSON.parse((await run(process.execPath, [swingCli, 'evidence', TUE_10AM], { cwd: root })).stdout);
  assert.deepEqual([evidence.approved.map(item => item.post_id), evidence.carriedRuns], [['mon-2pm'], [{ run_id: MON_2PM, posts: 1 }]]);

  const collected = JSON.parse((await run(process.execPath, [analysisCli, 'collect', '--research-run', TUE_10AM], { cwd: root })).stdout);
  assert.deepEqual([collected.items, collected.source], [1, { type: 'research-run', run_id: TUE_10AM, carried_runs: [{ run_id: MON_2PM, posts: 1 }] }]);
  const input = await readJson(join(root, 'outputs/analysis-runs', collected.run_id, 'input.json'));
  assert.deepEqual(input.items.map(item => item.url), ['https://example.com/mon-2pm']);
  await assert.rejects(run(process.execPath, [swingCli, 'evidence', 'missing-run'], { cwd: root }), /Finalized research run not found/);
}));

test('test runs, runs saved before this change, and news over 14 days old are never carried', () => inTemp(async root => {
  await research(root, '2026-12-10T19-00-00-000Z-00000000', ['too-old']);
  await research(root, FRI_2PM, ['no-marker'], { live: null });
  await research(root, MON_2PM, ['test-run'], { live: false });
  await research(root, TUE_10AM, ['tue-10am']);
  assert.deepEqual(await researchPosts({ root, runId: TUE_10AM }).then(posts => [ids(posts), posts.carried]), [['tue-10am'], []]);

  // Analyzing a test run must not use up real news.
  await research(root, MON_10AM, ['mon-10am']);
  assert.deepEqual(ids(await researchPosts({ root, runId: MON_2PM })), ['test-run']);
}));

test('a failed analysis leaves its posts for the next run, and a repeated post keeps the newer copy', () => inTemp(async root => {
  await research(root, MON_10AM, ['a', 'b'], { text: 'Older copy.' });
  await analysis(root, 'a1', { type: 'research-run', run_id: MON_10AM, carried_runs: [] }, { finished: false });
  await research(root, TUE_10AM, ['b', 'c'], { text: 'Newer copy.' });
  const posts = await researchPosts({ root, runId: TUE_10AM });
  assert.deepEqual(posts.items.map(item => [item.post_id, item.text]), [['b', 'Newer copy.'], ['c', 'Newer copy.'], ['a', 'Older copy.']]);
}));

test('finalize marks a run live only when it moves the watermarks', () => inTemp(async root => {
  await mkdir(join(root, 'config'), { recursive: true });
  for (const name of ['research.json', 'websites.json', 'accounts.example.json']) await copyFile(join('config', name), join(root, 'config', name));
  const marks = {};
  for (const [name, mode, flags] of [['live', 'live', []], ['dry', 'live', ['--dry-run']], ['fixture', 'fixture', []]]) {
    const folder = join(root, 'outputs/runs', name);
    await writeJsonAtomic(join(folder, 'collection.json'), { run_id: name, mode, posts: [], next_watermarks: {}, next_website_state: {} });
    for (const file of ['filtering-judgments.json', 'ranking-judgments.json']) await writeJsonAtomic(join(folder, file), []);
    await run(process.execPath, [researchCli, 'finalize', '--run', name, ...flags], { cwd: root });
    marks[name] = JSON.parse(await readFile(join(folder, 'final-result.json'), 'utf8')).live;
  }
  assert.deepEqual(marks, { live: true, dry: false, fixture: false });
}));
