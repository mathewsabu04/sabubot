/**
 * Builds Jev Label's requests and labels file in code, so the agent no longer reads and
 * copies every post by hand. The request format, the 14-day news window, the question
 * wording, the 0.6 close-call rule, and the confirmed-news rule are the ones in
 * grok-bot/jev.md; this only moves the copying into code. Jev Label still sends each request and saves each response.
 */
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../storage/json-files.mjs';
import { JEV_GATE, confirmingNews } from './jev.mjs';
import { HOLDING_PERIOD } from './plans.mjs';
import { LABEL_QUESTION } from './tracker.mjs';
import { verifiedChartRead } from './chart.mjs';

const DAY = 86_400_000;
export const NEWS_WINDOW_DAYS = 14;
/** How many of Jev's strongest BUY or SELL labels get a spread. */
export const TOP_PICKS = 3;
const LABELS = ['BUY', 'SELL', 'NO_ACTION'];

async function list(path) {
  try {
    return (await readdir(path)).sort();
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

export const jevQuestions = () => ({ label: LABEL_QUESTION });

/**
 * Signals from this run and every earlier run whose posts fall in the 14 days before this
 * run's collected_at, deduplicated by URL (the newest run's copy and note win).
 */
async function windowSignals(root, runId, asOf) {
  const runsDir = join(root, 'outputs/analysis-runs');
  const until = Date.parse(asOf);
  const since = until - NEWS_WINDOW_DAYS * DAY;
  const byUrl = new Map();
  for (const id of await list(runsDir)) {
    if (runId && id > runId) continue;
    const input = await readJson(join(runsDir, id, 'input.json'));
    const signals = await readJson(join(runsDir, id, 'signal-results.json'));
    if (!input || !Array.isArray(signals?.signals) || !(Date.parse(input.collected_at) <= until)) continue;
    for (const signal of signals.signals) {
      const post = signal.post ?? {};
      const at = Date.parse(post.published_at);
      if (!post.url || !post.text || !(at >= since && at <= until)) continue;
      byUrl.set(post.url, signal);
    }
  }
  return [...byUrl.values()].sort((a, b) => a.post.published_at.localeCompare(b.post.published_at));
}

const forTicker = (signals, ticker) => signals.flatMap(signal => {
  const impact = (signal.stockImpacts ?? []).find(item => item.ticker === ticker);
  return impact ? [{ signal, impact }] : [];
});
const postOf = ({ signal }) => ({ source: signal.post.source_name || signal.post.author_handle,
  publishedAt: signal.post.published_at, url: signal.post.url, text: signal.post.text });
const noteOf = ({ signal, impact }) => ({ url: signal.post.url, whatHappened: signal.whatHappened, impact });

/** One ticker's approved posts and signal notes from the 14 days before `asOf`, across all analysis runs. */
export async function tickerNews({ root, ticker, asOf }) {
  const mine = forTicker(await windowSignals(root, null, asOf), ticker);
  return { approvedPosts: mine.map(postOf), signalNotes: mine.map(noteOf) };
}

/** One Jev request per ticker in the run's report, written to jev/<TICKER>-request.json. */
export async function buildJevRequests({ root, runId, model }) {
  if (!model || /-latest$/.test(model)) throw new Error('Set TYPESAFE_MODEL in .env to a pinned Jev model, never -latest');
  const runDir = join(root, 'outputs/analysis-runs', runId);
  const report = await readJson(join(runDir, 'analysis-report.json'));
  const input = await readJson(join(runDir, 'input.json'));
  if (!report || report.run_id !== runId) throw new Error('Analysis report not found or run ID mismatch');
  if (!input?.collected_at) throw new Error('Analysis input.json with collected_at not found');
  if (await readJson(join(runDir, 'jev/labels.json'))) throw new Error('This run already has Jev labels');
  const signals = await windowSignals(root, runId, input.collected_at);
  const written = [];
  for (const summary of report.summaries ?? []) {
    const ticker = summary.ticker;
    const mine = forTicker(signals, ticker);
    // A chart read goes to Jev only if its numbers still match their Robinhood replies.
    const saved = await readJson(join(runDir, 'chart-reads', `${ticker}.json`));
    const chart = saved && await verifiedChartRead({ root, read: saved, ticker }).catch(error => {
      throw new Error(`${ticker}: ${error.message}. To send "no chart data" instead, delete chart-reads/${ticker}.json`);
    });
    const request = {
      model,
      state: {
        ticker,
        company: summary.company ?? ticker,
        asOf: input.collected_at,
        holdingPeriod: `swing trade held about ${HOLDING_PERIOD}`,
        approvedPosts: mine.map(postOf),
        signalNotes: mine.map(noteOf),
        chartRead: chart ?? 'no chart data'
      },
      questions: jevQuestions()
    };
    await writeJsonAtomic(join(runDir, 'jev', `${ticker}-request.json`), request);
    written.push({ ticker, posts: mine.length, chartRead: chart ? 'present' : 'missing',
      file: `outputs/analysis-runs/${runId}/jev/${ticker}-request.json` });
  }
  return { analysisRunId: runId, model, requests: written };
}

/**
 * Reads every jev/<TICKER>-response.json, applies the 0.6 close-call rule and the confirmed-news
 * rule, and writes labels.json. A missing or malformed response stops the whole run; no label is
 * guessed. Running it again keeps the time the labels were first saved, so scores start there.
 */
export async function buildJevLabels({ root, runId, now = Date.now() }) {
  const runDir = join(root, 'outputs/analysis-runs', runId);
  const report = await readJson(join(runDir, 'analysis-report.json'));
  if (!report || report.run_id !== runId) throw new Error('Analysis report not found or run ID mismatch');
  const earlier = await readJson(join(runDir, 'jev/labels.json'));
  const labels = [];
  let model = null;
  for (const { ticker } of report.summaries ?? []) {
    const request = await readJson(join(runDir, 'jev', `${ticker}-request.json`));
    const response = await readJson(join(runDir, 'jev', `${ticker}-response.json`));
    if (!request) throw new Error(`${ticker}: request missing; run jev-request first`);
    if (JSON.stringify(request.questions) !== JSON.stringify(jevQuestions())) throw new Error(`${ticker}: request questions differ from the fixed wording`);
    const answer = response?.answers?.label;
    if (answer?.type !== 'choice' || !LABELS.includes(answer.choice) || !LABELS.every(key => Number.isFinite(answer.probabilities?.[key]))) {
      throw new Error(`${ticker}: Jev response missing or malformed; stop the run and report the exact error`);
    }
    model ??= response.model ?? request.model;
    const top = Math.max(...LABELS.map(key => answer.probabilities[key]));
    const closeCall = top < JEV_GATE;
    const posts = request.state.approvedPosts ?? [];
    const confirmedNews = confirmingNews(request.state.signalNotes, answer.choice);
    const unconfirmed = !closeCall && answer.choice !== 'NO_ACTION' && !confirmedNews.length;
    labels.push({
      ticker, jevChoice: answer.choice, probabilities: answer.probabilities, closeCall,
      unconfirmed, confirmedNews, finalLabel: closeCall || unconfirmed ? 'NO_ACTION' : answer.choice,
      chartRead: request.state.chartRead === 'no chart data' ? 'missing' : 'present',
      postsUsed: posts.length, oldestPostAt: posts.map(post => post.publishedAt).sort()[0] ?? null
    });
  }
  const result = { analysisRunId: runId, labeledAt: earlier ? earlier.labeledAt ?? null : new Date(now).toISOString(),
    model, closeCallLine: JEV_GATE, holdingPeriod: HOLDING_PERIOD,
    newsWindowDays: NEWS_WINDOW_DAYS, labels };
  result.topPicks = topPicks(result);
  await writeJsonAtomic(join(runDir, 'jev/labels.json'), result);
  return result;
}

/**
 * Jev's top picks for a run, best first: the three BUY or SELL tickers (past the close-call
 * line, with confirmed news behind them) with the highest probability for their label. Fewer than three are returned as they
 * are, never filled with a NO_ACTION; a tie for third place is kept, so Mathew picks.
 */
export function topPicks(labels) {
  const eligible = (labels?.labels ?? [])
    .filter(entry => (entry.finalLabel === 'BUY' || entry.finalLabel === 'SELL') && entry.closeCall !== true && entry.confirmedNews?.length)
    .map(entry => ({ ticker: entry.ticker, label: entry.finalLabel, probability: Number(entry.probabilities?.[entry.finalLabel]) }))
    .filter(entry => Number.isFinite(entry.probability))
    .sort((a, b) => b.probability - a.probability);
  const cutoff = eligible[TOP_PICKS - 1]?.probability ?? -Infinity;
  return eligible.filter(entry => entry.probability >= cutoff);
}
