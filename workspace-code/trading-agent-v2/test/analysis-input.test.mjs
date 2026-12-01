import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createGoogleSheetsAnalysisReader,
  parseSheetCompanies,
  researchResultToAnalysisItems,
  sheetValuesToAnalysisItems
} from '../src/analysis/input.mjs';
import { approvedPostColumns } from '../src/export/google-sheets.mjs';

test('normalizes approved research results for analysis', () => {
  const items = researchResultToAnalysisItems({
    run_id: 'research-1',
    approved_for_export: [{
      post: { post_id: '123', source_type: 'x', author_handle: '@source', url: 'https://x.com/source/status/123', text: 'New GPU order' },
      filter: { category: 'accelerators-and-compute-silicon', companies: [{ name: 'NVIDIA', ticker: 'NVDA' }], scores: { relevance: 5 } },
      rank: { finalScore: 88, verdict: 'high priority' }
    }]
  });
  assert.equal(items[0].research_run_id, 'research-1');
  assert.deepEqual(items[0].companies, [{ name: 'NVIDIA', ticker: 'NVDA' }]);
  assert.equal(items[0].rank_score, 88);
});

test('parses company names and tickers from Sheet cells', () => {
  assert.deepEqual(parseSheetCompanies('NVIDIA (NVDA), Mistral AI'), [
    { name: 'NVIDIA', ticker: 'NVDA' },
    { name: 'Mistral AI', ticker: null }
  ]);
});

test('normalizes the Approved Posts Sheet schema', () => {
  const row = Array(approvedPostColumns.length).fill('');
  const set = (name, value) => { row[approvedPostColumns.indexOf(name)] = value; };
  set('Run ID', 'run-1'); set('Item ID', '123'); set('Source URL', 'https://example.com/123');
  set('Post / Article Summary', 'Data-center order'); set('Companies', 'NVIDIA (NVDA)');
  set('Final Score', '79'); set('Verdict', 'high priority');
  const items = sheetValuesToAnalysisItems([approvedPostColumns, row]);
  assert.equal(items.length, 1);
  assert.equal(items[0].post_id, '123');
  assert.equal(items[0].rank_score, 79);
});

test('Google Sheets reader fetches and validates Approved Posts', async () => {
  const calls = [];
  const reader = createGoogleSheetsAnalysisReader({
    spreadsheetId: 'sheet-1',
    getAccessToken: async () => 'token',
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return { ok: true, async json() { return { values: [approvedPostColumns] }; } };
    }
  });
  assert.deepEqual(await reader.readApproved(), []);
  assert.match(calls[0].url, /Approved%20Posts!A%3AX/);
  assert.equal(calls[0].options.headers.authorization, 'Bearer token');
});
