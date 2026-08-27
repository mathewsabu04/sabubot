import { resolve } from 'node:path';
import { accountKey } from '../core/post.mjs';
import { readJson, writeJsonAtomic } from '../storage/json-files.mjs';

const DEFAULT_SHARED_SCRAPER = new URL('../../../../hermes/bot/x-scrape.mjs', import.meta.url);

export async function loadSharedScraper(moduleUrl = DEFAULT_SHARED_SCRAPER) {
  const module = await import(moduleUrl.href || moduleUrl);
  if (typeof module.scrapeRoster !== 'function') {
    throw new Error('Shared X scraper does not export scrapeRoster');
  }
  return module.scrapeRoster;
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
