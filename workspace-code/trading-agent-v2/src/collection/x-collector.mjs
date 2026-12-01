import { resolve } from 'node:path';
import { accountKey } from '../core/post.mjs';
import { readJson, writeJsonAtomic } from '../storage/json-files.mjs';

const DEFAULT_SHARED_SCRAPER = new URL('../../../../hermes/bot/x-scrape.mjs', import.meta.url);

export async function loadSharedScraper(moduleUrl = DEFAULT_SHARED_SCRAPER) {
  const module = await import(moduleUrl.href || moduleUrl);
  if (typeof module.scrapeRoster !== 'function') {
    throw new Error('Shared X scraper does not export scrapeRoster');
  }
  return options => module.scrapeRoster({ ...options, useConfiguredRoster: true });
}

/**
 * Replay one authenticated browser scrape through the normal X collector.
 *
 * The Chrome controller writes a complete scrape artifact once. The collector
 * still invokes its scraper in roster batches, so this adapter returns only the
 * posts, account results, errors, and candidate watermarks for the requested
 * batch. State is still committed by the CLI only after successful finalization.
 */
export function createRecordedScrapeRoster(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new TypeError('recorded X scrape must be an object');
  }
  if (payload.source === 'grok-x-connector') return createConnectorScrapeRoster(payload);
  if (payload.ok !== true) {
    throw new Error(payload.error || 'recorded X scrape was not successful');
  }
  if (!Array.isArray(payload.posts) || !Array.isArray(payload.perAccount)) {
    throw new TypeError('recorded X scrape must include posts and perAccount arrays');
  }
  if (!payload.nextWatermarks || typeof payload.nextWatermarks !== 'object' || Array.isArray(payload.nextWatermarks)) {
    throw new TypeError('recorded X scrape must include nextWatermarks');
  }

  return async ({ roster = [], watermarks = {} } = {}) => {
    const requested = new Set(roster.map(accountKey));
    const belongsToBatch = value => requested.has(accountKey(value));
    const nextWatermarks = { ...watermarks };
    for (const [key, value] of Object.entries(payload.nextWatermarks)) {
      if (requested.has(accountKey(key))) nextWatermarks[accountKey(key)] = value;
    }

    return {
      ok: true,
      posts: payload.posts.filter(post => belongsToBatch(post.handle || post.author_handle)),
      errors: (payload.errors || []).filter(error => {
        const match = String(error).match(/^@?([^:]+):/);
        return !match || requested.has(accountKey(match[1]));
      }),
      perAccount: payload.perAccount.filter(result => belongsToBatch(result.handle)),
      nextWatermarks,
      scrapedAt: payload.scrapedAt || new Date().toISOString()
    };
  };
}

const POST_ID = /^\d{1,25}$/;
const newerId = (a, b) => BigInt(a) > BigInt(b);

/**
 * Replay posts the Grok Bot Research agent fetched with its X connector.
 *
 * The agent only reports what it read for each account:
 * { source: "grok-x-connector", scrapedAt, accounts: [{ handle, error?, posts: [{ id, text, createdAt, url?, repost?, pinned? }] }] }
 * Watermark filtering, newest-ID tracking, and per-account accounting happen here so
 * the agent cannot advance state on its own. Accounts missing from the file are
 * reported as errors rather than silently treated as quiet.
 */
export function createConnectorScrapeRoster(payload) {
  if (!Array.isArray(payload.accounts)) throw new TypeError('connector X scrape must include an accounts array');
  const byAccount = new Map();
  for (const account of payload.accounts) {
    const key = accountKey(account?.handle ?? '');
    if (!key) throw new TypeError('every connector account needs a handle');
    if (byAccount.has(key)) throw new TypeError(`connector X scrape lists @${key} twice`);
    if (account.posts != null && !Array.isArray(account.posts)) throw new TypeError(`@${key} posts must be an array`);
    const posts = (account.posts ?? []).map(post => {
      const id = String(post?.id ?? '');
      if (!POST_ID.test(id)) throw new TypeError(`@${key} has a post without a numeric X status ID`);
      const ts = new Date(post.createdAt ?? post.ts);
      if (Number.isNaN(ts.getTime()) || typeof post.text !== 'string') {
        throw new TypeError(`@${key} post ${id} needs text and a createdAt timestamp`);
      }
      return { handle: `@${account.handle.replace(/^@/, '')}`, id, pinned: post.pinned === true,
        repost: post.repost === true, text: post.text, ts: ts.toISOString(),
        url: post.url || `https://x.com/${account.handle.replace(/^@/, '')}/status/${id}` };
    });
    byAccount.set(key, { handle: account.handle, error: account.error ? String(account.error) : null, posts });
  }
  const scrapedAt = payload.scrapedAt ? new Date(payload.scrapedAt).toISOString() : new Date().toISOString();

  return async ({ roster = [], watermarks = {} } = {}) => {
    const result = { ok: true, posts: [], errors: [], perAccount: [], nextWatermarks: { ...watermarks }, scrapedAt };
    for (const handle of roster) {
      const key = accountKey(handle);
      const account = byAccount.get(key);
      if (!account) {
        result.errors.push(`${handle}: missing from the X connector scrape`);
        continue;
      }
      if (account.error) result.errors.push(`${handle}: ${account.error}`);
      const since = watermarks[key];
      const fresh = account.posts
        .filter(post => !post.pinned && (!since || newerId(post.id, since)))
        .sort((a, b) => (newerId(a.id, b.id) ? -1 : 1));
      result.posts.push(...fresh);
      const newest = account.posts.filter(post => !post.pinned).map(post => post.id)
        .reduce((best, id) => (!best || newerId(id, best) ? id : best), since || null);
      if (newest) result.nextWatermarks[key] = newest;
      result.perAccount.push({ handle: `@${key}`, posts: fresh.length,
        reachedWatermark: Boolean(since && account.posts.some(post => !newerId(post.id, since))) });
    }
    return result;
  };
}

export function createXCollector({ scrapeRoster, statePath = resolve('state/x-watermarks.json') }) {
  if (typeof scrapeRoster !== 'function') throw new Error('scrapeRoster is required');

  return {
    async collect({ accounts, maxScrolls = 30 }) {
      if (!Array.isArray(accounts) || accounts.length === 0) {
        throw new Error('No X accounts configured. Add handles to config/accounts.json.');
      }
      const watermarks = await readJson(statePath, {});
      const initializedAccounts = new Set(Object.keys(watermarks));
      // A completely new roster only needs the newest visible post to establish
      // per-account watermarks. Deep historical scrolling would be discarded by
      // the baseline rule and makes a first run needlessly slow.
      const isInitialBaseline = accounts.every(handle => !initializedAccounts.has(accountKey(handle)));
      const scrollLimit = isInitialBaseline ? 0 : maxScrolls;
      const batches = [];
      for (let index = 0; index < accounts.length; index += 8) {
        batches.push(accounts.slice(index, index + 8));
      }

      const combined = {
        ok: true,
        posts: [],
        errors: [],
        perAccount: [],
        nextWatermarks: { ...watermarks },
        scrapedAt: null
      };

      const merge = result => {
        combined.posts.push(...(result.posts || []));
        combined.errors.push(...(result.errors || []));
        combined.perAccount.push(...(result.perAccount || []));
        for (const [key, value] of Object.entries(result.nextWatermarks || {})) {
          if (watermarks[key] !== value) combined.nextWatermarks[key] = value;
        }
        if (result.scrapedAt) combined.scrapedAt = result.scrapedAt;
      };

      for (const batch of batches) {
        try {
          const result = await scrapeRoster({ roster: batch, watermarks, maxScrolls: scrollLimit });
          if (!result?.ok) throw new Error(result?.error || 'X scrape failed');
          merge(result);
        } catch (batchError) {
          // The shared scraper can lose a whole roster when one X page freezes.
          // Retry the affected batch account-by-account so the bad source is
          // reported without discarding successful sources from the same run.
          for (const handle of batch) {
            try {
              const result = await scrapeRoster({ roster: [handle], watermarks, maxScrolls: scrollLimit });
              if (!result?.ok) throw new Error(result?.error || 'X scrape failed');
              merge(result);
            } catch (error) {
              combined.errors.push(`${handle}: ${error.message}`);
            }
          }
          combined.errors.push(`batch retry triggered: ${batchError.message}`);
        }
      }

      const result = combined;

      const candidates = (result.posts || []).filter(post => initializedAccounts.has(accountKey(post.handle)));
      const baselineAccounts = accounts
        .map(accountKey)
        .filter(handle => !initializedAccounts.has(handle));

      return {
        collected_at: result.scrapedAt || new Date().toISOString(),
        posts: candidates,
        baseline_accounts: baselineAccounts,
        account_results: result.perAccount || [],
        errors: result.errors || [],
        next_watermarks: result.nextWatermarks || watermarks
      };
    }
  };
}

export async function commitWatermarks(statePath, watermarks) {
  if (!watermarks || typeof watermarks !== 'object' || Array.isArray(watermarks)) {
    throw new TypeError('watermarks must be an object');
  }
  await writeJsonAtomic(statePath, watermarks);
}
