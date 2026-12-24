import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  commitWebsiteState,
  createWebsiteCollector,
  extractArticleLinks,
  extractArticleMetadata,
  extractFeedItems
} from '../src/collection/website-collector.mjs';
import { loadConfig } from '../src/core/config.mjs';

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

const feedSource = {
  id: 'example-ir', name: 'Example Corp', x_accounts: [],
  index_url: 'https://investor.example.com/', feed_url: 'https://investor.example.com/rss/pressrelease.aspx'
};
const feed = (...items) => `<?xml version="1.0"?><rss><channel><title>Example Corp</title>${items.join('')}</channel></rss>`;
const item = (slug, title, extra = '') => `<item><title>${title}</title><description />` +
  `<link>https://investor.example.com/news/${slug}/default.aspx</link><pubDate>Mon, 14 Dec 2026 16:05:00 -0500</pubDate>${extra}</item>`;

test('reads the headline, summary, link, and time from an official feed', () => {
  const items = extractFeedItems(feed(
    item('q2', 'Example announces Strong Q2 Results'),
    '<item>\n<title><![CDATA[R&D &#8217;26 &amp; beyond]]></title><description><![CDATA[<p>New <b>capacity</b></p>]]></description>' +
      '<link>https://investor.example.com/news/rd?utm_source=rss</link><pubDate>Mon, 07 Dec 26 09:06:00 -0500</pubDate></item>',
    '<item><title>Escaped</title><description>&lt;p&gt;A larger &amp;amp; faster cluster&lt;/p&gt;</description><link>https://investor.example.com/news/esc</link></item>',
    '<item><title>Filler</title><description><![CDATA[<p>The post <a href="#">Filler</a> appeared first on <a href="#">Source</a>.</p>]]></description><link>https://investor.example.com/news/filler</link></item>',
    item('q2', 'The same link twice'),
    '<item><title>No link</title></item>',
    '<item><title>Unsafe link</title><link>javascript:alert(1)</link></item>'
  ), feedSource);
  assert.deepEqual(items, [
    { url: 'https://investor.example.com/news/q2/default.aspx', title: 'Example announces Strong Q2 Results', description: '',
      published_at: '2026-12-14T21:05:00.000Z' },
    { url: 'https://investor.example.com/news/rd', title: 'R&D \u201926 & beyond', description: 'New capacity',
      published_at: '2026-12-07T14:06:00.000Z' },
    { url: 'https://investor.example.com/news/esc', title: 'Escaped', description: 'A larger & faster cluster', published_at: null },
    { url: 'https://investor.example.com/news/filler', title: 'Filler', description: '', published_at: null }
  ]);
});

test('a feed baselines first, then returns new items without opening their articles', async () => {
  const statePath = join(await mkdtemp(join(tmpdir(), 'website-feed-')), 'state.json');
  let xml = feed(item('old', 'Old release'));
  const opened = [];
  const fetchImpl = async url => {
    opened.push(url);
    if (url === feedSource.feed_url) return { ok: true, status: 200, text: async () => xml };
    return { ok: false, status: 403, text: async () => 'Forbidden' };
  };
  const collector = createWebsiteCollector({ fetchImpl, statePath });
  const baseline = await collector.collect({ sources: [feedSource] });
  assert.deepEqual([baseline.items.length, baseline.baseline_sources, baseline.errors], [0, ['example-ir'], []]);
  await commitWebsiteState(statePath, baseline.next_state);

  xml = feed(item('new', 'New release'), item('old', 'Old release'));
  const update = await collector.collect({ sources: [feedSource] });
  assert.deepEqual(update.items.map(entry => [entry.title, entry.published_at, entry.source_name]),
    [['New release', '2026-12-14T21:05:00.000Z', 'Example Corp']]);
  assert.deepEqual(update.errors, []);
  assert.ok(opened.every(url => url === feedSource.feed_url), 'only the feed is requested');

  // With read_articles the article is tried for a summary; a refused article keeps the headline.
  const refused = await collector.collect({ sources: [{ ...feedSource, read_articles: true }] });
  assert.deepEqual([refused.items[0].title, refused.items[0].description, refused.errors], ['New release', '', []]);

  // A block page or an empty feed is reported, and what was already seen is kept.
  xml = '<html>Access denied</html>';
  const broken = await collector.collect({ sources: [feedSource] });
  assert.deepEqual(broken.errors, ['example-ir: the feed has no readable items']);
  assert.deepEqual(broken.next_state, baseline.next_state);
});

test('read_articles adds the summary from the article and keeps the headline and time from the feed', async () => {
  const statePath = join(await mkdtemp(join(tmpdir(), 'website-feed-')), 'state.json');
  await commitWebsiteState(statePath, { 'example-ir': { seen_urls: ['https://investor.example.com/news/old'] } });
  const fetchImpl = async url => ({ ok: true, status: 200, text: async () => (url === feedSource.feed_url
    ? feed(item('new', 'New release'))
    : '<meta property="og:title" content="New release | Example"><meta name="description" content="More AI capacity"><time datetime="2020-01-01"></time>') });
  const { items: [entry] } = await createWebsiteCollector({ fetchImpl, statePath })
    .collect({ sources: [{ ...feedSource, read_articles: true }] });
  assert.deepEqual([entry.title, entry.description, entry.published_at], ['New release', 'More AI capacity', '2026-12-14T21:05:00.000Z']);
});

test('the configured websites load, and every feed is served by the same site as its page', async () => {
  const { websites } = await loadConfig();
  for (const site of websites) {
    if (site.feed_url) assert.equal(new URL(site.feed_url).origin, new URL(site.index_url).origin, site.id);
    assert.equal(new URL(site.feed_url ?? site.index_url).protocol, 'https:', site.id);
  }
});
