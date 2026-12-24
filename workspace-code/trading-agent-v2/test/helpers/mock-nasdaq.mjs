// Nasdaq's replies for tests, in the shapes it really sends (checked 2026-12-23). Loaded with
// --import, it replaces fetch for a whole CLI process, so no test touches the network.
// MOCK_NASDAQ is JSON: { "TICKER": { next: <days ahead or null>, last: <days ago> } | null | { down: true } }.
const DAY = 86_400_000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ok = data => ({ data, message: null, status: { rCode: 200, bCodeMessage: null } });
const parts = date => date.split('-').map(Number);

export const nasdaqReply = {
  unknownStock: { data: null, status: { rCode: 400, bCodeMessage: [{ code: 1001, errorMessage: 'Symbol not exists.' }] } },
  noRecord: { data: null, status: { rCode: 200, bCodeMessage: [{ code: 1002, errorMessage: 'No record found.' }] } },
  next(ticker, date, { estimated = true, eps = '$2.57', yearAgo = '$1.24' } = {}) {
    if (!date) {
      return ok({ announcement: `Earnings announcement* for ${ticker}: `,
        reportText: "Our vendor, Zacks Investment Research, hasn't provided us with the upcoming earnings report date." });
    }
    const [year, month, day] = parts(date);
    return ok({ announcement: `Earnings announcement* for ${ticker}: ${MONTHS[month - 1]} ${day}, ${year}`,
      reportText: `${ticker} is ${estimated ? 'estimated' : 'expected*'} to report earnings on  TBA. According to Zacks Investment Research, ` +
        `based on  15 analysts' forecasts, the consensus EPS forecast for the quarter is ${eps}.  The reported EPS for the same quarter last year was ${yearAgo}.` });
  },
  past(rows) {
    return ok({ earningsSurpriseTable: { rows: rows.map(([date, surprise]) => {
      const [year, month, day] = parts(date);
      return { dateReported: `${month}/${day}/${year}`, percentageSurprise: String(surprise) };
    }) } });
  },
  closes(bars) {
    return ok({ tradesTable: { rows: [...bars].reverse().map(([date, close]) => {
      const [year, month, day] = parts(date);
      return { date: `${String(month).padStart(2, '0')}/${String(day).padStart(2, '0')}/${year}`, close: `$${close.toFixed(2)}` };
    }) } });
  }
};

/** A fetch that answers from `replies`, keyed `next:XYZ`, `past:XYZ`, and `closes:XYZ`. A missing key is an outage. */
export function fakeNasdaq(replies) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), headers: options?.headers });
    const [, kind, ticker] = String(url).match(/api\.nasdaq\.com\/api\/(analyst|company|quote)\/([A-Z0-9]+)\//) ?? [];
    const body = replies[`${{ analyst: 'next', company: 'past', quote: 'closes' }[kind]}:${ticker}`];
    if (body === undefined) return { ok: false, status: 503, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => structuredClone(body) };
  };
  return Object.assign(fetchImpl, { calls });
}

if (process.env.MOCK_NASDAQ) {
  const day = days => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);
  const replies = {};
  for (const [ticker, stock] of Object.entries(JSON.parse(process.env.MOCK_NASDAQ))) {
    if (stock?.down) continue;
    replies[`next:${ticker}`] = stock ? nasdaqReply.next(ticker, stock.next === null ? null : day(stock.next)) : nasdaqReply.unknownStock;
    replies[`past:${ticker}`] = stock ? nasdaqReply.past([[day(-stock.last), 5]]) : nasdaqReply.unknownStock;
  }
  globalThis.fetch = fakeNasdaq(replies);
}
