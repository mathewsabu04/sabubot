import test from 'node:test';
import assert from 'node:assert/strict';
import { approvedPostRow, createGoogleSheetsExporter } from '../src/export/google-sheets.mjs';

const item = {
  post: {
    post_id: '1234567890123456789', author_handle: '@example', posted_at: '2026-08-23T12:00:00Z',
    collected_at: '2026-08-23T12:01:00Z', text: 'AI data center order', url: 'https://x.com/example/status/1234567890123456789'
  },
  filter: { category: 'servers-and-data-center-hardware', companies: ['NVDA'], rationale: 'Concrete AI server order' },
  rank: {
    ratings: { aiInfrastructureRelevance: 5, potentialStockImpact: 4, evidenceSourceQuality: 4, materiality: 4, novelty: 3, directnessToCompany: 5 },
    baseScore: 86, penalties: [], bonuses: [{ label: 'Concrete actions that can be taken soon', points: 10 }], finalScore: 96, verdict: 'extremely important'
  }
};

test('approved rows preserve long post IDs as sheet text', () => {
  const row = approvedPostRow(item, 'run-1');
  assert.equal(row.length, 24);
  assert.equal(row[3], "'1234567890123456789");
});

test('Google Sheets exporter creates a header then appends only supplied approved items', async () => {
  const requests = [];
  const exporter = createGoogleSheetsExporter({
    spreadsheetId: 'sheet-id',
    getAccessToken: async () => 'token',
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return {
        ok: true,
        json: async () => options.method === 'GET' ? {} : ({ updates: {} }),
        text: async () => ''
      };
    }
  });
  const result = await exporter.exportApproved([item], { runId: 'run-1' });
  assert.equal(result.appendedRows, 1);
  assert.equal(requests.length, 3);
  assert.equal(requests[0].options.method, 'GET');
  assert.equal(requests[1].options.method, 'PUT');
  assert.match(requests[2].url, /Approved%20Posts/);
  assert.equal(JSON.parse(requests[2].options.body).values.length, 1);
});
