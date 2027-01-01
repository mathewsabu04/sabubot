/** Plain-text recap of one day, or of every day so far. */
import { clockText, easternClock } from './clock.mjs';
import { byPriceAge, byProfile, byReasons, summarize } from './paper.mjs';
import { watchText } from './watch.mjs';

const money = value => `${value < 0 ? '-' : '+'}$${Math.abs(value).toFixed(2)}`;

const PROFILE_TEXT = {
  rightSide: ['Right side of the busiest price', 'Wrong side of the busiest price'],
  thinAhead: ['Little volume on the way to the next busy price', 'No thin stretch ahead'],
  tooClose: ['Next busy price too close, so it would have been skipped', 'Enough room to the next busy price']
};
const averageText = ({ trades, averages }) => `${trades} trade${trades === 1 ? '' : 's'}: `
  + averages.map(({ cap, percent }) => `${percent === null ? '-' : `${percent}%`} with the ${Math.round(cap * 100)}% cap`).join(', ');

export function recapText({ title, results, events = [], watched = null }) {
  const lines = [title, ''];
  if (watched) lines.push(watched, '');
  const count = kind => events.filter(event => event.kind === kind).length;
  if (events.length) lines.push(`Setups sent to Claude: ${count('setup')}. Paper trades opened: ${count('buy')}. Skipped: ${count('skip')}.`, '');
  if (!results.length) return [...lines, 'No finished paper trades.'].join('\n');
  lines.push('Dollars count every contract in a trade. Bought at the ask and sold at the bid. Fees are not included.', '');
  lines.push('Cap    Trades  Wins  Target  Next level  Chart stop  Loss cap  End of day  Average      Total');
  for (const row of summarize(results)) {
    lines.push([`${Math.round(row.cap * 100)}%`.padEnd(6), String(row.trades).padStart(6), String(row.wins).padStart(5),
      String(row.targets).padStart(7), String(row.levels).padStart(11), String(row.chartStops).padStart(11), String(row.capped).padStart(9), String(row.endOfDay).padStart(11),
      (row.averagePercent === null ? '-' : `${row.averagePercent}%`).padStart(8), money(row.dollars).padStart(10)].join(' ')
      + (row.noPrice ? `   (${row.noPrice} without a final price, left out)` : ''));
  }
  const reasons = byReasons(results);
  if (reasons.length) lines.push('', 'Average by number of agreeing reasons');
  for (const row of reasons) lines.push(`${row.score} reasons, ${averageText(row)}`);
  const profile = byProfile(results);
  if (profile.length) lines.push('', 'Average by anchored volume profile (recorded only, it changed no trade)');
  for (const row of profile) lines.push(`${PROFILE_TEXT[row.check][row.answer ? 0 : 1]}, ${averageText(row)}`);
  const age = byPriceAge(results);
  if (age) {
    const text = ([average, oldest]) => `${average} seconds on average, ${oldest} at most`;
    lines.push('', 'How old prices were at the buy',
      `Stock price, by its last trade: ${text(age.ages.stock)}`, `Stock price, since it was fetched: ${text(age.ages.stockFetched)}`,
      `Option price, by Robinhood's time: ${text(age.ages.option)}`, `Option price, since it was fetched: ${text(age.ages.optionFetched)}`);
    for (const group of age.groups) lines.push(`Stock price ${group.old ? 'more than' : 'up to'} ${group.limit} seconds old, ${averageText(group)}`);
  }
  if (events.length) {
    lines.push('', 'Trades');
    for (const result of results) {
      const outcome = result.exit === null ? `no final price: ${result.why}` : `$${result.exit.toFixed(2)} (${result.percent}%, ${result.why}${result.late ? ', after a pause' : ''})`;
      lines.push(`${clockText(result.openedAt)}  ${result.size ?? 1} ${result.symbol} ${result.strike} ${result.type}  ${Math.round(result.cap * 100)}% cap  $${result.entry.toFixed(2)} to ${outcome}`);
    }
  }
  return lines.join('\n');
}

export async function recap(store, date, now = Date.now()) {
  const results = await store.results();
  if (!date) return recapText({ title: 'Paper results, every day so far', results });
  return recapText({ title: `Paper results for ${date}`, results: results.filter(result => easternClock(result.openedAt).date === date),
    events: await store.events(date), watched: watchText(await store.loadWatch(date), date, now) });
}
