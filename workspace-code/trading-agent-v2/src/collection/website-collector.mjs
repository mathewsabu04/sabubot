import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { readJson, writeJsonAtomic } from '../storage/json-files.mjs';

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
    headers: { 'user-agent': 'sabubot-research-agent/2.0 (+official website monitoring)' },
    signal: AbortSignal.timeout(20_000)
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

export function createWebsiteCollector({
  fetchImpl = fetch,
  statePath = resolve('state/website-watermarks.json')
} = {}) {
  return {
    async collect({ sources }) {
      const priorState = await readJson(statePath, {});
      const nextState = structuredClone(priorState);
      const collectedAt = new Date().toISOString();
      const items = [];
      const baselineSources = [];
      const errors = [];

      for (const source of sources) {
        try {
          const listing = await fetchText(fetchImpl, source.index_url);
          const links = extractArticleLinks(listing, source);
          const priorUrls = new Set(priorState[source.id]?.seen_urls || []);
          if (!Object.hasOwn(priorState, source.id)) baselineSources.push(source.id);
          const newLinks = links.filter(link => priorUrls.size > 0 && !priorUrls.has(link.url));
          for (const link of newLinks) {
            try {
              const page = await fetchText(fetchImpl, link.url);
              const metadata = extractArticleMetadata(page, link);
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
            }
          }
          nextState[source.id] = {
            checked_at: collectedAt,
            seen_urls: [...new Set([...links.map(link => link.url), ...priorUrls])].slice(0, 500)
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
