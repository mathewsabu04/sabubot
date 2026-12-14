// Raw Robinhood MCP replies for CLI tests, saved the way the agents save them.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Writes each reply to outputs/robinhood-raw/<captureId>/<tool>.json under root. */
export async function writeCapture(root, captureId, files) {
  const folder = join(root, 'outputs/robinhood-raw', captureId);
  await mkdir(folder, { recursive: true });
  for (const [name, data] of Object.entries(files)) await writeFile(join(folder, name), JSON.stringify(data));
  return folder;
}

/**
 * Replies for each ticker at $100: calls at 100 and 105, puts at 100 and 95, one expiration. The
 * at-the-money legs are 4.90 x 5.10 and the $5-out legs 2.90 x 3.10, so each spread is 1.80 x 2.20.
 */
export function spreadReplies({ tickers, asOf, expiration, prices = {} }) {
  const legs = tickers.flatMap(ticker => [['call', 100], ['call', 105], ['put', 100], ['put', 95]]
    .map(([type, strike]) => ({ ticker, type, strike, id: `${ticker}-${type}-${strike}` })));
  const quote = leg => prices[leg.id] ?? (leg.strike === 100 ? ['4.9000', '5.1000'] : ['2.9000', '3.1000']);
  return {
    'get_equity_quotes.json': { results: tickers.map(symbol => ({ symbol, last_trade_price: '100.0000', venue_last_trade_time: asOf })) },
    'get_option_chains.json': { results: tickers.map(symbol => ({ id: `chain-${symbol}`, symbol, expiration_dates: [expiration] })) },
    'get_option_instruments.json': { results: legs.map(leg => ({ id: leg.id, chain_symbol: leg.ticker, expiration_date: expiration,
      type: leg.type, strike_price: `${leg.strike}.0000`, state: 'active' })) },
    'get_option_quotes.json': { results: legs.map(leg => ({ instrument_id: leg.id, bid_price: quote(leg)[0], ask_price: quote(leg)[1],
      updated_at: asOf, open_interest: '400', volume: '20' })) },
    'get_portfolio.json': { buying_power: '1000.00' }
  };
}
