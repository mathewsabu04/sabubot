import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  commitWebsiteState,
  createWebsiteCollector,
  extractArticleLinks,
  extractArticleMetadata
} from '../src/collection/website-collector.mjs';

const source = {
  id: 'example', name: 'Example AI', x_accounts: ['ExampleAI'],
  index_url: 'https://example.com/news/', include_path_prefixes: ['/news/']
};

test('extracts official article links and metadata', () => {
  const links = extractArticleLinks('<a href="/news/new-chip?utm_source=x"><h2>New AI chip</h2></a>', source);
  assert.deepEqual(links, [{ url: 'https://example.com/news/new-chip', title: 'New AI chip' }]);
  const metadata = extractArticleMetadata(
    '<meta property="og:title" content="New AI chip"><meta name="description" content="A larger cluster"><time datetime="2026-08-23T09:00:00Z"></time>',
    links[0]
  );
  assert.equal(metadata.title, 'New AI chip');
  assert.equal(metadata.description, 'A larger cluster');
  assert.equal(metadata.published_at, '2026-08-23T09:00:00.000Z');
});

test('first website pass baselines links and later passes return only new articles', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'website-collector-'));
  const statePath = join(directory, 'state.json');
  let phase = 1;
  const fetchImpl = async url => ({
    ok: true,
    status: 200,
    text: async () => {
      if (url === source.index_url) {
        return phase === 1
          ? '<a href="/news/old">Old announcement</a>'
          : '<a href="/news/new">New infrastructure announcement</a><a href="/news/old">Old announcement</a>';
      }
      return '<meta property="og:title" content="New infrastructure announcement"><meta name="description" content="New AI capacity"><meta property="article:published_time" content="2026-08-23T09:00:00Z">';
    }
  });
  const collector = createWebsiteCollector({ fetchImpl, statePath });

  const baseline = await collector.collect({ sources: [source] });
  assert.equal(baseline.items.length, 0);
  assert.deepEqual(baseline.baseline_sources, ['example']);
  await commitWebsiteState(statePath, baseline.next_state);

  phase = 2;
  const update = await collector.collect({ sources: [source] });
  assert.equal(update.items.length, 1);
  assert.equal(update.items[0].title, 'New infrastructure announcement');
  assert.equal(update.items[0].source_name, 'Example AI');
});
