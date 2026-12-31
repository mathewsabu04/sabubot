/**
 * Which trades could still open today, on paper or with real money. TA asks this before each 5-minute
 * check (Mathew's call, 2026-12-30), so a run with nothing left to open ends before it costs anything.
 */
import { join } from 'node:path';
import { readJson } from '../storage/json-files.mjs';
import { easternDate } from '../swing/robinhood-raw.mjs';
import { entryTimeProblem } from './action-market.mjs';
import { STRATEGIES, isPaperOnly, rulesFor, validateConfig } from './action-rules.mjs';
import { readBlocked, readTrades } from './action-trades.mjs';
import { answerFor, readDailyResult } from './daily-result.mjs';
import { readRealState, realCanStillOpen } from './real-orders.mjs';
import { REAL_CHECKS } from './tracker.mjs';

const NAMES = { put_spread: 'putSpread', condor: 'condor' };

/** [{ strategy: 'putSpread' | 'condor', symbol }], put spreads first because they get the weekly room first.
 * Paper-only tickers come last, so in one check they never take room from a ticker that can use real money. */
export async function stillToOpen({ root, now = Date.now() }) {
  const config = validateConfig(await readJson(join(root, 'config/condor.json')));
  const strategies = STRATEGIES.filter(strategy => !entryTimeProblem(config, strategy, now)).sort((a, b) => (b === 'put_spread') - (a === 'put_spread'));
  if (!strategies.length) return [];
  const date = easternDate(now);
  const [research, trades, blocked, real] = await Promise.all([readDailyResult({ root, check: 'research', now }), readTrades(root), readBlocked(root), readRealState(root, now)]);
  const used = [...trades, ...blocked].filter(trade => trade.date === date);
  const paper = (strategy, symbol) => rulesFor(config, strategy).variants.some(variant =>
    !used.some(trade => trade.strategy === strategy && trade.symbol === symbol && trade.variant === variant.id));
  return strategies.flatMap(strategy => config.symbols
    .filter(symbol => answerFor(research, NAMES[strategy], symbol).decision === 'GO')
    .filter(symbol => paper(strategy, symbol) || (REAL_CHECKS && realCanStillOpen({ state: real, config, strategy, symbol, now })))
    .map(symbol => ({ strategy: NAMES[strategy], symbol })))
    .sort((a, b) => isPaperOnly(config, a.symbol) - isPaperOnly(config, b.symbol));
}
