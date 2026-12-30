#!/usr/bin/env node
/**
 * Real put credit spreads and condors. No command here sends an order: `approve` prints the fields for the one
 * approved order, and Trading Action places it. See "Real trades" in grok-bot/action.md.
 */
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { readMarket } from './condor/action-market.mjs';
import { validateConfig } from './condor/action-rules.mjs';
import { approve, autoApprove, closeTicket, openTicket, recordPlaced, recordPreview, resume, status, stop, sync, testTicket } from './condor/real-orders.mjs';
import * as tracker from './condor/tracker.mjs';
import { readJson } from './storage/json-files.mjs';
import { capturePath } from './swing/robinhood-raw.mjs';

const root = process.cwd();
const now = Date.now();
const USAGE = `Use one of:
  status                                   real trades, waiting tickets, and the room left this week
  test <put_spread|condor> <SYMBOL> --snapshot <file>   a ticket that can only be previewed
  open <put_spread|condor> <SYMBOL> --snapshot <file>   a ticket for one real trade, for Mathew to approve
  close <trade-id> --snapshot <file> [--asked]   a ticket to close one
  previewed <ticket-id>                    check Robinhood's saved preview of the ticket
  approve <Mathew's words> --snapshot <file>   place real SPY, or close real SPY
  auto <ticket-id> --snapshot <file>       code's own approval, only where Mathew set "auto"
  placed <ticket-id> <order-id>            the order Robinhood returned
  sync --snapshot <file>                   fills, ended orders, and what the account holds
  stop [why]                               no new real trades of either kind (closing still works)
  resume <Mathew's words>                  resume real trades`;
// Real trades may open only in a copy whose Tracker watches them.
const ACCOUNT_FILE_MINUTES = 5;
const watched = tracker.REAL_CHECKS === true;

async function main() {
  const argv = process.argv.slice(2);
  const at = argv.indexOf('--snapshot');
  const path = at < 0 ? null : argv.splice(at, 2)[1];
  const asked = argv.includes('--asked');
  const [command, ...args] = argv.filter(word => word !== '--asked');
  const config = validateConfig(await readJson(join(root, 'config/condor.json')));
  const common = { root, config, now, watched };
  const feed = async () => {
    const market = await readMarket({ root, path, now });
    // Position and order replies carry no time of their own, so go by when their files were saved.
    for (const { name } of market.snapshot.rawFiles.filter(file => /^get_(option_(positions|orders)|portfolio)/.test(file.name))) {
      const { mtimeMs } = await stat(join(capturePath(root, market.snapshot.rawCapture), name));
      if (now - mtimeMs > ACCOUNT_FILE_MINUTES * 60_000) throw new Error(`${name} was saved over ${ACCOUNT_FILE_MINUTES} minutes ago. Capture the account again under a new capture ID`);
    }
    return market;
  };
  if (command === 'status') return { ...await status(common), watched };
  if (command === 'open') return openTicket({ ...common, strategy: args[0], symbol: args[1], feed: await feed() });
  if (command === 'test') return testTicket({ ...common, strategy: args[0], symbol: args[1], feed: await feed() });
  if (command === 'close') return closeTicket({ ...common, id: args[0], asked, feed: await feed() });
  if (command === 'previewed') return recordPreview({ ...common, id: args[0] });
  if (command === 'approve') return approve({ ...common, words: args, feed: await feed() });
  if (command === 'auto') return autoApprove({ ...common, id: args[0], feed: await feed() });
  if (command === 'stop') return stop({ ...common, why: args.join(' ') });
  if (command === 'resume') return resume({ ...common, words: args });
  if (command === 'placed') return recordPlaced({ ...common, id: args[0], orderId: args[1] });
  if (command === 'sync') return sync({ ...common, feed: await feed() });
  throw new Error(USAGE);
}

main().then(result => console.log(JSON.stringify(result, null, 2)), error => {
  console.error(error.message);
  process.exitCode = 1;
});
