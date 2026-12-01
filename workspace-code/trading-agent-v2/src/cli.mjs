#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { randomUUID } from 'node:crypto';
import { resolve, join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { loadConfig } from './core/config.mjs';
import { normalizeUniquePosts, normalizeWebsiteItem } from './core/post.mjs';
import {
  commitWatermarks,
  createRecordedScrapeRoster,
  createXCollector,
  loadSharedScraper
} from './collection/x-collector.mjs';
import { commitWebsiteState, createWebsiteCollector } from './collection/website-collector.mjs';
import { createFilteringSubagent } from './filtering/index.mjs';
import { createDecisionLookup } from './judgment/file-provider.mjs';
import { createLocalExporter } from './export/local-exporter.mjs';
import { createGoogleSheetsExporter } from './export/google-sheets.mjs';
import { createServiceAccountTokenProvider, loadServiceAccount } from './export/google-auth.mjs';
import { runResearchAgent } from './research-agent.mjs';
import { readJson, writeJsonAtomic } from './storage/json-files.mjs';

const parsed = parseArgs({
  allowPositionals: true,
  options: {
    input: { type: 'string' },
    'x-input': { type: 'string' },
    run: { type: 'string' },
    'accounts-file': { type: 'string' },
    'filter-judgments': { type: 'string' },
    'ranking-judgments': { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    'browser-confirmed': { type: 'boolean', default: false },
    'spreadsheet-id': { type: 'string' },
    'service-account': { type: 'string' }
  }
});

const command = parsed.positionals[0];
const root = process.cwd();
const outputRoot = resolve(root, 'outputs/runs');
const watermarkPath = resolve(root, 'state/x-watermarks.json');
const websiteStatePath = resolve(root, 'state/website-watermarks.json');
const historyPath = resolve(root, 'state/reviewed-posts.json');

function newRunId() {
  return `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
}

async function readInputPosts(path) {
  const payload = JSON.parse(await readFile(resolve(path), 'utf8'));
  return Array.isArray(payload) ? payload : payload.posts;
}

async function collect() {
  const config = await loadConfig({ root, accountsPath: parsed.values['accounts-file'] });
  const runId = newRunId();
  const runDirectory = join(outputRoot, runId);
  let collection;

  if (parsed.values.input) {
    collection = {
      mode: 'fixture',
      collected_at: new Date().toISOString(),
      posts: await readInputPosts(parsed.values.input),
      website_items: [], baseline_accounts: [], baseline_websites: [], account_results: [],
      errors: [], next_watermarks: null, next_website_state: null
    };
  } else {
    // Websites are intentionally checked before X so the official article can
    // become the primary item when the same announcement appears in both places.
    const websiteCollection = await createWebsiteCollector({ statePath: websiteStatePath })
      .collect({ sources: config.websites });
    const scrapeRoster = parsed.values['x-input']
      ? createRecordedScrapeRoster(await readJson(resolve(parsed.values['x-input'])))
      : await loadSharedScraper();
    const xCollection = await createXCollector({ scrapeRoster, statePath: watermarkPath })
      .collect({ accounts: config.accounts, maxScrolls: config.max_scrolls });
    collection = {
      mode: 'live',
      ...xCollection,
      website_items: websiteCollection.items,
      baseline_websites: websiteCollection.baseline_sources,
      errors: [...websiteCollection.errors, ...xCollection.errors],
      next_website_state: websiteCollection.next_state
    };
  }

  const normalized = normalizeUniquePosts(collection.posts, { collectedAt: collection.collected_at });
  const websitePosts = [];
  const websiteRejections = [];
  for (const item of collection.website_items || []) {
    try {
      websitePosts.push(normalizeWebsiteItem(item, { collectedAt: collection.collected_at }));
    } catch (error) {
      websiteRejections.push({ raw: item, reason_codes: ['INVALID_WEBSITE_ITEM'], detail: error.message });
    }
  }
  const posts = [...websitePosts, ...normalized.posts].sort((a, b) => {
    const timeDifference = Date.parse(a.posted_at) - Date.parse(b.posted_at);
    if (timeDifference !== 0) return timeDifference;
    return a.source_type === 'website' ? -1 : 1;
  });
  const artifact = {
    schema_version: 1,
    run_id: runId,
    mode: collection.mode,
    collected_at: collection.collected_at,
    posts,
    normalization_rejections: [...normalized.rejected, ...websiteRejections],
    baseline_accounts: collection.baseline_accounts,
    baseline_websites: collection.baseline_websites,
    account_results: collection.account_results,
    collection_errors: collection.errors,
    next_watermarks: collection.next_watermarks,
    next_website_state: collection.next_website_state
  };
  await writeJsonAtomic(join(runDirectory, 'collection.json'), artifact);
  process.stdout.write(`${JSON.stringify({
    run_id: runId,
    collected: artifact.posts.length,
    baseline_accounts: artifact.baseline_accounts,
    baseline_websites: artifact.baseline_websites,
    next: `Create ${join(runDirectory, 'filtering-judgments.json')}`
  }, null, 2)}\n`);
}

async function loadRun(runId) {
  if (!runId || !/^[A-Za-z0-9._:-]+$/.test(runId)) throw new Error('--run must be a valid run ID');
  const directory = join(outputRoot, runId);
  return { directory, collection: await readJson(join(directory, 'collection.json')) };
}

async function filterPreview() {
  const { directory, collection } = await loadRun(parsed.values.run);
  const judgmentPath = resolve(parsed.values['filter-judgments'] || join(directory, 'filtering-judgments.json'));
  const judgments = await readJson(judgmentPath);
  const priorPosts = await readJson(historyPath, []);
  const provider = createDecisionLookup(judgments, { kind: 'filtering' });
  const filter = createFilteringSubagent({ judgmentProvider: provider });
  const result = await filter.review(
    collection.posts.map(post => ({ ...post, id: post.post_id })),
    { priorPosts: priorPosts.map(post => ({ ...post, id: post.post_id || post.id })) }
  );
  await writeJsonAtomic(join(directory, 'filter-results.json'), result);
  process.stdout.write(`${JSON.stringify({
    run_id: collection.run_id,
    ...result.stats,
    next: `Rank only approvedPosts from ${join(directory, 'filter-results.json')}`
  }, null, 2)}\n`);
}

async function buildExporter(config, directory) {
  if (parsed.values['browser-confirmed']) {
    const spreadsheetId = parsed.values['spreadsheet-id'];
    if (!spreadsheetId) throw new Error('--browser-confirmed requires --spreadsheet-id');
    return {
      async exportApproved(items, { runId }) {
        return {
          mode: 'google-sheets-browser-confirmed',
          spreadsheet_id: spreadsheetId,
          tab: config.google_sheets.tab,
          run_id: runId,
          appended: items.length
        };
      }
    };
  }
  if (parsed.values['dry-run']) return createLocalExporter({ outputDirectory: directory });
  const spreadsheetId = parsed.values['spreadsheet-id'] || process.env.GOOGLE_SHEETS_ID;
  if (!spreadsheetId) throw new Error('Set GOOGLE_SHEETS_ID or pass --spreadsheet-id');

  let getAccessToken;
  if (process.env.GOOGLE_ACCESS_TOKEN) {
    getAccessToken = async () => process.env.GOOGLE_ACCESS_TOKEN;
  } else {
    const serviceAccountPath = parsed.values['service-account'] || process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    if (!serviceAccountPath) throw new Error('Set GOOGLE_SERVICE_ACCOUNT_JSON, GOOGLE_ACCESS_TOKEN, or pass --service-account');
    const serviceAccount = await loadServiceAccount(resolve(serviceAccountPath));
    getAccessToken = createServiceAccountTokenProvider({ serviceAccount });
  }
  return createGoogleSheetsExporter({
    spreadsheetId,
    tab: config.google_sheets.tab,
    getAccessToken
  });
}

async function finalize() {
  if (parsed.values['dry-run'] && parsed.values['browser-confirmed']) {
    throw new Error('--dry-run and --browser-confirmed cannot be used together');
  }
  const config = await loadConfig({ root, accountsPath: parsed.values['accounts-file'] });
  const { directory, collection } = await loadRun(parsed.values.run);
  const filteringJudgments = await readJson(resolve(
    parsed.values['filter-judgments'] || join(directory, 'filtering-judgments.json')
  ));
  const rankingJudgments = await readJson(resolve(
    parsed.values['ranking-judgments'] || join(directory, 'ranking-judgments.json')
  ));
  const priorPosts = await readJson(historyPath, []);
  const exporter = await buildExporter(config, directory);

  const result = await runResearchAgent({
    runId: collection.run_id,
    posts: collection.posts,
    priorPosts,
    filteringJudgmentProvider: createDecisionLookup(filteringJudgments, { kind: 'filtering' }),
    rankingJudgmentProvider: createDecisionLookup(rankingJudgments, { kind: 'ranking' }),
    minimumExportScore: config.minimum_export_score,
    exporter
  });

  await writeJsonAtomic(join(directory, 'final-result.json'), result);
  if (!parsed.values['dry-run']) {
    const history = new Map(priorPosts.map(post => [post.post_id || post.id, post]));
    for (const post of collection.posts) history.set(post.post_id, post);
    await writeJsonAtomic(historyPath, [...history.values()]);
    if (collection.mode === 'live') {
      await commitWatermarks(watermarkPath, collection.next_watermarks);
      await commitWebsiteState(websiteStatePath, collection.next_website_state);
    }
  }

  process.stdout.write(`${JSON.stringify({
    run_id: collection.run_id,
    ...result.stats,
    dry_run: parsed.values['dry-run'],
    browser_confirmed: parsed.values['browser-confirmed']
  }, null, 2)}\n`);
}

try {
  if (command === 'collect') await collect();
  else if (command === 'filter') await filterPreview();
  else if (command === 'finalize') await finalize();
  else throw new Error('Usage: node src/cli.mjs <collect|filter|finalize> [options]');
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
