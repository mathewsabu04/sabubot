import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson } from '../storage/json-files.mjs';
import { runTime } from '../swing/health.mjs';
import { NEWS_WINDOW_DAYS } from '../swing/jev-requests.mjs';
import { researchResultToAnalysisItems } from './input.mjs';

/**
 * The posts one Research run hands to Trading Analysis: its own approved posts, plus those of
 * earlier live runs that no finished analysis has used yet. A news-only run (such as one at 2 PM)
 * moves the watermarks past its posts without handing them on, so without this the next run's
 * picks would never see them (Mathew's decision, 2026-12-28).
 */

const DAY = 86_400_000;

async function list(path) {
  try {
    return (await readdir(path)).sort();
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

/** Research runs that finished analyses used, leaving out analyses of `runId` itself so it can be analyzed again. */
async function analyzedRuns(root, runId) {
  const analysisDir = join(root, 'outputs/analysis-runs');
  const used = new Set();
  for (const id of await list(analysisDir)) {
    const source = (await readJson(join(analysisDir, id, 'analysis-report.json'), null))?.source;
    if (!source?.run_id || source.run_id === runId) continue;
    for (const run of [source.run_id, ...(source.carried_runs ?? []).map(item => item.run_id)]) used.add(run);
  }
  return used;
}

/**
 * Earlier runs count only when they finished live (`live` in final-result.json), so a test run is
 * never carried and never uses up another run's posts. They go back at most as far as Jev's news
 * window. When two runs hold the same post, the newer copy is kept.
 */
export async function researchPosts({ root, runId }) {
  const runsDir = join(root, 'outputs/runs');
  const result = await readJson(join(runsDir, runId, 'final-result.json'), null);
  if (!result) throw new Error(`Finalized research run not found: ${runId}`);
  if (result.run_id !== runId) throw new Error('Research run ID mismatch');
  const items = researchResultToAnalysisItems(result);
  const carried = [];
  if (result.live !== true) return { items, carried };

  const used = await analyzedRuns(root, runId);
  const oldest = runTime(runId) - NEWS_WINDOW_DAYS * DAY;
  const seen = new Set(items.flatMap(item => [item.post_id, item.url]));
  for (const id of (await list(runsDir)).reverse()) {
    if (!(id < runId) || !(runTime(id) >= oldest) || used.has(id)) continue;
    const earlier = await readJson(join(runsDir, id, 'final-result.json'), null);
    if (earlier?.live !== true) continue;
    const fresh = researchResultToAnalysisItems(earlier).filter(item => !seen.has(item.post_id) && !seen.has(item.url));
    for (const item of fresh) seen.add(item.post_id).add(item.url);
    items.push(...fresh);
    carried.push({ run_id: id, posts: fresh.length });
  }
  return { items, carried };
}
