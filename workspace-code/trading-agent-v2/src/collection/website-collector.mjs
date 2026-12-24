import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { readJson, writeJsonAtomic } from '../storage/json-files.mjs';
import { createSecReader, validContact } from './sec-filings.mjs';

const decodeHtml = value => String(value || '')
  .replace(/&nbsp;/gi, ' ')
  .replace(/&amp;/gi, '&')
  .replace(/&quot;/gi, '"')
  .replace(/&#39;|&apos;/gi, "'")
  .replace(/&lt;/gi, '<')
  .replace(/&gt;/gi, '>');

const stripTags = value => decodeHtml(String(value || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());

function normalizeUrl(value, base) {
  try {
    const url = new URL(value, base);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|ref$|source$)/i.test(key)) url.searchParams.delete(key);
    }
    return url.href.replace(/\/$/, '');
  } catch {
    return null;
  }
}

function attributes(tag) {
  const result = {};
  for (const match of tag.matchAll(/([:\w-]+)\s*=\s*["']([^"']*)["']/g)) {
    result[match[1].toLowerCase()] = decodeHtml(match[2]);
  }
  return result;
}

export function extractArticleLinks(html, source) {
  const index = new URL(source.index_url);
  const links = new Map();
  for (const match of String(html).matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attrs = attributes(match[1]);
    if (!attrs.href) continue;
    const normalized = normalizeUrl(attrs.href, source.index_url);
    if (!normalized) continue;
    const url = new URL(normalized);
    if (url.origin !== index.origin) continue;
    if (!source.include_path_prefixes.some(prefix => url.pathname.startsWith(prefix))) continue;
    if (normalized === normalizeUrl(source.index_url, source.index_url)) continue;
    const title = stripTags(match[2]);
    if (!title || title.length < 4) continue;
    if (!links.has(normalized) || title.length > links.get(normalized).title.length) {
      links.set(normalized, { url: normalized, title });
    }
  }
  return [...links.values()].slice(0, source.max_items || 30);
}

/** Plain text from one feed field: CDATA or escaped HTML, tags removed, entities decoded. */
function feedText(item, tag) {
  const raw = item.match(new RegExp(`<${tag}\\b[^>]*?(?:/>|>([\\s\\S]*?)</${tag}>)`, 'i'))?.[1] ?? '';
  const cdata = raw.match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  return stripTags(cdata ? cdata[1] : decodeHtml(raw))
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (match, code) => {
      const point = /^x/i.test(code) ? parseInt(code.slice(1), 16) : Number(code);
      return point <= 0x10ffff ? String.fromCodePoint(point) : match;
    })
    .replace(/\s+/g, ' ').trim();
}

/**
 * The items in a company's official RSS feed, newest first as published. Many investor sites build
 * their page with scripts or refuse automated readers, but publish this feed for them.
 */
export function extractFeedItems(xml, source) {
  const items = new Map();
  for (const [block] of String(xml).matchAll(/<item\b[\s\S]*?<\/item>/gi)) {
    const link = feedText(block, 'link');
    const url = link && normalizeUrl(link, source.feed_url);
    const title = feedText(block, 'title');
    if (!url || !title || items.has(url)) continue;
    const description = feedText(block, 'description');
    const published = new Date(feedText(block, 'pubDate'));
    items.set(url, {
      url, title,
      // WordPress feeds may carry only this filler instead of a summary.
      description: /^The post .* appeared first on /.test(description) ? '' : description.slice(0, 500).trim(),
      published_at: Number.isNaN(published.getTime()) ? null : published.toISOString()
    });
  }
  return [...items.values()].slice(0, source.max_items || 30);
}

function metaValues(html) {
  const values = new Map();
  for (const match of String(html).matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = attributes(match[0]);
    const key = String(attrs.property || attrs.name || attrs.itemprop || '').toLowerCase();
    if (key && attrs.content) values.set(key, attrs.content);
  }
  return values;
}

export function extractArticleMetadata(html, fallback) {
  const meta = metaValues(html);
  const titleMatch = String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const timeMatch = String(html).match(/<time\b[^>]*datetime=["']([^"']+)["']/i);
  const jsonDateMatch = String(html).match(/["']datePublished["']\s*:\s*["']([^"']+)["']/i);
  const published = meta.get('article:published_time') || meta.get('datepublished') || timeMatch?.[1] || jsonDateMatch?.[1];
  const parsed = published ? new Date(published) : null;
  return {
    title: meta.get('og:title') || meta.get('twitter:title') || stripTags(titleMatch?.[1]) || fallback.title,
    description: meta.get('description') || meta.get('og:description') || meta.get('twitter:description') || '',
    published_at: parsed && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : null
  };
}

async function fetchText(fetchImpl, url) {
  const response = await fetchImpl(url, {
    headers: { 'user-agent': 'research-agent/2.0 (+official website monitoring)' },
    signal: AbortSignal.timeout(20_000)
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

/** What a source lists now: its feed's items when it has a feed, else the article links on its page. */
async function listArticles(fetchImpl, source) {
  if (!source.feed_url) return extractArticleLinks(await fetchText(fetchImpl, source.index_url), source);
  const items = extractFeedItems(await fetchText(fetchImpl, source.feed_url), source);
  if (!items.length) throw new Error('the feed has no readable items');
  return items;
}

/**
 * Title, summary, and date of one new article. A feed item already has them, so its article is
 * opened only for sources with `read_articles`, for the summary; if that fails, the headline stands.
 */
async function readArticle(fetchImpl, source, link) {
  if (!source.feed_url) return extractArticleMetadata(await fetchText(fetchImpl, link.url), link);
  if (!source.read_articles) return link;
  try {
    const { description } = extractArticleMetadata(await fetchText(fetchImpl, link.url), link);
    return { ...link, description: description || link.description };
  } catch {
    return link;
  }
}

export function createWebsiteCollector({
  fetchImpl = fetch,
  statePath = resolve('state/website-watermarks.json'),
  secContact = process.env.SEC_CONTACT_EMAIL,
  secRequestGap
} = {}) {
  return {
    async collect({ sources }) {
      const priorState = await readJson(statePath, {});
      const nextState = structuredClone(priorState);
      const collectedAt = new Date().toISOString();
      const items = [];
      const baselineSources = [];
      const errors = [];
      const sec = validContact(secContact) ? createSecReader({ fetchImpl, contact: secContact, gap: secRequestGap }) : null;
      const skipped = sec ? [] : sources.filter(source => source.sec_cik);
      if (skipped.length) {
        errors.push(`SEC filings for ${skipped.length} companies were not read: add SEC_CONTACT_EMAIL=<an email address> to .env. The SEC asks automated readers for one`);
      }

      for (const source of sources) {
        if (skipped.includes(source)) continue;
        try {
          const links = source.sec_cik ? await sec.list(source) : await listArticles(fetchImpl, source);
          const unread = new Set();
          const priorUrls = new Set(priorState[source.id]?.seen_urls || []);
          if (!Object.hasOwn(priorState, source.id)) baselineSources.push(source.id);
          const newLinks = links.filter(link => priorUrls.size > 0 && !priorUrls.has(link.url));
          for (const link of newLinks) {
            try {
              const metadata = source.sec_cik ? await sec.read(source, link) : await readArticle(fetchImpl, source, link);
              if (!metadata) continue; // a routine filing with no news in it
              items.push({
                id: `web-${createHash('sha256').update(link.url).digest('hex').slice(0, 20)}`,
                source_id: source.id,
                source_name: source.name,
                x_accounts: source.x_accounts,
                title: metadata.title,
                description: metadata.description,
                published_at: metadata.published_at,
                collected_at: collectedAt,
                url: link.url
              });
            } catch (error) {
              errors.push(`${source.id} article ${link.url}: ${error.message}`);
              // A filing is too important to lose to one failed request, so the next run tries it again.
              if (source.sec_cik) unread.add(link.url);
            }
          }
          nextState[source.id] = {
            checked_at: collectedAt,
            seen_urls: [...new Set([...links.map(link => link.url), ...priorUrls])].filter(url => !unread.has(url)).slice(0, 500)
          };
        } catch (error) {
          errors.push(`${source.id}: ${error.message}`);
        }
      }
      return { collected_at: collectedAt, items, baseline_sources: baselineSources, errors, next_state: nextState };
    }
  };
}

export async function commitWebsiteState(statePath, state) {
  await writeJsonAtomic(statePath, state);
}
