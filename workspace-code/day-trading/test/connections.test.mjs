import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createJudge, parseCliReply } from '../src/judge.mjs';
import { READ_TOOLS, Robinhood, SignInNeeded, signIn } from '../src/robinhood.mjs';

/** A stand-in for Robinhood's sign-in and connection, with the same addresses and reply shapes. */
async function fakeRobinhood(t) {
  const seen = { tools: [], refreshes: 0, busy: 0, accept: 'token-1' };
  const server = createServer(async (request, response) => {
    const base = `http://127.0.0.1:${server.address().port}`;
    const url = new URL(request.url, base);
    let body = '';
    for await (const part of request) body += part;
    const json = (value, status = 200) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
      return json({ resource: `${base}/mcp`, authorization_servers: [`${base}/mcp`], scopes_supported: ['internal'] });
    }
    if (url.pathname.startsWith('/.well-known/oauth-authorization-server')) {
      return json({ issuer: `${base}/mcp`, authorization_endpoint: `${base}/oauth`, token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'],
        grant_types_supported: ['authorization_code', 'refresh_token'], token_endpoint_auth_methods_supported: ['none'] });
    }
    if (url.pathname === '/register') return json({ ...JSON.parse(body), client_id: 'client-1' }, 201);
    if (url.pathname === '/token') {
      const form = new URLSearchParams(body);
      if (form.get('grant_type') === 'refresh_token') {
        seen.refreshes += 1;
        seen.accept = 'token-2';
        return json({ access_token: 'token-2', refresh_token: 'refresh-2', token_type: 'Bearer', expires_in: 60 });
      }
      assert.equal(form.get('code'), 'code-1');
      assert.ok(form.get('code_verifier'));
      return json({ access_token: 'token-1', refresh_token: 'refresh-1', token_type: 'Bearer', expires_in: 60 });
    }
    if (url.pathname !== '/mcp') return response.writeHead(404).end();
    if (request.headers.authorization !== `Bearer ${seen.accept}`) {
      return response.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` }).end();
    }
    if (request.method !== 'POST') return response.writeHead(405).end();
    const message = JSON.parse(body);
    if (message.id === undefined) return response.writeHead(202).end();
    if (message.method === 'initialize') {
      return json({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: message.params.protocolVersion,
        capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } });
    }
    seen.tools.push(message.params.name);
    const data = seen.data?.[message.params.name] ?? { results: [{ quote: { symbol: 'SPY', last_trade_price: '690.120000', venue_last_trade_time: '2027-01-05T15:00:00.123456789Z' } }] };
    return json({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: JSON.stringify({ data, guide: '' }) }] } });
  });
  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const folder = await mkdtemp(join(tmpdir(), 'day-trading-'));
  t.after(() => rm(folder, { recursive: true }));
  return { seen, url: `http://127.0.0.1:${server.address().port}/mcp`, file: join(folder, 'robinhood.json') };
}

/** Plays the person approving in the browser. */
const approve = address => {
  const url = new URL(address);
  fetch(`${url.searchParams.get('redirect_uri')}?code=code-1&state=${url.searchParams.get('state')}`);
};

test('sign in, read a price, then renew an expired sign-in without asking again', async t => {
  const { seen, url, file } = await fakeRobinhood(t);
  await assert.rejects(new Robinhood({ url, file }).quotes(['SPY']), SignInNeeded);
  assert.equal(await signIn({ url, file, open: approve, log: () => {} }), 'signed in');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const feed = new Robinhood({ url, file });
  const quote = { symbol: 'SPY', price: 690.12, at: Date.parse('2027-01-05T15:00:00.123Z') };
  assert.deepEqual(await feed.quotes(['SPY']), [quote]);
  seen.accept = 'expired';
  assert.deepEqual(await feed.quotes(['SPY']), [quote]);
  assert.equal(seen.refreshes, 1);
});

test('reads volume, and lists contracts outward from the price', async t => {
  const { seen, url, file } = await fakeRobinhood(t);
  await signIn({ url, file, open: approve, log: () => {} });
  const now = Date.parse('2027-01-05T16:00:00Z');
  const option = strike => ({ id: `id-${strike}`, type: 'call', expiration_date: '2027-01-06', strike_price: String(strike), tradability: 'tradable' });
  seen.data = {
    get_equity_historicals: { results: [{ symbol: 'IWM', bars: [{ begins_at: '2027-01-05T14:30:00Z', open_price: '250', high_price: '251', low_price: '249', close_price: '250.5', volume: 1200 }] }] },
    get_option_chains: { chains: [{ id: 'c', symbol: 'IWM', can_open_position: true, expiration_dates: ['2027-01-05', '2027-01-06'] }] },
    get_option_instruments: { instruments: [253, 251, 250, 252].map(option) },
    get_option_quotes: { results: [{ quote: { instrument_id: 'id-252', bid_price: '0.90', ask_price: '0.92', delta: '0.31', implied_volatility: '0.21', volume: 900, updated_at: '2027-01-05T16:00:00Z' } }] }
  };
  const feed = new Robinhood({ url, file });
  assert.equal((await feed.bars(['IWM'], '5minute', now - 86_400_000, now)).get('IWM')[0].v, 1200);
  assert.deepEqual((await feed.contracts('IWM', 'call', 250.4, 1, now)).map(item => item.strike), [251, 252, 253]);
  const quote = (await feed.optionQuotes(['id-252'])).get('id-252');
  assert.deepEqual([quote.delta, quote.volatility, quote.volume], [0.31, 0.21, 900]);
});

test('a sign-in reply that does not match this attempt is refused', async t => {
  const { url, file } = await fakeRobinhood(t);
  const forged = address => { fetch(`${new URL(address).searchParams.get('redirect_uri')}?code=code-1&state=wrong`); };
  await assert.rejects(signIn({ url, file, open: forged, log: () => {} }), /sign-in failed/);
});

test('only price-reading tools can be called, and no source file names an order tool', async t => {
  const { seen, url, file } = await fakeRobinhood(t);
  const feed = new Robinhood({ url, file });
  for (const tool of ['place_option_order', 'review_option_order', 'cancel_option_order', 'exercise_option', 'get_accounts']) {
    await assert.rejects(feed.read(tool, {}), /only reads prices/);
  }
  assert.deepEqual(seen.tools, []);
  assert.ok(READ_TOOLS.every(tool => tool.startsWith('get_')));
  const folder = new URL('../src/', import.meta.url);
  for (const name of await readdir(folder)) {
    assert.doesNotMatch(await readFile(new URL(name, folder), 'utf8'), /(place|review|cancel|replace|exercise)_\w*(order|option|exercise)/, name);
  }
});

const claude = { model: 'claude-opus-5-6', effort: 'low', timeoutSeconds: 5 };

test('the Claude Code judge sends no tools and reads the structured answer', async () => {
  let args;
  const run = async given => { args = given; return JSON.stringify({ is_error: false, structured_output: { decision: 'put', reason: 'r' } }); };
  assert.deepEqual(await createJudge({ ...claude, provider: 'cli' }, { run })('{}'), { decision: 'put', reason: 'r' });
  assert.equal(args[args.indexOf('--tools') + 1], '');
  assert.ok(args.includes('--strict-mcp-config'));
  assert.throws(() => parseCliReply('{"is_error":true,"result":"Not logged in"}'), /Not logged in/);
  assert.throws(() => parseCliReply('{"is_error":false,"structured_output":{"decision":"buy","reason":""}}'));
});

test('the API judge refuses anything but a finished, valid answer', async () => {
  const client = reply => ({ beta: { messages: { parse: async () => reply } } });
  const judge = reply => createJudge({ ...claude, provider: 'api' }, { client: client(reply) })('{}');
  assert.deepEqual(await judge({ stop_reason: 'end_turn', parsed_output: { decision: 'skip', reason: 'r' } }), { decision: 'skip', reason: 'r' });
  await assert.rejects(judge({ stop_reason: 'refusal', parsed_output: null }), /refusal/);
  assert.throws(() => createJudge({ ...claude, provider: 'other' }), /provider/);
});
