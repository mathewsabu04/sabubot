import test from 'node:test';
import assert from 'node:assert/strict';
import { filterResearchRoster, isRemovedRosterHandle } from '../../../hermes/bot/x-scrape.mjs';
import { loadSharedScraper } from '../src/collection/x-collector.mjs';

test('the v2 collector asks the shared scraper to respect its explicitly configured roster', async () => {
  const scrape = await loadSharedScraper('data:text/javascript,export const scrapeRoster = options => options');
  const options = await scrape({ roster: ['OpenAI', 'AlexFinn'], maxScrolls: 0 });
  assert.deepEqual(options, { roster: ['OpenAI', 'AlexFinn'], maxScrolls: 0, useConfiguredRoster: true });
});

test('filters removed X handles even when the caller supplies an explicit roster', () => {
  assert.equal(isRemovedRosterHandle('AlexFinn'), true);
  assert.deepEqual(
    filterResearchRoster(['OpenAI', 'AlexFinn', '@AIFrontliner', 'OpenAI']),
    ['OpenAI']
  );
});
