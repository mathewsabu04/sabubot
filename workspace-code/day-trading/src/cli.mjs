#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { Agent } from './agent.mjs';
import { MINUTE, easternClock, session } from './clock.mjs';
import { createJudge } from './judge.mjs';
import { recap } from './recap.mjs';
import { Robinhood, SignInNeeded, signIn } from './robinhood.mjs';
import { Store } from './store.mjs';

const HELP = `npm run login            sign in to Robinhood in your browser (once)
npm run check            test the Robinhood and Claude connections, and how late prices are
npm start                run today's paper trading until the close
npm run recap            results of every day so far
npm run recap -- today   results of one day (or a date such as 2027-01-04)`;

const sleep = ms => new Promise(resolve => { setTimeout(resolve, ms); });
const readConfig = async () => JSON.parse(await readFile(new URL('../config.json', import.meta.url), 'utf8'));

/** Shows a Mac notification. Elsewhere the terminal and the saved log are the alert. */
function notify(text) {
  if (process.platform !== 'darwin') return;
  spawn('osascript', ['-e', 'on run argv', '-e', 'display notification (item 1 of argv) with title "Day trading (paper)"', '-e', 'end run', text],
    { stdio: 'ignore' }).on('error', () => {});
}

async function run(config) {
  const store = new Store();
  const unlock = await store.lock();
  let stopping = false;
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stopping = true; });
  const agent = new Agent({ feed: new Robinhood(), judge: createJudge(config.claude), store, config, say: console.log, notify });
  let failures = 0;
  try {
    console.log('Paper trading only. Nothing here can place an order. Press Control-C to stop.');
    while (!stopping) {
      const started = Date.now();
      let status = 'running';
      try {
        status = await agent.tick(started);
        failures = 0;
      } catch (error) {
        if (error instanceof SignInNeeded) {
          notify(error.message);
          throw error;
        }
        failures += 1;
        console.error(`Problem: ${error.message}`);
      }
      if (status === 'done') break;
      const wait = failures ? Math.min(60, 5 * 2 ** failures) : status === 'waiting' ? 15 : config.polling.quoteSeconds;
      await sleep(Math.max(0, wait * 1000 - (Date.now() - started)));
    }
  } finally {
    await unlock();
  }
  console.log(`\n${await recap(store, easternClock(Date.now()).date)}`);
}

async function check(config) {
  const now = Date.now();
  const { phase } = session(now);
  const feed = new Robinhood();
  const age = at => `${Math.round((Date.now() - at) / 1000)} seconds old`;
  const [symbol] = config.symbols;
  const [quote] = await feed.quotes([symbol]);
  console.log(`Stock price: ${symbol} ${quote.price}, ${age(quote.at)}`);
  for (const interval of ['minute', '5minute']) {
    const bars = (await feed.bars([symbol], interval, now - 5 * 86_400_000, now)).get(symbol) ?? [];
    const length = (interval === 'minute' ? 1 : 5) * MINUTE;
    console.log(`${interval} bars: ${bars.length}${bars.length ? `, the newest ended ${Math.round((Date.now() - bars.at(-1).t - length) / MINUTE)} minutes ago, volume ${bars.at(-1).v ?? 'missing'}` : ''}`);
  }
  const contracts = await feed.contracts(symbol, 'call', quote.price, config.contracts.minDaysToExpiration, now);
  const contract = contracts[config.contracts.strikesOut[0] - 1];
  if (!contract) throw new Error(`Robinhood lists too few ${symbol} strikes above ${quote.price}`);
  const option = (await feed.optionQuotes([contract.id])).get(contract.id);
  console.log(`Option price: ${symbol} ${contract.strike} call, expires ${contract.expiration}, ${option ? `bid ${option.bid}, ask ${option.ask}, volatility ${option.volatility ?? 'missing'}, volume ${option.volume ?? 'missing'}, ${age(option.at)}` : 'no quote'}`);
  if (phase !== 'open') console.log('The market is closed, so old prices are normal. Run this again after 9:30 AM ET to see the real delay.');
  const started = Date.now();
  const answer = await createJudge(config.claude)('Connection test, not a setup. Answer skip.');
  console.log(`Claude: answered "${answer.decision}" in ${((Date.now() - started) / 1000).toFixed(1)} seconds`);
}

async function main([command, argument]) {
  const config = await readConfig();
  if (command === 'login') console.log(`Robinhood: ${await signIn()}`);
  else if (command === 'check') await check(config);
  else if (command === 'run') await run(config);
  else if (command === 'recap') console.log(await recap(new Store(), argument === 'today' ? easternClock(Date.now()).date : argument));
  else console.log(HELP);
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
