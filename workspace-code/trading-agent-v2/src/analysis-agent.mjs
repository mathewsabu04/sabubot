import { normalizeAnalysisItems } from './analysis/input.mjs';
import { createSignalSubagent } from './analysis/signal.mjs';
import { createSummarySubagent } from './analysis/summary.mjs';

export async function runAnalysisAgent({
  runId,
  items,
  signalJudgmentProvider,
  summaryJudgmentProvider
}) {
  if (!runId) throw new Error('runId is required');
  const normalizedItems = normalizeAnalysisItems(items);
  const signalResult = await createSignalSubagent({
    judgmentProvider: signalJudgmentProvider
  }).analyze(normalizedItems);
  const summaryResult = await createSummarySubagent({
    judgmentProvider: summaryJudgmentProvider
  }).summarize(signalResult);
  return {
    schema_version: 1,
    run_id: runId,
    signals: signalResult,
    summaries: summaryResult.summaries,
    markdown: summaryResult.markdown,
    stats: {
      input_items: normalizedItems.length,
      stock_impacts: signalResult.stats.stockImpacts,
      tickers_summarized: summaryResult.stats.tickersSummarized,
      buy: summaryResult.stats.buy,
      sell: summaryResult.stats.sell,
      no_action: summaryResult.stats.noAction
    }
  };
}
