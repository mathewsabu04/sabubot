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

export const approvedPostColumns = DEFAULT_COLUMNS;
