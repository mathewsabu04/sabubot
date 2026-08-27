function nonEmpty(value, label) {
  const text = String(value || '').trim();
  if (!text) throw new Error(`${label} is required`);
  return text;
}

export function createImpactDecisionLookup(decisions, { kind = 'conviction' } = {}) {
  if (!Array.isArray(decisions)) throw new TypeError(`${kind} decisions must be an array`);
  const byIdentity = new Map();
  for (const decision of decisions) {
    const postId = nonEmpty(decision?.postId, `${kind} postId`);
    const ticker = nonEmpty(decision?.ticker, `${kind} ticker`);
    const key = `${postId}\u0000${ticker}`;
    if (byIdentity.has(key)) throw new Error(`Duplicate ${kind} decision for ${postId}/${ticker}`);
    byIdentity.set(key, decision);
  }
  return async (signal, impact) => {
    const key = `${signal.postId}\u0000${impact.ticker}`;
    if (!byIdentity.has(key)) throw new Error(`Missing ${kind} decision for ${signal.postId}/${impact.ticker}`);
    return byIdentity.get(key);
  };
}

export function createTickerDecisionLookup(decisions, { kind = 'summary' } = {}) {
  if (!Array.isArray(decisions)) throw new TypeError(`${kind} decisions must be an array`);
  const byTicker = new Map();
  for (const decision of decisions) {
    const ticker = nonEmpty(decision?.ticker, `${kind} ticker`).toUpperCase();
    if (byTicker.has(ticker)) throw new Error(`Duplicate ${kind} decision for ${ticker}`);
    byTicker.set(ticker, decision);
  }
  return async tickerOrContext => {
    const ticker = nonEmpty(
      typeof tickerOrContext === 'string' ? tickerOrContext : tickerOrContext?.ticker,
      `${kind} ticker`
    ).toUpperCase();
    if (!byTicker.has(ticker)) throw new Error(`Missing ${kind} decision for ${ticker}`);
    return byTicker.get(ticker);
  };
}
