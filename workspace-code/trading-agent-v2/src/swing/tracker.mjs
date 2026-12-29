/**
 * Tracker rules for open debit spreads: the 40% stop, the 50% take profit, the -60% hard
 * floor, the one-hold-per-trade stop review and the recovery math behind it, and the review that
 * may hold a trade past +50% when there is a lot of time left. Gains and losses
 * are measured from the net entry fill to the spread's mark (the midpoint of its net bid and
 * ask, as Robinhood shows it), because a spread's natural bid sits well below its value.
 *
 * Everything here is read-only. It decides HOLD or SELL from saved evidence; it never
 * creates tickets or orders. Jev answers the judgment questions (label and new bad news),
 * TA Agent supplies the chart read, and this code holds the truth table that combines them.
 */

import { HOLDING_PERIOD, dateOnly, spreadQuote } from './plans.mjs';
import { keyLevel } from './chart-math.mjs';

const DAY = 86_400_000;
const QUOTE_AGE = 30 * 60_000;
export const REVIEW_AGE = 24 * 3_600_000;
const RISK_FREE_RATE = 0.04;

export const STOP_LOSS_PCT = -40;
export const TAKE_PROFIT_PCT = 50;
export const HARD_FLOOR_PCT = -60;
// "A lot of time left" at +50%: at least this many days to the planned exit date, which is itself
// at least 7 days before expiration (Mathew's decision, 2026-12-24). With less, it takes profit.
export const TAKE_PROFIT_REVIEW_DAYS = 7;
export const JEV_GATE = 0.6;
export const BAD_NEWS_MAX = 0.3;

const round = (value, places = 2) => Number.isFinite(value) ? Number(value.toFixed(places)) : null;
const days = (from, to) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY;
const quoteTime = value => !Number.isFinite(value) || value <= 0 ? NaN : value < 1e12 ? value * 1000 : value;

/** The option's bid (what one contract would sell for) if the quote is fresh, else null. */
export function freshOptionQuote(quote, now) {
  const asOf = Math.min(quoteTime(quote?.bid_date), quoteTime(quote?.ask_date));
  if (!Number.isFinite(asOf) || now - asOf > QUOTE_AGE || asOf > now + 60_000) return null;
  if (!Number.isFinite(quote.bid) || !Number.isFinite(quote.ask) || quote.bid < 0 || quote.ask < quote.bid) return null;
  return { bid: quote.bid, ask: quote.ask, mid: (quote.bid + quote.ask) / 2, asOf: new Date(asOf).toISOString() };
}

/** Both legs' fresh quotes and the spread's net bid, ask, and mark, or null if either leg is stale. */
export function freshSpreadQuote(quotes, plan, now) {
  const long = freshOptionQuote(quotes.find(quote => quote.symbol === plan.legs.long.contract), now);
  const short = freshOptionQuote(quotes.find(quote => quote.symbol === plan.legs.short.contract), now);
  if (!long || !short) return null;
  return { long, short, ...spreadQuote(long, short), asOf: [long.asOf, short.asOf].sort()[0] };
}

/** Gain or loss on the spread, from the net entry fill to its current mark, as a percent. */
export const pnlPct = (entry, mark) => Number.isFinite(entry) && entry > 0 && Number.isFinite(mark)
  ? round((Math.max(0, mark) / entry - 1) * 100, 1) : null;

/** Which of the stop, floor, and target rules the current gain or loss trips. */
export function priceReasons(pct, { held = false } = {}) {
  if (pct === null) return [];
  if (pct >= TAKE_PROFIT_PCT) return ['TAKE_PROFIT'];
  if (pct <= HARD_FLOOR_PCT) return ['HARD_FLOOR'];
  if (pct <= STOP_LOSS_PCT && !held) return ['STOP_LOSS'];
  return [];
}

// Standard normal CDF (Abramowitz and Stegun 7.1.26, error under 1.5e-7).
function normCdf(x) {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = 1 - poly * Math.exp(-(x * x) / 2);
  return x >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

/** Black-Scholes value of one share's worth of a European option (an estimate for U.S. options). */
export function optionValue({ type, spot, strike, years, vol, rate = RISK_FREE_RATE }) {
  if (years <= 0 || vol <= 0) return Math.max(0, type === 'call' ? spot - strike : strike - spot);
  const d1 = (Math.log(spot / strike) + (rate + vol * vol / 2) * years) / (vol * Math.sqrt(years));
  const d2 = d1 - vol * Math.sqrt(years);
  const discount = strike * Math.exp(-rate * years);
  return type === 'call'
    ? spot * normCdf(d1) - discount * normCdf(d2)
    : discount * normCdf(-d2) - spot * normCdf(-d1);
}

function bisect(f, low, high, steps = 100) {
  let fLow = f(low);
  if (fLow * f(high) > 0) return null;
  for (let i = 0; i < steps; i += 1) {
    const mid = (low + high) / 2;
    const fMid = f(mid);
    if (fLow * fMid <= 0) high = mid;
    else { low = mid; fLow = fMid; }
  }
  return (low + high) / 2;
}

/** Volatility that makes the model value match the option's current mid price. */
export function impliedVol({ type, spot, strike, years, price }) {
  if (!(price > 0) || !(years > 0)) return null;
  return bisect(vol => optionValue({ type, spot, strike, years, vol }) - price, 0.01, 5);
}

/**
 * Recovery math for a stop review: how far the stock must move by the planned exit date for
 * the spread (long leg minus short leg, each priced at its own implied volatility) to be worth
 * its entry price again, compared with one standard deviation of the stock's expected move over
 * that time (from the long leg's implied volatility).
 */
export function recoveryCheck({ plan, entry, spot, mids, today }) {
  const toExit = days(today, plan.exitDate);
  const nowYears = days(today, plan.expiration) / 365;
  const exitYears = days(plan.exitDate, plan.expiration) / 365;
  const base = { daysToExit: toExit, entry, spot, mark: round(mids?.long - mids?.short, 3) };
  if (!(toExit > 0) || !(spot > 0)) return { ...base, passes: false, reason: 'No time left before the planned exit date' };
  const strikes = { long: plan.legs.long.strike, short: plan.legs.short.strike };
  const vol = impliedVol({ type: plan.type, spot, strike: strikes.long, years: nowYears, price: mids?.long });
  if (vol === null) return { ...base, passes: false, reason: 'Implied volatility could not be worked out from the long leg\'s quote' };
  // A far short leg with a tiny price can fail to solve; it then shares the long leg's volatility.
  const shortVol = impliedVol({ type: plan.type, spot, strike: strikes.short, years: nowYears, price: mids?.short }) ?? vol;
  const value = price => optionValue({ type: plan.type, spot: price, strike: strikes.long, years: exitYears, vol }) -
    optionValue({ type: plan.type, spot: price, strike: strikes.short, years: exitYears, vol: shortVol });
  const target = bisect(price => value(price) - entry, spot * 0.2, spot * 5);
  if (target === null) return { ...base, impliedVol: round(vol, 3), passes: false, reason: 'No stock price within reach gets the spread back to its entry price' };
  const requiredMovePct = (target / spot - 1) * 100;
  const expectedMovePct = vol * Math.sqrt(toExit / 365) * 100;
  const needed = plan.type === 'call' ? requiredMovePct : -requiredMovePct;
  const passes = needed <= expectedMovePct;
  return {
    ...base, impliedVol: round(vol, 3), breakEvenStockPrice: round(target),
    requiredMovePct: round(requiredMovePct, 1), expectedMovePct: round(expectedMovePct, 1), passes,
    reason: passes
      ? `The stock needs a ${round(Math.abs(requiredMovePct), 1)}% move by ${plan.exitDate}; a typical move by then is about ${round(expectedMovePct, 1)}%`
      : `The stock needs a ${round(Math.abs(requiredMovePct), 1)}% move by ${plan.exitDate}, more than the typical ${round(expectedMovePct, 1)}% move by then`
  };
}

// ---- Jev questions for a stop review and a take-profit review. All wording lives here; both refuse a request that differs. ----

// A review asks this on today's news and chart: would this still be a new trade in the same
// direction? Jev Label asks new trades the same thing, plus how to weigh new and older posts
// (jev-requests.mjs), which a held trade is not judged on.
export const LABEL_QUESTION = {
  type: 'choice',
  instructions: `Based on \`approvedPosts\`, \`signalNotes\` and \`chartRead\`, which label fits this stock for a new swing trade held about ${HOLDING_PERIOD} (\`holdingPeriod\`)? Posts can be up to 14 days old; compare \`publishedAt\` with \`asOf\`. Judge the chart on the daily and weekly trend and the swing lean. 1-hour and 2-hour moves are short-term timing detail and are not on their own a reason to change the label.`,
  criteria: {
    BUY: "The approved posts report confirmed news that should help the company's business over the next few weeks, and the daily trend in the chart read is not clearly bearish.",
    SELL: "The approved posts report confirmed news that should hurt the company's business over the next few weeks, and the daily trend in the chart read is not clearly bullish.",
    NO_ACTION: 'The news is unconfirmed, mixed or minor, the news and the daily trend clearly point in opposite directions, or there is no chart data.'
  }
};

export function badNewsQuestion(type, field = 'approvedPosts') {
  const [effect, example] = type === 'call'
    ? ['hurt', 'a lost customer, a cut forecast, or a new export restriction']
    : ['help', 'a large new customer, a raised forecast, or a lifted restriction'];
  return {
    type: 'noul',
    instructions: `Does a post in \`${field}\` published after \`enteredAt\` report confirmed news that should ${effect} the company's business over the next few weeks?`,
    criteria: {
      true: `A post published after \`enteredAt\` reports confirmed news, such as ${example}, that should ${effect} the company's business over the next few weeks.`,
      false: `Every post published after \`enteredAt\` reports news that is unconfirmed, minor, or points the other way, or no post was published after \`enteredAt\`.`
    }
  };
}

export const reviewQuestions = type => ({ label: LABEL_QUESTION, newBadNews: badNewsQuestion(type) });

/** The Jev request shell for a stop or take-profit review. The CLI fills approvedPosts, signalNotes, and chartRead. */
export function reviewRequest({ plan, model, enteredAt, now }) {
  if (!model || /-latest$/.test(model)) throw new Error('Set TYPESAFE_MODEL in .env to a pinned Jev model, never -latest');
  return {
    model,
    state: {
      ticker: plan.ticker,
      asOf: new Date(now).toISOString(),
      holdingPeriod: `swing trade held about ${HOLDING_PERIOD}`,
      enteredAt,
      approvedPosts: [],
      signalNotes: [],
      chartRead: 'no chart data'
    },
    questions: reviewQuestions(plan.type)
  };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function jevCheck({ plan, request, response, now }) {
  if (!request || !response) return { passes: false, reason: 'Jev request or response file is missing' };
  if (request.state?.ticker !== plan.ticker) return { passes: false, reason: 'Jev request is for a different ticker' };
  if (!same(request.questions, reviewQuestions(plan.type))) {
    return { passes: false, reason: 'Jev request questions differ from the fixed review wording' };
  }
  const asOf = Date.parse(request.state?.asOf);
  if (!Number.isFinite(asOf) || now - asOf > REVIEW_AGE || asOf > now + 60_000) {
    return { passes: false, reason: 'Jev request is more than a day old' };
  }
  if (!Array.isArray(request.state?.approvedPosts) || !request.state.approvedPosts.length) {
    return { passes: false, reason: 'Jev request has no approved posts to judge' };
  }
  const label = response.answers?.label;
  const news = response.answers?.newBadNews;
  const probs = label?.probabilities;
  if (label?.type !== 'choice' || !['BUY', 'SELL', 'NO_ACTION'].every(key => Number.isFinite(probs?.[key])) ||
      news?.type !== 'noul' || !Number.isFinite(news.noul)) {
    return { passes: false, reason: 'Jev response is missing the label or the news answer' };
  }
  const top = Object.entries(probs).sort((a, b) => b[1] - a[1])[0];
  const finalLabel = top[1] >= JEV_GATE ? top[0] : 'NO_ACTION';
  const wanted = plan.type === 'call' ? 'BUY' : 'SELL';
  const labelPasses = finalLabel === wanted;
  const newsPasses = news.noul < BAD_NEWS_MAX;
  return {
    passes: labelPasses && newsPasses, finalLabel, wanted, probabilities: probs, newBadNews: news.noul,
    reason: [
      labelPasses ? `Jev still says ${wanted} (${probs[wanted]})` : `Jev says ${finalLabel}, not ${wanted}`,
      newsPasses ? `no new bad news (${news.noul})` : `new bad news is possible or likely (${news.noul})`
    ].join('; ')
  };
}

/**
 * The chart part of a review, from a chart read whose numbers code built and checked. The
 * read must have been made in the last day (`capturedAt`, the latest time in its Robinhood quote,
 * not `asOf`, which is the last regular-session trade and is Friday's close all weekend). The key
 * level is the nearest support below the read's last close for a bull call spread (resistance
 * above it for a bear put spread), checked against today's fresh stock price (`spot`, from the
 * review's snapshot): it holds unless that price is through it by more than 0.5%. The health
 * check instead sells only after three closes past the entry-day level.
 */
function chartCheck({ plan, chart, spot, now }) {
  if (!chart) return { passes: false, reason: 'Chart read file is missing' };
  if (chart.rejected) return { passes: false, reason: `Chart read failed its check against Robinhood's data: ${chart.rejected}` };
  const madeAt = Date.parse(chart.capturedAt);
  if (!Number.isFinite(madeAt) || now - madeAt > REVIEW_AGE || madeAt > now + 60_000) {
    return { passes: false, reason: 'Chart read was made more than a day ago' };
  }
  const wanted = plan.type === 'call' ? 'bullish' : 'bearish';
  const kind = plan.type === 'call' ? 'support' : 'resistance';
  const price = Number.isFinite(spot) ? spot : null;
  const key = keyLevel({ type: plan.type, support: chart.support ?? [], resistance: chart.resistance ?? [],
    reference: chart.priorClose, spot: price ?? NaN });
  const leanPasses = chart.lean === wanted;
  const levelPasses = key.level !== null && key.broken === false;
  const levelReason = levelPasses ? `the key ${kind} level ${key.level} holds at today's price ${price}`
    : price === null ? `no fresh stock price to check the key ${kind} level against`
      : key.level === null ? `the chart read has no ${kind} level to hold`
        : `today's price ${price} is more than 0.5% through the key ${kind} level ${key.level}`;
  return {
    passes: leanPasses && levelPasses, swingLean: chart.lean ?? null, keyLevel: key.level, keyLevelHolds: levelPasses,
    price, capturedAt: chart.capturedAt ?? null,
    reason: [leanPasses ? `TA swing lean is ${wanted}` : `TA swing lean is ${chart.lean ?? 'missing'}, not ${wanted}`, levelReason].join('; ')
  };
}

/**
 * The stop-review truth table. HOLD only when every check passes; any failure or missing
 * piece is SELL. The thesis check (three closes past the invalidation line) is already enforced
 * by the exit check, which never offers a review once the thesis is invalidated.
 */
export function decideStopReview({ plan, position, recovery, request, response, chart, now }) {
  const checks = {
    recovery,
    jev: jevCheck({ plan, request, response, now }),
    chart: chartCheck({ plan, chart, spot: position.spot, now })
  };
  const hold = Object.values(checks).every(check => check.passes === true);
  return {
    proposalId: plan.id, ticker: plan.ticker, strategy: plan.strategy, contracts: position.contracts, type: plan.type,
    decision: hold ? 'HOLD' : 'SELL', decidedAt: new Date(now).toISOString(),
    pnlPct: position.pnlPct, entry: position.entry, mark: position.mark, spot: position.spot,
    checks,
    note: hold
      ? `Held once. From now on this trade sells at ${HARD_FLOOR_PCT}%, three closes past the invalidation line, the exit date, near expiration, or a red health check; the ${STOP_LOSS_PCT}% stop no longer applies.`
      : 'Sell: send the close to Action Agent.'
  };
}

/**
 * The take-profit truth table, for a trade up 50% or more with a lot of time left. The rule is to
 * take profit, so HOLD needs every check to pass: news was looked at recently, Jev still gives the
 * trade's label with no new bad news, and the chart still leans the trade's way with its key level
 * holding. Any failure or missing piece is SELL. A HOLD covers this check only: the next check at
 * +50% or more reviews again, and under +50% the trade keeps going on its other exits.
 */
export function decideTakeProfitReview({ plan, position, news, request, response, chart, now }) {
  const checks = {
    news: news?.fresh === true
      ? { passes: true, reason: `Research last ran ${news.researchLastRan}` }
      : { passes: false, reason: news?.researchLastRan
        ? `Research last ran ${news.researchLastRan}, too long ago for this check, so newer news was not looked at`
        : 'Research has never run, so news was not looked at' },
    jev: jevCheck({ plan, request, response, now }),
    chart: chartCheck({ plan, chart, spot: position.spot, now })
  };
  const hold = Object.values(checks).every(check => check.passes === true);
  return {
    proposalId: plan.id, ticker: plan.ticker, strategy: plan.strategy, contracts: position.contracts, type: plan.type,
    decision: hold ? 'HOLD' : 'SELL', decidedAt: new Date(now).toISOString(),
    pnlPct: position.pnlPct, entry: position.entry, mark: position.mark, spot: position.spot,
    // In dollars, before fees: a spread can never be worth more than its strike width.
    mostItCanStillGain: round(plan.maxValue - position.mark * 100, 0),
    daysToExit: days(dateOnly(now), plan.exitDate), checks,
    note: hold
      ? `Held for more. The next check at +${TAKE_PROFIT_PCT}% or higher reviews it again. Under +${TAKE_PROFIT_PCT}% it keeps going, and every other exit still applies.`
      : 'Take profit: send it to Action Agent now.'
  };
}
