import { approvedPostColumns } from '../export/google-sheets.mjs';

function requiredText(value, label) {
  const text = String(value ?? '').trim();
  if (!text) throw new Error(`${label} is required`);
  return text;
}

function optionalNumber(value, label) {
  if (value === '' || value === null || value === undefined) return null;
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error(`${label} must be numeric`);
  return number;
}

function normalizeTicker(value) {
  const ticker = String(value || '').trim();
  return ticker || null;
}

export function parseSheetCompanies(value) {
  if (!value) return [];
  return String(value).split(',').map(part => {
    const text = part.trim();
    const match = text.match(/^(.*?)\s*\(([^()]+)\)$/);
    return match
      ? { name: requiredText(match[1], 'company name'), ticker: normalizeTicker(match[2]) }
      : { name: requiredText(text, 'company name'), ticker: null };
  });
}

function normalizeCompanies(value) {
  if (!Array.isArray(value)) return [];
  return value.map(company => {
    if (typeof company === 'string') return { name: requiredText(company, 'company name'), ticker: null };
    return {
      name: requiredText(company?.name, 'company name'),
      ticker: normalizeTicker(company?.ticker)
    };
  });
}

export function normalizeApprovedResearchItem(item, { runId } = {}) {
  const post = item?.post || item;
  const filter = item?.filter || post?.filtering || {};
  const rank = item?.rank || {};
  return {
    schema_version: 1,
    post_id: requiredText(post?.post_id || post?.id, 'post_id'),
    research_run_id: String(runId || item?.run_id || '').trim() || null,
    source_type: String(post?.source_type || 'x').trim() || 'x',
    source_name: String(post?.source_name || post?.author_handle || '').trim() || null,
    author_handle: String(post?.author_handle || '').trim() || null,
    published_at: String(post?.posted_at || post?.published_at || '').trim() || null,
    collected_at: String(post?.collected_at || '').trim() || null,
    url: requiredText(post?.url, 'url'),
    text: requiredText(post?.text, 'text'),
    supporting_sources: Array.isArray(post?.supporting_sources) ? post.supporting_sources : [],
    ai_infrastructure_category: String(filter?.category || '').trim() || null,
    companies: normalizeCompanies(filter?.companies),
    filter_rationale: String(filter?.rationale || '').trim() || null,
    relevance_score: optionalNumber(filter?.scores?.relevance, 'relevance score'),
    novelty_score: optionalNumber(filter?.scores?.novelty, 'novelty score'),
    credibility_score: optionalNumber(filter?.scores?.credibility, 'credibility score'),
    materiality_score: optionalNumber(filter?.scores?.materiality, 'materiality score'),
    rank_score: optionalNumber(rank?.finalScore, 'rank score'),
    rank_verdict: String(rank?.verdict || '').trim() || null
  };
}

export function researchResultToAnalysisItems(result) {
  if (!Array.isArray(result?.approved_for_export)) {
    throw new Error('Research result must contain approved_for_export');
  }
  return normalizeAnalysisItems(result.approved_for_export.map(item =>
    normalizeApprovedResearchItem(item, { runId: result.run_id })
  ));
}

export function sheetValuesToAnalysisItems(values) {
  if (!Array.isArray(values) || values.length === 0) return [];
  const header = values[0].map(value => String(value || '').trim());
  for (const required of approvedPostColumns) {
    if (!header.includes(required)) throw new Error(`Google Sheet is missing required column: ${required}`);
  }
  const index = Object.fromEntries(header.map((name, position) => [name, position]));
  const cell = (row, name) => row[index[name]] ?? '';
  const items = values.slice(1).filter(row => row.some(value => String(value || '').trim())).map(row => ({
    schema_version: 1,
    post_id: requiredText(String(cell(row, 'Item ID')).replace(/^'/, ''), 'Item ID'),
    research_run_id: String(cell(row, 'Run ID')).trim() || null,
    source_type: String(cell(row, 'Source Type')).trim() || 'x',
    source_name: String(cell(row, 'Organization')).trim() || String(cell(row, 'Author / X Handle')).trim() || null,
    author_handle: String(cell(row, 'Author / X Handle')).trim() || null,
    published_at: String(cell(row, 'Published At')).trim() || null,
    collected_at: String(cell(row, 'Collected At')).trim() || null,
    url: requiredText(cell(row, 'Source URL'), 'Source URL'),
    text: requiredText(cell(row, 'Post / Article Summary'), 'Post / Article Summary'),
    supporting_sources: String(cell(row, 'Supporting Sources')).trim()
      ? [{ description: String(cell(row, 'Supporting Sources')).trim() }]
      : [],
    ai_infrastructure_category: String(cell(row, 'AI Infrastructure Category')).trim() || null,
    companies: parseSheetCompanies(cell(row, 'Companies')),
    filter_rationale: String(cell(row, 'Filter Rationale')).trim() || null,
    relevance_score: optionalNumber(cell(row, 'AI Infra Relevance'), 'AI Infra Relevance'),
    novelty_score: optionalNumber(cell(row, 'Novelty'), 'Novelty'),
    credibility_score: optionalNumber(cell(row, 'Evidence Quality'), 'Evidence Quality'),
    materiality_score: optionalNumber(cell(row, 'Materiality'), 'Materiality'),
    rank_score: optionalNumber(cell(row, 'Final Score'), 'Final Score'),
    rank_verdict: String(cell(row, 'Verdict')).trim() || null
  }));
  return normalizeAnalysisItems(items);
}

export function normalizeAnalysisItems(items) {
  if (!Array.isArray(items)) throw new TypeError('analysis items must be an array');
  const seen = new Set();
  return items.map(item => {
    const normalized = item?.schema_version === 1 && item?.post_id && item?.url && item?.text
      ? { ...item, post_id: String(item.post_id) }
      : normalizeApprovedResearchItem(item);
    if (seen.has(normalized.post_id)) throw new Error(`Duplicate analysis item: ${normalized.post_id}`);
    seen.add(normalized.post_id);
    return normalized;
  });
}

export function createGoogleSheetsAnalysisReader({ spreadsheetId, tab = 'Approved Posts', getAccessToken, fetchImpl = fetch }) {
  if (!spreadsheetId) throw new Error('Google spreadsheet ID is required');
  if (typeof getAccessToken !== 'function') throw new Error('Google access-token provider is required');
  return {
    async readApproved() {
      const token = await getAccessToken();
      const range = encodeURIComponent(`${tab}!A:X`);
      const response = await fetchImpl(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${range}`,
        { headers: { authorization: `Bearer ${token}` } }
      );
      if (!response.ok) {
        const detail = await response.text();
        throw new Error(`Google Sheets read failed (${response.status}): ${detail.slice(0, 300)}`);
      }
      const payload = await response.json();
      return sheetValuesToAnalysisItems(payload.values || []);
    }
  };
}
