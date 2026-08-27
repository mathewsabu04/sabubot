const DEFAULT_COLUMNS = [
  'Run ID', 'Collected At', 'Published At', 'Item ID', 'Source Type', 'Organization',
  'Author / X Handle', 'Source URL', 'Post / Article Summary', 'Supporting Sources',
  'AI Infrastructure Category', 'Companies', 'Filter Rationale',
  'AI Infra Relevance', 'Potential Stock Impact', 'Evidence Quality', 'Materiality',
  'Novelty', 'Company Directness', 'Base Score', 'Penalties', 'Bonuses', 'Final Score', 'Verdict'
];

function stringifyList(value) {
  return Array.isArray(value) ? value.join(', ') : String(value || '');
}

function stringifyCompanies(value) {
  if (!Array.isArray(value)) return '';
  return value.map(company => {
    if (typeof company === 'string') return company;
    return company.ticker ? `${company.name} (${company.ticker})` : company.name;
  }).join(', ');
}

function stringifyAdjustments(value) {
  if (!Array.isArray(value)) return '';
  return value.map(item => typeof item === 'string' ? item : `${item.label} (${item.points > 0 ? '+' : ''}${item.points})`).join('; ');
}

function stringifySupportingSources(value) {
  if (!Array.isArray(value)) return '';
  return value.map(source => `${source.source_name || source.author_handle}: ${source.url || ''}`).join('; ');
}

export function approvedPostRow(item, runId) {
  const post = item.post;
  const filter = item.filter;
  const rank = item.rank;
  return [
    runId, post.collected_at, post.posted_at, `'${post.post_id}`, post.source_type || 'x',
    post.source_name || '', post.author_handle || '', post.url, post.text,
    stringifySupportingSources(post.supporting_sources), filter.category || '',
    stringifyCompanies(filter.companies), filter.rationale || '', rank.ratings.aiInfrastructureRelevance,
    rank.ratings.potentialStockImpact, rank.ratings.evidenceSourceQuality,
    rank.ratings.materiality, rank.ratings.novelty, rank.ratings.directnessToCompany,
    rank.baseScore, stringifyAdjustments(rank.penalties), stringifyAdjustments(rank.bonuses),
    rank.finalScore, rank.verdict
  ];
}

export function createGoogleSheetsExporter({ spreadsheetId, tab = 'Approved Posts', getAccessToken, fetchImpl = fetch }) {
  if (!spreadsheetId) throw new Error('Google spreadsheet ID is required');
  if (typeof getAccessToken !== 'function') throw new Error('Google access-token provider is required');

  async function append(values) {
    if (values.length === 0) return { appendedRows: 0 };
    const range = encodeURIComponent(`${tab}!A:X`);
    const token = await getAccessToken();
    const response = await fetchImpl(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ values })
      }
    );
    if (!response.ok) {
      const detail = await response.text();
      throw new Error(`Google Sheets append failed (${response.status}): ${detail.slice(0, 300)}`);
    }
    return { ...(await response.json()), appendedRows: values.length };
  }

  async function request(method, range, body) {
    const token = await getAccessToken();
    const encodedRange = encodeURIComponent(range);
    const query = method === 'PUT' ? '?valueInputOption=RAW' : '';
    const response = await fetchImpl(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodedRange}${query}`,
      {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {})
      }
    );
    if (!response.ok) throw new Error(`Google Sheets ${method} failed (${response.status})`);
    return response.json();
  }

  async function ensureHeader() {
    const firstRow = await request('GET', `${tab}!A1:X1`);
    if (Array.isArray(firstRow.values) && firstRow.values.length > 0) return;
    await request('PUT', `${tab}!A1:X1`, { values: [DEFAULT_COLUMNS] });
  }

  return {
    columns: DEFAULT_COLUMNS,
    async exportApproved(items, { runId }) {
      if (items.length > 0) await ensureHeader();
      return append(items.map(item => approvedPostRow(item, runId)));
    }
  };
}

export const approvedPostColumns = DEFAULT_COLUMNS;
