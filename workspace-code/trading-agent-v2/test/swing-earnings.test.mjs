import assert from 'node:assert/strict';
import test from 'node:test';
import { earningsFor, earningsWindow, lookUpEarnings, withEarnings } from '../src/swing/earnings.mjs';
import { earningsConflict } from '../src/swing/plans.mjs';
import { fakeNasdaq, nasdaqReply } from './helpers/mock-nasdaq.mjs';

const NOW = Date.parse('2026-12-23T15:00:00Z');
const stock = (next, past, options) => ({ 'next:XYZ': nasdaqReply.next('XYZ', next, options), 'past:XYZ': nasdaqReply.past(past) });
const look = (replies, now = NOW) => {
  const fetchImpl = fakeNasdaq(replies);
  return earningsFor('XYZ', { fetchImpl, now, retryDelay: 0 });
};

test('a listed date: the trade must be out more than a week before it', async () => {
  const window = await look(stock('2027-01-27', [['2026-10-28', 4], ['2026-07-29', -2]]));
  assert.deepEqual([window.latestExit, window.basis, window.nextReport, window.estimated, window.lastReport],
    ['2027-01-19', 'NEXT_REPORT', '2027-01-27', true, '2026-10-28']);
  assert.equal(window.line, 'XYZ is expected to report earnings Jan 27 (an estimate), so a trade must be out by Jan 19.');
  const announced = await look(stock('2027-01-27', [['2026-10-28', 4]], { estimated: false }));
  assert.doesNotMatch(announced.line, /estimate/);

  assert.equal(earningsConflict(window, { ticker: 'XYZ', from: '2026-12-23', exitDate: '2027-01-19' }), null);
  assert.match(earningsConflict(window, { ticker: 'XYZ', from: '2026-12-23', exitDate: '2027-01-20' }), /too late/);
});

test('no listed date: the trade must be out within 45 days of the last report', async () => {
  const fresh = await look(stock(null, [['2026-12-14', 4], ['2026-09-10', 1]]));
  assert.deepEqual([fresh.latestExit, fresh.basis, fresh.nextReport], ['2027-01-28', 'LAST_REPORT', null]);
  assert.equal(earningsConflict(fresh, { ticker: 'XYZ', from: '2026-12-23' }), null);

  // Reported 36 days ago: only 9 safe days are left, under the 14-day shortest hold.
  const old = await look(stock(null, [['2026-11-17', 8]]));
  assert.equal(old.latestExit, '2027-01-01');
  assert.match(earningsConflict(old, { ticker: 'XYZ', from: '2026-12-23' }), /14-day shortest hold/);
});

test('a listed date code should not trust is ignored: already past, or so far out that a report was skipped', async () => {
  const past = await look(stock('2026-12-22', [['2026-09-22', 1]]));
  assert.deepEqual([past.basis, past.latestExit], ['LAST_REPORT', '2026-11-06']);
  const skipped = await look(stock('2027-04-28', [['2026-10-28', 1]]));
  assert.deepEqual([skipped.basis, skipped.latestExit], ['LAST_REPORT', '2026-12-12']);
  const today = await look(stock('2026-12-23', [['2026-09-22', 1]]));
  assert.match(earningsConflict(today, { ticker: 'XYZ', from: '2026-12-23' }), /shortest hold/);
});

test('when Nasdaq has nothing, no exit date is safe; when it fails or changes format, the lookup throws', async () => {
  const none = await look({ 'next:XYZ': nasdaqReply.next('XYZ', null), 'past:XYZ': nasdaqReply.noRecord });
  assert.deepEqual([none.latestExit, none.basis], [null, null]);
  assert.match(earningsConflict(none, { ticker: 'XYZ', exitDate: '2027-01-05' }), /no earnings dates for XYZ/);
  assert.equal((await look({ 'next:XYZ': nasdaqReply.unknownStock, 'past:XYZ': nasdaqReply.unknownStock })).latestExit, null);

  const good = stock('2027-01-27', [['2026-10-28', 4]]);
  await assert.rejects(look({ 'next:XYZ': good['next:XYZ'] }), /could not be read \(HTTP 503\)/);
  await assert.rejects(look({ ...good, 'past:XYZ': { status: { rCode: 500 } } }), /answered with status 500/);
  await assert.rejects(look({ ...good, 'past:XYZ': { data: { other: [] }, status: { rCode: 200 } } }), /changed format/);
  const reworded = structuredClone(good);
  reworded['next:XYZ'].data.announcement = 'Next report: soon';
  await assert.rejects(look(reworded), /changed format/);
  reworded['next:XYZ'].data.announcement = 'Earnings announcement* for ABC: Jan 27, 2027';
  await assert.rejects(look(reworded), /changed format/);
  reworded['next:XYZ'].data.announcement = 'Earnings announcement* for XYZ: Feb 30, 2027';
  await assert.rejects(look(reworded), /date code can't read/);
});

test('only the ticker goes to Nasdaq, a blip is retried once, and odd tickers never leave the machine', async () => {
  const fetchImpl = fakeNasdaq(stock('2027-01-27', [['2026-10-28', 4]]));
  let failed = false;
  const flaky = async (url, options) => {
    if (!failed) { failed = true; throw new Error('socket closed'); }
    return fetchImpl(url, options);
  };
  const lookup = await lookUpEarnings('XYZ', { fetchImpl: flaky, now: NOW, retryDelay: 0 });
  assert.equal(earningsWindow(lookup, NOW).latestExit, '2027-01-19');
  assert.deepEqual(lookup.forecast, { eps: 2.57, yearAgoEps: 1.24 });
  assert.deepEqual(fetchImpl.calls.map(call => call.url).sort(),
    ['https://api.nasdaq.com/api/analyst/XYZ/earnings-date', 'https://api.nasdaq.com/api/company/XYZ/earnings-surprise']);
  assert.ok(fetchImpl.calls.every(call => call.headers['user-agent'] === 'research-agent/2.0'));
  await assert.rejects(lookUpEarnings('../x', { fetchImpl, now: NOW }), /valid standard U\.S\. equity ticker/);
});

test('open trades: earnings only warn, never change an action, and a failed lookup never stops the check', async () => {
  const position = extra => ({ ticker: 'XYZ', exitDate: '2027-01-15', action: 'HOLD', reasons: [], ...extra });
  const check = { checkedAt: 'now', positions: [position(), position({ ticker: 'ABC' }), position({ ticker: 'DOWN', action: 'CLOSE', reasons: ['TAKE_PROFIT'] })] };
  const asked = [];
  const result = await withEarnings(check, { now: NOW, look: async ticker => {
    asked.push(ticker);
    if (ticker === 'DOWN') throw new Error('Nasdaq is down');
    return { ticker, nextReport: ticker === 'XYZ' ? '2027-01-20' : '2027-02-10', lastReport: '2026-10-28',
      latestExit: ticker === 'XYZ' ? '2027-01-12' : '2027-02-02', line: `${ticker} line.` };
  } });
  const [moved, clear, unchecked] = result.positions;
  assert.equal(moved.earnings.warning, true);
  assert.equal(moved.earnings.line, "Earnings warning: XYZ line. This trade's exit date is Jan 15. Mathew decides whether to close it early.");
  assert.deepEqual([clear.earnings.warning, clear.earnings.line], [false, 'ABC line.']);
  assert.match(unchecked.earnings.line, /Earnings date not checked for DOWN: Nasdaq is down/);
  assert.deepEqual(result.positions.map(({ earnings, ...rest }) => rest), check.positions, 'nothing else about a position changes');
  assert.deepEqual(asked.sort(), ['ABC', 'DOWN', 'XYZ']);
  assert.deepEqual(await withEarnings({ positions: [] }), { positions: [] });
});
