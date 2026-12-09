const SANDBOX = 'https://sandbox.tradier.com/v1';

export function asList(value) {
  return Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : [];
}

export function createTradierSandbox({ token, accountId, fetchImpl = fetch }) {
  if (!token) throw new Error('Set TRADIER_SANDBOX_TOKEN in the local project .env');

  async function request(path, params, form) {
    const url = new URL(`${SANDBOX}/${path}`);
    if (params) url.search = new URLSearchParams(params);
    const response = await fetchImpl(url, {
      method: form ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {})
      },
      body: form ? new URLSearchParams(form) : undefined,
      signal: AbortSignal.timeout(15_000)
    });
    if (!response.ok) throw new Error(`Tradier sandbox returned HTTP ${response.status}`);
    const payload = await response.json();
    if (!payload || payload.fault || payload.errors) throw new Error('Tradier sandbox rejected the request');
    return payload;
  }

  function accountPath(resource) {
    if (!/^[A-Z0-9]+$/i.test(accountId || '')) {
      throw new Error('Set TRADIER_SANDBOX_ACCOUNT_ID in the local project .env');
    }
    return `accounts/${accountId}/${resource}`;
  }

  return {
    venue: 'tradier',
    clock: async () => (await request('markets/clock')).clock,
    quotes: async symbols => asList((await request('markets/quotes', { symbols })).quotes?.quote),
    history: async (symbol, start) => asList((await request('markets/history', { symbol, start })).history?.day),
    expirations: async symbol => {
      const dates = (await request('markets/options/expirations', { symbol })).expirations?.date;
      return Array.isArray(dates) ? dates : typeof dates === 'string' ? [dates] : [];
    },
    chain: async (symbol, expiration) => asList((await request('markets/options/chains', {
      symbol, expiration, greeks: 'false'
    })).options?.option),
    optionBuyingPower: async () => {
      const response = await request(accountPath('balances'));
      const balances = response.balances ?? response.balance;
      return balances?.option_buying_power ?? balances?.margin?.option_buying_power ??
        balances?.pdt?.option_buying_power ?? balances?.cash?.cash_available;
    },
    positions: async () => asList((await request(accountPath('positions'))).positions?.position),
    orders: async () => asList((await request(accountPath('orders'), {
      includeTags: 'true', limit: '1000'
    })).orders?.order),
    order: async id => (await request(accountPath(`orders/${encodeURIComponent(id)}`), { includeTags: 'true' })).order,
    place: async (ticket, preview) => (await request(accountPath('orders'), null, {
      class: 'option', symbol: ticket.ticker, option_symbol: ticket.contract,
      side: ticket.side, quantity: String(ticket.quantity), type: 'limit', duration: 'day',
      price: ticket.limit.toFixed(2), tag: ticket.id, preview: String(preview)
    })).order
  };
}
