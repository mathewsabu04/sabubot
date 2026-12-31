/**
 * Reads prices from Robinhood's agent connection.
 *
 * Robinhood's sign-in gives one permission that covers reading and trading. This file is the only
 * place that holds the connection, and it refuses every tool that isn't in READ_TOOLS, so nothing
 * in this project can place, change or cancel an order.
 */
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { MINUTE, easternClock } from './clock.mjs';
import { readJson, writeJson } from './store.mjs';

export const SERVER_URL = 'https://agent.robinhood.com/mcp/trading';
export const READ_TOOLS = Object.freeze(['get_equity_quotes', 'get_equity_historicals', 'get_option_chains',
  'get_option_instruments', 'get_option_quotes']);
const CALLBACK_PORT = 8917;
const GAP_MS = 350; // one call at a time, about 3 a second; bursts get refused
const BUSY_WAIT_MS = 5_000;

export const signInFile = () => join(process.env.DAY_TRADING_HOME ?? join(homedir(), '.config', 'sabubot', 'day-trading'), 'robinhood.json');

export class SignInNeeded extends Error {
  constructor() {
    super('Robinhood needs you to sign in: run npm run login');
  }
}

/** Keeps the sign-in in a file only this user can read, outside the repository. */
class SavedSignIn {
  #file;
  #open;
  #state = randomBytes(16).toString('hex');

  constructor(file, open) {
    this.#file = file;
    this.#open = open;
  }

  #read = async () => (await readJson(this.#file)) ?? {};
  #merge = async change => writeJson(this.#file, { ...await this.#read(), ...change }, 0o600);

  get redirectUrl() { return `http://127.0.0.1:${CALLBACK_PORT}/callback`; }
  get clientMetadata() {
    return {
      client_name: 'Day trading paper agent',
      redirect_uris: [this.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none'
    };
  }
  state() { return this.#state; }
  async clientInformation() { return (await this.#read()).client; }
  async saveClientInformation(client) { await this.#merge({ client }); }
  async tokens() { return (await this.#read()).tokens; }
  async saveTokens(tokens) { await this.#merge({ tokens }); }
  async saveCodeVerifier(verifier) { await this.#merge({ verifier }); }
  async codeVerifier() { return (await this.#read()).verifier; }
  async invalidateCredentials(scope) {
    const saved = await this.#read();
    if (scope === 'all' || scope === 'client') delete saved.client;
    if (scope === 'all' || scope === 'tokens') delete saved.tokens;
    if (scope === 'all' || scope === 'verifier') delete saved.verifier;
    await writeJson(this.#file, saved, 0o600);
  }
  async redirectToAuthorization(url) {
    if (!this.#open) throw new SignInNeeded();
    await this.#open(url);
  }
}

/** Waits for the browser to come back from Robinhood's sign-in page with a one-time code. */
function waitForCode(state) {
  let server;
  const code = new Promise((resolve, reject) => {
    server = createServer((request, response) => {
      const url = new URL(request.url, `http://127.0.0.1:${CALLBACK_PORT}`);
      if (url.pathname !== '/callback') return response.writeHead(404).end();
      const ok = url.searchParams.get('state') === state && url.searchParams.has('code');
      response.writeHead(ok ? 200 : 400, { 'content-type': 'text/plain' })
        .end(ok ? 'Signed in. You can close this tab.' : 'Sign-in failed. Go back to the terminal.');
      if (ok) resolve(url.searchParams.get('code'));
      else reject(new Error(`Robinhood sign-in failed: ${url.searchParams.get('error') ?? 'unexpected reply'}`));
    });
    server.on('error', reject);
    server.listen(CALLBACK_PORT, '127.0.0.1');
  });
  code.catch(() => {});
  return { code, close: () => server.close() };
}

function openBrowser(url) {
  const command = { darwin: 'open', win32: 'explorer' }[process.platform] ?? 'xdg-open';
  spawn(command, [url], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

const newClient = () => new Client({ name: 'day-trading-paper-agent', version: '0.1.0' });

/** One-time sign-in. The person types their password on Robinhood's own page, never here. */
export async function signIn({ url = SERVER_URL, file = signInFile(), open = openBrowser, log = console.log } = {}) {
  const provider = new SavedSignIn(file, address => {
    log(`Opening Robinhood's sign-in page. If nothing opens, go to:\n${address}`);
    open(String(address));
  });
  const waiting = waitForCode(provider.state());
  try {
    const transport = new StreamableHTTPClientTransport(new URL(url), { authProvider: provider });
    const client = newClient();
    try {
      await client.connect(transport);
      await client.close();
      return 'already signed in';
    } catch (error) {
      if (!(error instanceof UnauthorizedError)) throw error;
    }
    await transport.finishAuth(await waiting.code);
    return 'signed in';
  } finally {
    waiting.close();
  }
}

const number = (value, label) => {
  const parsed = value === null || value === undefined || value === '' ? NaN : Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`Robinhood sent no usable ${label}`);
  return parsed;
};
const optional = value => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));
const time = (value, label) => {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new Error(`Robinhood sent no usable ${label}`);
  return parsed;
};
const sleep = ms => new Promise(resolve => { setTimeout(resolve, ms); });

export class Robinhood {
  #client = null;
  #queue = Promise.resolve();
  #url;
  #provider;
  #contracts = new Map();

  constructor({ url = SERVER_URL, file = signInFile() } = {}) {
    this.#url = url;
    this.#provider = new SavedSignIn(file, null);
  }

  async #connect() {
    if (this.#client) return this.#client;
    if (!await this.#provider.tokens()) throw new SignInNeeded();
    const client = newClient();
    client.onclose = () => { this.#client = null; };
    await client.connect(new StreamableHTTPClientTransport(new URL(this.#url), { authProvider: this.#provider }));
    this.#client = client;
    return client;
  }

  /** Calls one read tool, one at a time, and returns the reply's `data`. */
  read(tool, args) {
    if (!READ_TOOLS.includes(tool)) return Promise.reject(new Error(`${tool} is not allowed: this project only reads prices`));
    const result = this.#queue.then(() => this.#call(tool, args));
    this.#queue = result.catch(() => {}).then(() => sleep(GAP_MS));
    return result;
  }

  async #call(tool, args, retried = false) {
    try {
      const client = await this.#connect();
      const reply = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 15_000 });
      const text = (reply.content ?? []).filter(part => part.type === 'text').map(part => part.text).join('');
      if (reply.isError) throw new Error(`${tool}: ${text.slice(0, 300)}`);
      const body = reply.structuredContent ?? JSON.parse(text);
      if (!body?.data) throw new Error(`${tool}: the reply has no data`);
      return body.data;
    } catch (error) {
      if (error instanceof UnauthorizedError) throw new SignInNeeded();
      if (error instanceof SignInNeeded) throw error;
      const busy = error.code === 429 || /\b429\b|too many requests|rate limit/i.test(error.message);
      const lostSession = error.code === 404;
      if (!retried && (busy || lostSession)) {
        if (busy) await sleep(BUSY_WAIT_MS);
        else this.#client = null;
        return this.#call(tool, args, true);
      }
      throw error;
    }
  }

  /** [{ symbol, price, at }]: the last regular-hours trade of each stock. */
  async quotes(symbols) {
    const { results } = await this.read('get_equity_quotes', { symbols });
    return (results ?? []).filter(item => item?.quote).map(({ quote }) => ({
      symbol: quote.symbol,
      price: number(quote.last_trade_price, `${quote.symbol} price`),
      at: time(quote.venue_last_trade_time, `${quote.symbol} trade time`)
    }));
  }

  /** Map of symbol to regular-hours bars since `from`. interval: minute, 5minute, 30minute. */
  async bars(symbols, interval, from, now) {
    const { results } = await this.read('get_equity_historicals',
      { symbols, interval, bounds: 'regular', start_time: new Date(from).toISOString() });
    return new Map((results ?? []).map(item => [item.symbol, (item.bars ?? [])
      .map(bar => ({
        t: time(bar.begins_at, 'bar time'),
        o: number(bar.open_price, 'open'), h: number(bar.high_price, 'high'),
        l: number(bar.low_price, 'low'), c: number(bar.close_price, 'close'),
        v: optional(bar.volume),
        filled: Boolean(bar.interpolated)
      }))
      // A recent filled-in bar only means the real one hasn't arrived yet.
      .filter(bar => !(bar.filled && now - bar.t < 30 * MINUTE))
      .map(({ filled, ...bar }) => bar)]));
  }

  /** Out-of-the-money contracts, the nearest strike first, in the first expiration that is late enough. */
  async contracts(symbol, type, price, minDays, now) {
    const { date } = easternClock(now);
    const earliest = new Date(Date.parse(`${date}T00:00:00Z`) + minDays * 86_400_000).toISOString().slice(0, 10);
    const key = `${symbol}|${type}|${earliest}`;
    if (!this.#contracts.has(key)) {
      const { chains } = await this.read('get_option_chains', { underlying_symbol: symbol });
      const expirations = (chains ?? []).filter(chain => chain.symbol === symbol && chain.can_open_position)
        .flatMap(chain => (chain.expiration_dates ?? []).map(expiration => ({ expiration, chain: chain.id })))
        .filter(item => item.expiration >= earliest)
        .sort((a, b) => a.expiration.localeCompare(b.expiration));
      if (!expirations.length) throw new Error(`Robinhood lists no ${symbol} expiration on or after ${earliest}`);
      const [{ expiration, chain }] = expirations;
      const found = [];
      let cursor;
      do {
        const page = await this.read('get_option_instruments',
          { chain_id: chain, expiration_dates: expiration, type, state: 'active', ...(cursor ? { cursor } : {}) });
        found.push(...(page.instruments ?? []));
        cursor = page.next;
      } while (cursor && found.length < 5_000);
      this.#contracts.set(key, found.filter(item => item.tradability === 'tradable').map(item => ({
        id: item.id, symbol, type: item.type, expiration: item.expiration_date, strike: number(item.strike_price, 'strike')
      })));
    }
    const list = this.#contracts.get(key);
    if (!list.length) throw new Error(`Robinhood lists no ${symbol} ${type} contracts`);
    return list.filter(item => (type === 'call' ? item.strike > price : item.strike < price))
      .sort((a, b) => Math.abs(a.strike - price) - Math.abs(b.strike - price));
  }

  /** Map of contract id to { bid, ask, delta, volatility, volume, at }. */
  async optionQuotes(ids) {
    const { results } = await this.read('get_option_quotes', { instrument_ids: ids });
    return new Map((results ?? []).filter(item => item?.quote).map(({ quote }) => [quote.instrument_id, {
      bid: number(quote.bid_price, 'bid'), ask: number(quote.ask_price, 'ask'),
      delta: optional(quote.delta), volatility: optional(quote.implied_volatility), volume: optional(quote.volume),
      at: time(quote.updated_at, 'option quote time')
    }]));
  }
}
