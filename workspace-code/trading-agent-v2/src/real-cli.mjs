#!/usr/bin/env node
/**
 * Real put credit spreads and condors. No command here sends an order: `approve` prints the fields for the one
 * order Mathew approved, and Trading Action places it. See "Real trades" in grok-bot/action.md.
 */
import { join } from 'node:path';
import { readMarket } from './condor/action-market.mjs';
import { validateConfig } from './condor/action-rules.mjs';
import { approve, closeTicket, openTicket, recordPlaced, recordPreview, status, sync, testTicket } from './condor/real-orders.mjs';
import * as tracker from './condor/tracker.mjs';
import { readJson } from './storage/json-files.mjs';

const root = process.cwd();
const now = Date.now();
const USAGE = `Use one of:
  status                                   real trades, waiting tickets, and the room left this week
  test <put_spread|condor> <SYMBOL> --snapshot <file>   a ticket that can only be previewed
  open <put_spread|condor> <SYMBOL> --snapshot <file>   a ticket for one real trade, for Mathew to approve
  close <trade-id> --snapshot <file> [--asked]   a ticket to close one
  previewed <ticket-id>                    check Robinhood's saved preview of the ticket
  approve <Mathew's words>                 place real SPY, or close real SPY
  placed <ticket-id> <order-id>            the order Robinhood returned
  sync --snapshot <file>                   fills, ended orders, and what the account holds`;
// Real trades may open only in a copy whose Tracker watches them.
const watched = tracker.REAL_CHECKS === true;

async function main() {
  const argv = process.argv.slice(2);
  const at = argv.indexOf('--snapshot');
  const path = at < 0 ? null : argv.splice(at, 2)[1];
  const asked = argv.includes('--asked');
  const [command, ...args] = argv.filter(word => word !== '--asked');
  const config = validateConfig(await readJson(join(root, 'config/condor.json')));
  const common = { root, config, now, watched };
  const feed = () => readMarket({ root, path, now });
  if (command === 'status') return { ...await status(common), watched };
  if (command === 'open') return openTicket({ ...common, strategy: args[0], symbol: args[1], feed: await feed() });
  if (command === 'test') return testTicket({ ...common, strategy: args[0], symbol: args[1], feed: await feed() });
  if (command === 'close') return closeTicket({ ...common, id: args[0], asked, feed: await feed() });
  if (command === 'previewed') return recordPreview({ ...common, id: args[0] });
  if (command === 'approve') return approve({ ...common, words: args });
  if (command === 'placed') return recordPlaced({ ...common, id: args[0], orderId: args[1] });
  if (command === 'sync') return sync({ ...common, feed: await feed() });
  throw new Error(USAGE);
}

main().then(result => console.log(JSON.stringify(result, null, 2)), error => {
  console.error(error.message);
  process.exitCode = 1;
});
