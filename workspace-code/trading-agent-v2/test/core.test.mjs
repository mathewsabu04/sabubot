import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeUniquePosts, normalizeWebsiteItem } from '../src/core/post.mjs';
import {
  commitWatermarks,
  createRecordedScrapeRoster,
  createXCollector
} from '../src/collection/x-collector.mjs';
import { readJson } from '../src/storage/json-files.mjs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('normalization rejects duplicate IDs and malformed posts', () => {
  const raw = { id: '123', handle: '@Example', ts: '2026-08-23T12:00:00Z', text: '  AI   servers  ' };
  const result = normalizeUniquePosts([raw, raw, { id: 'bad' }], { collectedAt: '2026-08-23T13:00:00Z' });
  assert.equal(result.posts.length, 1);
  assert.equal(result.posts[0].text, 'AI servers');
  assert.deepEqual(result.rejected.map(item => item.reason_codes[0]), ['DUPLICATE_EXACT', 'INVALID_POST']);
});

test('normalizes official website articles into the common research record', () => {
  const item = normalizeWebsiteItem({
    id: 'web-abcdef', source_id: 'openai', source_name: 'OpenAI', x_accounts: ['OpenAI'],
    title: 'New infrastructure partnership', description: 'The company announced a data-center program.',
    published_at: '2026-08-23T10:00:00Z', collected_at: '2026-08-23T10:01:00Z',
    url: 'https://openai.com/index/infrastructure-partnership/'
  });
  assert.equal(item.source_type, 'website');
  assert.equal(item.author_handle, null);
  assert.deepEqual(item.source_accounts, ['@openai']);
  assert.match(item.text, /data-center program/);
});

test('collector baselines a new account before emitting later posts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'trading-agent-v2-'));
  const statePath = join(directory, 'watermarks.json');
  let call = 0;
  const scrollDepths = [];
  const collector = createXCollector({
    statePath,
    scrapeRoster: async options => {
      call += 1;
      scrollDepths.push(options.maxScrolls);
      return {
        ok: true,
        scrapedAt: '2026-08-23T13:00:00Z',
        posts: [{ id: String(100 + call), handle: '@Example', ts: '2026-08-23T12:00:00Z', text: 'AI infrastructure' }],
        nextWatermarks: { example: String(100 + call) },
        perAccount: [{ handle: '@Example', count: 1 }]
      };
    }
  });

  const baseline = await collector.collect({ accounts: ['Example'] });
  assert.equal(baseline.posts.length, 0);
  assert.deepEqual(baseline.baseline_accounts, ['example']);
  await commitWatermarks(statePath, baseline.next_watermarks);

  const next = await collector.collect({ accounts: ['Example'] });
  assert.equal(next.posts.length, 1);
  await commitWatermarks(statePath, next.next_watermarks);
  assert.deepEqual(await readJson(statePath), { example: '102' });
  assert.deepEqual(scrollDepths, [0, 30]);
});

test('collector isolates a failed roster batch and preserves successful accounts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'research-agent-x-batches-'));
  const statePath = join(directory, 'watermarks.json');
  const accounts = Array.from({ length: 9 }, (_, index) => `@account${index + 1}`);
  await writeFile(statePath, JSON.stringify(Object.fromEntries(
    accounts.map((handle, index) => [handle.slice(1), String(100 + index)])
  )));

  const calls = [];
  const collector = createXCollector({
    statePath,
    scrapeRoster: async ({ roster, watermarks }) => {
      calls.push(roster);
      if (roster.length > 1 && roster.includes('@account3')) throw new Error('page evaluation timed out');
      if (roster.length === 1 && roster[0] === '@account3') throw new Error('page evaluation timed out');
      const handle = roster[0];
      const key = handle.slice(1);
      return {
        ok: true,
        posts: [{ id: String(Number(watermarks[key]) + 100), handle, text: 'new', ts: '2026-08-24T00:00:00Z', url: `https://x.com/${key}/status/1` }],
        errors: [],
        perAccount: [{ handle, count: 1, reachedWatermark: true }],
        nextWatermarks: { ...watermarks, [key]: String(Number(watermarks[key]) + 100) },
        scrapedAt: '2026-08-24T00:00:00Z'
      };
    }
  });

  const result = await collector.collect({ accounts, maxScrolls: 5 });
  assert.equal(result.posts.length, 8);
  assert.match(result.errors.join('\n'), /@account3: page evaluation timed out/);
  assert.ok(calls.some(roster => roster.length === 8));
  assert.ok(calls.some(roster => roster.length === 1 && roster[0] === '@account3'));
});

test('recorded Chrome scrape is replayed through the requested roster batch only', async () => {
  const scrapeRoster = createRecordedScrapeRoster({
    ok: true,
    scrapedAt: '2026-08-27T05:00:00Z',
    posts: [
      { id: '201', handle: '@Alpha', text: 'alpha', ts: '2026-08-27T04:00:00Z' },
      { id: '202', handle: '@Beta', text: 'beta', ts: '2026-08-27T04:01:00Z' }
    ],
    errors: ['@Beta: timeline never rendered'],
    perAccount: [
      { handle: '@Alpha', count: 1, reachedWatermark: true },
      { handle: '@Beta', count: 1, reachedWatermark: false }
    ],
    nextWatermarks: { alpha: '201', beta: '202' }
  });

  const replay = await scrapeRoster({ roster: ['Alpha'], watermarks: { alpha: '100', beta: '101' } });
  assert.deepEqual(replay.posts.map(post => post.id), ['201']);
  assert.deepEqual(replay.perAccount.map(result => result.handle), ['@Alpha']);
  assert.deepEqual(replay.errors, []);
  assert.deepEqual(replay.nextWatermarks, { alpha: '201', beta: '101' });
});
