/** What the paper and real commands both need from the market: a checked snapshot, and the entry window. */
import { resolve } from 'node:path';
import { readJson } from '../storage/json-files.mjs';
import { easternClock, isSession, verifiedSnapshot } from '../swing/robinhood-raw.mjs';
import { createSnapshotBroker } from '../swing/snapshot.mjs';
import { reason } from './action-gate.mjs';
import { minutesOf, rulesFor } from './action-rules.mjs';

/** Prices, positions, and orders from one snapshot, after checking it against its raw replies. */
export async function readMarket({ root, path, now }) {
  if (!path) throw new Error('Pass --snapshot <file>, built from fresh Robinhood replies');
  const saved = await readJson(resolve(root, path));
  if (!saved) throw new Error(`Snapshot not found: ${path}`);
  const snapshot = await verifiedSnapshot({ root, snapshot: saved });
  const broker = createSnapshotBroker(snapshot, now);
  return {
    snapshot, broker, path,
    at: broker.capturedAt,
    quote: async symbol => (await broker.quotes(symbol)).find(item => item.symbol === symbol),
    options: async (symbol, expiration) => (expiration ? broker.chain(symbol, expiration)
      : (await Promise.all([...new Set(snapshot.options.map(option => option.expiration))].map(day => broker.chain(symbol, day)))).flat())
  };
}

/** Why this kind of trade may not be opened at this moment, or null. */
export function entryTimeProblem(config, strategy, now) {
  const { date, minutes } = easternClock(now);
  if (!isSession(date)) return reason('NO_SESSION', `The market is closed on ${date}`);
  const { from, to } = rulesFor(config, strategy).entryWindow;
  if (minutes < minutesOf(from) || minutes > minutesOf(to)) return reason('OUTSIDE_ENTRY_TIME', `A ${strategy === 'condor' ? 'condor' : 'put spread'} opens only from ${from} to ${to} Eastern`);
  return null;
}
