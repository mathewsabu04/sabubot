/**
 * Builds Jev Label's requests and labels file in code, so the agent no longer reads and
 * copies every post by hand. The request format, the 14-day news window, the question
 * wording, the 0.6 close-call rule, the confirmed-news rule, and the new-news rule are the ones in
 * grok-bot/jev.md; this only moves the copying into code. Jev Label still sends each request and saves each response.
 *
 * New news starts a trade; older posts only make Jev more or less sure (Mathew's decision,
 * 2026-12-28). So a ticker with both is asked about twice, with all 14 days and with the new posts
 * alone. The first answer is the label. The second only shows what the older posts added.
 */
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../storage/json-files.mjs';
import { JEV_GATE, NEW_NEWS_DAYS, labelBacking, newNewsSince, newsAge } from './jev.mjs';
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

/**
 * The label question for a new trade. Reviews of open trades keep LABEL_QUESTION as it is: the news
 * behind a held trade is usually older, and that alone is no reason to sell. Jev reads dates as
 * text and can't work out how old a post is, so code marks each one `new` or `older`.
 */
const NEW_TRADE_QUESTION = {
  ...LABEL_QUESTION,
  instructions: `Based on \`approvedPosts\`, \`signalNotes\` and \`chartRead\`, which label fits this stock for a new swing trade held about ${HOLDING_PERIOD} (\`holdingPeriod\`)? The \`age\` of each post is \`new\` or \`older\`. The stock price has already had at least ${NEW_NEWS_DAYS} full trading days to react to an \`older\` post, so give it less weight than a \`new\` one. Use \`older\` posts to judge how strong the label is: different news pointing the same way as the \`new\` posts makes it stronger, and news pointing the other way makes it weaker. Treat posts about the same event as one piece of news. Judge the chart on the daily and weekly trend and the swing lean. 1-hour and 2-hour moves are short-term timing detail and are not on their own a reason to change the label.`
};

export const jevQuestions = () => ({ label: NEW_TRADE_QUESTION });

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

/**
 * The Jev requests for each ticker in the run's report: jev/<TICKER>-request.json with all 14 days
 * of posts and, when the ticker has both new and older ones, jev/<TICKER>-new-request.json with the
 * new posts alone.
 */
export async function buildJevRequests({ root, runId, model }) {
  if (!model || /-latest$/.test(model)) throw new Error('Set TYPESAFE_MODEL in .env to a pinned Jev model, never -latest');
  const runDir = join(root, 'outputs/analysis-runs', runId);
  const report = await readJson(join(runDir, 'analysis-report.json'));
  const input = await readJson(join(runDir, 'input.json'));
  if (!report || report.run_id !== runId) throw new Error('Analysis report not found or run ID mismatch');
  if (!input?.collected_at) throw new Error('Analysis input.json with collected_at not found');
  if (await readJson(join(runDir, 'jev/labels.json'))) throw new Error('This run already has Jev labels');
  const signals = await windowSignals(root, runId, input.collected_at);
  const collectedAt = Date.parse(input.collected_at);
  const aged = item => ({ age: newsAge(item.signal.post.published_at, collectedAt), item });
  const written = [];
  for (const summary of report.summaries ?? []) {
    const ticker = summary.ticker;
    const mine = forTicker(signals, ticker).map(aged);
    // A chart read goes to Jev only if its numbers still match their Robinhood replies.
    const saved = await readJson(join(runDir, 'chart-reads', `${ticker}.json`));
    const chart = saved && await verifiedChartRead({ root, read: saved, ticker }).catch(error => {
      throw new Error(`${ticker}: ${error.message}. To send "no chart data" instead, delete chart-reads/${ticker}.json`);
    });
    const save = async (name, posts, asks) => {
      await writeJsonAtomic(join(runDir, 'jev', `${name}-request.json`), {
        model,
        state: {
          ticker,
          company: summary.company ?? ticker,
          asOf: input.collected_at,
          holdingPeriod: `swing trade held about ${HOLDING_PERIOD}`,
          approvedPosts: posts.map(({ age, item }) => ({ age, ...postOf(item) })),
          signalNotes: posts.map(({ age, item }) => ({ age, ...noteOf(item) })),
          chartRead: chart ?? 'no chart data'
        },
        questions: jevQuestions()
      });
      const folder = `outputs/analysis-runs/${runId}/jev`;
      written.push({ ticker, asks, posts: posts.length, chartRead: chart ? 'present' : 'missing',
        file: `${folder}/${name}-request.json`, saveAs: `${folder}/${name}-response.json` });
    };
    await save(ticker, mine, 'all posts');
    const fresh = mine.filter(({ age }) => age === 'new');
    // If the requests are built again, an answer to the earlier copy must not be read as this one's.
    for (const kind of ['request', 'response']) await rm(join(runDir, 'jev', `${ticker}-new-${kind}.json`), { force: true });
    if (fresh.length && fresh.length < mine.length) await save(`${ticker}-new`, fresh, 'new posts only');
  }
  return { analysisRunId: runId, model, requests: written };
}

/** Jev's label answer when it is complete, or null. */
function labelAnswer(response) {
  const answer = response?.answers?.label;
  return answer?.type === 'choice' && LABELS.includes(answer.choice) && LABELS.every(key => Number.isFinite(answer.probabilities?.[key]))
    ? answer : null;
}

const percent = probability => `${Math.round(probability * 100)}%`;
const countPosts = (count, kind) => `${count} ${kind} post${count === 1 ? '' : 's'}`;

/**
 * What the older posts did to Jev's answer, as a sentence to show Mathew. It follows one side: the
 * label Jev chose with all posts, else the one it chose on the new posts alone, else the likelier
 * of BUY and SELL. Information only: nothing is labeled, ranked, or traded on it.
 */
function convictionOf({ answer, alone, newPosts, olderPosts }) {
  const base = { newPosts, olderPosts, newPostsOnly: alone?.probabilities ?? null };
  if (!newPosts) return { ...base, line: olderPosts ? `No new posts, only ${countPosts(olderPosts, 'older')}.` : 'No posts.' };
  if (!olderPosts) return { ...base, line: `${countPosts(newPosts, 'new')}, nothing older to add.` };
  if (!alone) {
    return { ...base, line: `${countPosts(newPosts, 'new')} and ${olderPosts} older. Jev's answer on the new posts alone is missing, so what the older ones added is unknown.` };
  }
  const side = [answer.choice, alone.choice].find(choice => choice !== 'NO_ACTION')
    ?? (answer.probabilities.SELL > answer.probabilities.BUY ? 'SELL' : 'BUY');
  const [before, after] = [percent(alone.probabilities[side]), percent(answer.probabilities[side])];
  const change = after === before ? 'did not change it'
    : `${answer.probabilities[side] > alone.probabilities[side] ? 'raised' : 'lowered'} it to ${after}`;
  return { ...base, side, line: `${side} ${before} on the ${countPosts(newPosts, 'new')} alone; the ${countPosts(olderPosts, 'older')} ${change}.` };
}

/**
 * Reads every jev/<TICKER>-response.json, applies the 0.6 close-call rule, the confirmed-news rule
 * and the new-news rule, and writes labels.json. A missing or malformed response stops the whole
 * run; no label is guessed. The answer on the new posts alone changes no label, so when that one is
 * missing the run goes on and `problems` names it. News is new or older as of when the labels are
 * first saved. Running it again keeps that time, so the labels don't change and scores start there.
 */
export async function buildJevLabels({ root, runId, now = Date.now() }) {
  const runDir = join(root, 'outputs/analysis-runs', runId);
  const report = await readJson(join(runDir, 'analysis-report.json'));
  if (!report || report.run_id !== runId) throw new Error('Analysis report not found or run ID mismatch');
  const earlier = await readJson(join(runDir, 'jev/labels.json'));
  const labeledAt = earlier?.labeledAt ?? new Date(now).toISOString();
  const at = Date.parse(labeledAt);
  const labels = [];
  const problems = [];
  let model = null;
  for (const { ticker } of report.summaries ?? []) {
    const request = await readJson(join(runDir, 'jev', `${ticker}-request.json`));
    const response = await readJson(join(runDir, 'jev', `${ticker}-response.json`));
    if (!request) throw new Error(`${ticker}: request missing; run jev-request first`);
    if (JSON.stringify(request.questions) !== JSON.stringify(jevQuestions())) throw new Error(`${ticker}: request questions differ from the fixed wording`);
    const answer = labelAnswer(response);
    if (!answer) throw new Error(`${ticker}: Jev response missing or malformed; stop the run and report the exact error`);
    model ??= response.model ?? request.model;
    const top = Math.max(...LABELS.map(key => answer.probabilities[key]));
    const closeCall = top < JEV_GATE;
    const posts = request.state.approvedPosts ?? [];
    const { confirmedNews, newConfirmedNews } = labelBacking({ request, label: answer.choice, at });
    const wantsTrade = !closeCall && answer.choice !== 'NO_ACTION';
    const unconfirmed = wantsTrade && !confirmedNews.length;
    const oldNewsOnly = wantsTrade && confirmedNews.length > 0 && !newConfirmedNews.length;
    const asked = await readJson(join(runDir, 'jev', `${ticker}-new-request.json`));
    const alone = asked && labelAnswer(await readJson(join(runDir, 'jev', `${ticker}-new-response.json`)));
    if (asked && !alone) problems.push(`${ticker}: Jev's answer on the new posts alone is missing or malformed; its label is not affected`);
    const newPosts = posts.filter(post => post.age === 'new').length;
    labels.push({
      ticker, jevChoice: answer.choice, probabilities: answer.probabilities, closeCall,
      unconfirmed, oldNewsOnly, confirmedNews, newConfirmedNews,
      finalLabel: closeCall || unconfirmed || oldNewsOnly ? 'NO_ACTION' : answer.choice,
      conviction: convictionOf({ answer, alone, newPosts, olderPosts: posts.length - newPosts }),
      chartRead: request.state.chartRead === 'no chart data' ? 'missing' : 'present',
      postsUsed: posts.length, oldestPostAt: posts.map(post => post.publishedAt).sort()[0] ?? null
    });
  }
  const result = { analysisRunId: runId, labeledAt, model, closeCallLine: JEV_GATE, holdingPeriod: HOLDING_PERIOD,
    newsWindowDays: NEWS_WINDOW_DAYS, newNewsSince: newNewsSince(at), labels, problems };
  result.topPicks = topPicks(result);
  await writeJsonAtomic(join(runDir, 'jev/labels.json'), result);
  return result;
}

/**
 * Jev's top picks for a run, best first: the three BUY or SELL tickers (past the close-call
 * line, with new confirmed news behind them) with the highest probability for their label. Fewer than three are returned as they
 * are, never filled with a NO_ACTION; a tie for third place is kept, so Mathew picks.
 */
export function topPicks(labels) {
  const eligible = (labels?.labels ?? [])
    .filter(entry => (entry.finalLabel === 'BUY' || entry.finalLabel === 'SELL') && entry.closeCall !== true && entry.newConfirmedNews?.length)
    .map(entry => ({ ticker: entry.ticker, label: entry.finalLabel, probability: Number(entry.probabilities?.[entry.finalLabel]) }))
    .filter(entry => Number.isFinite(entry.probability))
    .sort((a, b) => b.probability - a.probability);
  const cutoff = eligible[TOP_PICKS - 1]?.probability ?? -Infinity;
  return eligible.filter(entry => entry.probability >= cutoff);
}
