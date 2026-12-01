import { createFilteringSubagent } from './filtering/index.mjs';
import { scorePost } from './ranking/index.mjs';

export async function runResearchAgent({
  runId,
  posts,
  priorPosts = [],
  filteringJudgmentProvider,
  rankingJudgmentProvider,
  minimumExportScore = 70,
  exporter
}) {
  if (!runId) throw new Error('runId is required');
  if (!Array.isArray(posts)) throw new TypeError('posts must be an array');
  if (typeof rankingJudgmentProvider !== 'function') throw new TypeError('rankingJudgmentProvider is required');
  if (!exporter || typeof exporter.exportApproved !== 'function') throw new TypeError('exporter is required');

  const filter = createFilteringSubagent({ judgmentProvider: filteringJudgmentProvider });
  const filterInput = posts.map(post => ({ ...post, id: post.post_id }));
  const historyInput = priorPosts.map(post => ({ ...post, id: post.post_id || post.id }));
  const filtering = await filter.review(filterInput, { priorPosts: historyInput });
  const ranked = [];
  const supportingSources = new Map();
  for (const decision of filtering.decisions) {
    if (!decision.duplicateOf) continue;
    const sources = supportingSources.get(decision.duplicateOf) || [];
    sources.push({
      source_type: decision.post.source_type || 'x',
      source_name: decision.post.source_name || decision.post.author_handle || '',
      author_handle: decision.post.author_handle || null,
      url: decision.post.url || null,
      posted_at: decision.post.posted_at || null
    });
    supportingSources.set(decision.duplicateOf, sources);
  }

  for (const approved of filtering.approvedPosts) {
    const rankingInput = await rankingJudgmentProvider(approved, approved.filtering);
    const score = scorePost(rankingInput);
    ranked.push({
      post: { ...approved, supporting_sources: supportingSources.get(approved.post_id) || [] },
      filter: approved.filtering,
      rank: { ratings: rankingInput.ratings, ...score }
    });
  }

  const approvedForExport = ranked.filter(item => item.rank.finalScore >= minimumExportScore);
  const belowThreshold = ranked.filter(item => item.rank.finalScore < minimumExportScore);
  const exportResult = await exporter.exportApproved(approvedForExport, { runId });

  return {
    schema_version: 1,
    run_id: runId,
    filtering,
    ranked,
    approved_for_export: approvedForExport,
    below_rank_threshold: belowThreshold,
    export: exportResult,
    stats: {
      collected: posts.length,
      filter_approved: filtering.stats.approved,
      filter_rejected: filtering.stats.rejected,
      exported: approvedForExport.length,
      below_rank_threshold: belowThreshold.length
    }
  };
}
