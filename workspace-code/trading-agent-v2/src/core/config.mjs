import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

export async function loadConfig({ root = process.cwd(), accountsPath } = {}) {
  const research = await readJson(resolve(root, 'config/research.json'));
  const websiteConfig = await readJson(resolve(root, 'config/websites.json'));
  const selectedAccountsPath = resolve(root, accountsPath || 'config/accounts.json');
  let accountConfig;
  try {
    accountConfig = await readJson(selectedAccountsPath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    accountConfig = await readJson(resolve(root, 'config/accounts.example.json'));
  }

  if (research.schema_version !== 1) throw new Error('Unsupported research config schema');
  if (!Array.isArray(research.categories) || research.categories.length === 0) {
    throw new Error('Research config must define at least one AI-infrastructure category');
  }
  if (!Number.isFinite(research.minimum_export_score)) {
    throw new Error('minimum_export_score must be numeric');
  }
  if (!Array.isArray(accountConfig.accounts)) throw new Error('accounts must be an array');
  if (websiteConfig.schema_version !== 1 || !Array.isArray(websiteConfig.sources)) {
    throw new Error('Website config must use schema version 1 and define sources');
  }

  const seen = new Set();
  const accounts = accountConfig.accounts.map(value => {
    const handle = String(typeof value === 'string' ? value : value.handle || '')
      .replace(/^@/, '').trim();
    if (!handle) throw new Error('Account handles cannot be blank');
    const key = handle.toLowerCase();
    if (seen.has(key)) throw new Error(`Duplicate X account: @${handle}`);
    seen.add(key);
    return handle;
  });

  const websiteIds = new Set();
  const websites = websiteConfig.sources.map(source => {
    if (!source?.id || !source?.name || !source?.index_url) throw new Error('Every website source needs id, name, and index_url');
    if (websiteIds.has(source.id)) throw new Error(`Duplicate website source: ${source.id}`);
    websiteIds.add(source.id);
    if (!Array.isArray(source.x_accounts)) throw new Error(`${source.id} needs x_accounts (it may be empty)`);
    // A source is read from its feed when it has one, else from the article links on its page.
    // One with a sec_cik is read from the company's filings with the SEC.
    if (source.sec_cik) {
      if (!/^\d{10}$/.test(source.sec_cik) || !/^[A-Z]{1,5}$/.test(source.ticker ?? '')) throw new Error(`${source.id} needs a 10-digit sec_cik and a ticker`);
    } else if (source.feed_url) {
      new URL(source.feed_url);
    } else if (!Array.isArray(source.include_path_prefixes) || source.include_path_prefixes.length === 0) {
      throw new Error(`${source.id} needs include_path_prefixes or feed_url`);
    }
    new URL(source.index_url);
    return source;
  });

  return { ...research, accounts, websites };
}
