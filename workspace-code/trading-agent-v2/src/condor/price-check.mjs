/**
 * The Tracker's check of one open trade, a condor or a put credit spread: has an exit hit, and what should be written down as a
 * warning. Pure functions with no files, no clock, and no schedule, so the same check runs from a
 * Grok Bot routine today and could run from an always-on server later. The exit rule itself is
 * Action's exitSignal, so the two agents can't disagree. Prices are per share.
 */
import { emaSeries } from '../swing/chart-math.mjs';
import { exitSignal } from './action-rules.mjs';

const BAR_MS = 5 * 60_000;

/** How far the price is from each sold strike, in percent of the price. Negative means past it. A put spread has no call side. */
export function strikeDistance({ legs, spot }) {
  if (!Number.isFinite(spot)) return null;
  const percent = value => Number((value / spot * 100).toFixed(2));
  return { put: percent(spot - legs.shortPut.strike), ...(legs.shortCall ? { call: percent(legs.shortCall.strike - spot) } : {}) };
}

/** Warnings that are true right now. They are logged and never close a trade (Mathew's plan). */
export function priceWarnings({ distance, spot, trade, nearPercent }) {
  if (!distance) return [];
  const found = [];
  for (const side of Object.keys(distance)) {
    if (distance[side] <= 0) found.push(`PAST_SOLD_${side.toUpperCase()}`);
    else if (distance[side] <= nearPercent) found.push(`NEAR_SOLD_${side.toUpperCase()}`);
  }
  if (Number.isFinite(trade.support) && spot < trade.support) found.push('SUPPORT_BROKEN');
  // Going up is what a put spread wants, so only a condor cares about resistance.
  if ('call' in distance && Number.isFinite(trade.resistance) && spot > trade.resistance) found.push('RESISTANCE_BROKEN');
  return found;
}

/**
 * Every 9/20 EMA crossover on finished 5-minute bars that ended after `since`. `bars` is
 * [{ start (ms), close }], oldest first, and must reach back before today so the 20 EMA has a start.
 */
export function emaCrossovers({ bars, since, now }) {
  const done = bars.filter(bar => bar.start + BAR_MS <= now);
  const closes = done.map(bar => bar.close);
  const fast = emaSeries(closes, 9);
  const slow = emaSeries(closes, 20);
  const found = [];
  let side = 0;
  done.forEach((bar, i) => {
    const next = slow[i] === null ? 0 : Math.sign(fast[i] - slow[i]);
    if (!next) return;
    const at = bar.start + BAR_MS;
    if (side && next !== side && at > since) found.push({ code: next > 0 ? 'EMA_CROSS_UP' : 'EMA_CROSS_DOWN', at: new Date(at).toISOString() });
    side = next;
  });
  return found;
}

/** One check of one open trade. `config` is Action's config/condor.json; `settings` is the Tracker's. */
export function checkTrade({ trade, options, quote, config, settings, now }) {
  const signal = exitSignal({ trade, options, quote, config, now });
  const priced = signal.action !== 'NOT_CHECKED';
  const spot = signal.price ?? null;
  const distance = strikeDistance({ legs: trade.legs, spot });
  const warnings = priceWarnings({ distance, spot, trade, nearPercent: settings.nearStrikePercent });
  // The time exit doesn't need a price: at its closeBy time the trade has to close either way.
  const exit = signal.action === 'CLOSE' ? signal.reasons[0].code : signal.timeUp ? 'TIME' : null;
  return {
    tradeId: trade.id, symbol: trade.symbol, spot, distance,
    mark: priced ? signal.mid : null, natural: priced ? signal.buyback : null, profitNow: priced ? signal.profitNow : null,
    ...(priced ? {} : { problem: signal.reasons[0].text }),
    warnings, exit,
    // Close to losing, or not priced: worth another look before the next scheduled run.
    closeWatch: !exit && (!priced || signal.mid >= trade.stop * settings.closeWatchStopShare || warnings.some(code => code.includes('_SOLD_')))
  };
}
