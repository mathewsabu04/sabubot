/**
 * Reads the filings a listed U.S. company makes with the SEC, where bad news has to be reported
 * (Mathew approved the list on 2026-12-23). Three kinds are read:
 *
 * - 8-K: news a company must report within days. Only items that carry news are kept, in the
 *   company's own words; votes, bylaws, dividends, and revolving credit lines are skipped.
 * - NT 10-Q and NT 10-K: notice that a report will be late, with the reason given.
 * - 10-Q and 10-K: only statements about legal or accounting trouble that were not in the
 *   company's previous report. Repeated warnings and "could happen" language are skipped.
 *
 * Code only copies the company's words. The Filtering and Signal stages judge them as usual. The
 * SEC asks automated readers to name a contact email, sent only to sec.gov.
 */
const FORMS = /^(8-K(\/A)?|NT 10-[QK]|10-[QK])$/;
const MAX_FILINGS = 30;
const EXCERPT = 700;
const MAX_STATEMENTS = 5;
/** The SEC allows 10 requests a second. */
const REQUEST_GAP = 120;
const TIMEOUT = 30_000;

/** The 8-K items that carry news: our words for each, and how the form's own heading ends. */
const ITEMS = {
  '1.01': ['major new agreement', 'Material Definitive Agreement'],
  '1.02': ['major agreement ended', 'Material Definitive Agreement'],
  '1.03': ['bankruptcy', 'Receivership'],
  '1.05': ['cyberattack', 'Cybersecurity Incidents'],
  '2.01': ['major purchase or sale completed', 'Disposition of Assets'],
  '2.03': ['new debt', 'Arrangement of a Registrant'],
  '2.04': ['debt due early', 'Off-Balance Sheet Arrangement'],
  '2.05': ['layoffs or closures', 'Disposal Activities'],
  '2.06': ['write-down', 'Material Impairments'],
  '3.01': ['stock listing problem', 'Transfer of Listing'],
  '4.01': ['auditor change', 'Certifying Accountant'],
  '4.02': ['past results can no longer be relied on', 'Completed Interim Review'],
  '5.01': ['change of control', 'Control of Registrant'],
  '5.02': ['executive or director change', 'Arrangements of Certain Officers'],
  '8.01': ['other news', 'Other Events']
};

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"', mdash: '-', ndash: '-', sect: '§', reg: '', trade: '' };

/** A filing's readable text, one line per paragraph. */
export function filingText(html) {
  return String(html)
    .replace(/<ix:header>[\s\S]*?<\/ix:header>/gi, ' ')
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|tr|li|h\d)>|<br\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (match, hex, code, name) => {
      if (name) return ENTITIES[name.toLowerCase()] ?? match;
      const point = hex ? parseInt(hex, 16) : Number(code);
      return point <= 0x10ffff ? String.fromCodePoint(point) : match;
    })
    .replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\u200b/g, '')
    .replace(/[^\S\n]+/g, ' ').replace(/ ?\n[ \n]*/g, '\n').trim();
}

const flat = text => text.replace(/\s+/g, ' ').trim();

/** The start of a text, cut at the end of a sentence where there is one. */
function excerpt(text, length = EXCERPT) {
  const clean = flat(text);
  if (clean.length <= length) return clean;
  const cut = clean.slice(0, length);
  const end = [...cut.matchAll(/(?<!\b[A-Z])[.;]"?(?= [A-Z])/g)].at(-1)?.index ?? -1; // not the full stop in "U.S. Government"
  return end > length / 2 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(' '))}...`;
}

const isRoutine = (item, body) => {
  const start = body.slice(0, 500);
  return /\bdeclared\b[^.]{0,120}\bdividend/i.test(start)
    || (['1.01', '1.02', '2.03'].includes(item) && /\brevolving\b/i.test(start))
    || (body.length < 400 && /\b(set forth|described|included|contained|incorporated)\b[^.]*\b(Item|above|below|reference)\b/i.test(body));
};

/** The news in an 8-K as { labels, text }, or null when every item is routine. */
export function currentReport(html) {
  // The last "Signatures" ends the news; an earlier one is only a line in a table of contents.
  const whole = filingText(html);
  const text = whole.slice(0, [...whole.matchAll(/\n\s*SIGNATURES?\b/gi)].at(-1)?.index);
  const found = new Map();
  // Some companies leave no space after the number: "Item 5.02Departure of Directors".
  for (const section of text.split(/\n(?=\s*Item\s+\d\.\d\d(?!\d))/i)) {
    const [heading, item] = section.match(/^\s*Item\s+(\d\.\d\d)(?!\d)[.:\s]*/i) ?? [];
    if (!ITEMS[item]) continue;
    const body = flat(section.slice(heading.length)
      .replace(new RegExp(`^[\\s\\S]{0,260}?${ITEMS[item][1].replace(/ /g, '\\s+')}s?[.:\\s]*`, 'i'), '')
      .split(/\n\s*(?:Cautionary|Forward[- ]Looking|Special Note)/i)[0]);
    if (body.length > (found.get(item)?.length ?? 60)) found.set(item, body);
  }
  const news = [...found].filter(([item, body]) => !isRoutine(item, body));
  if (!news.length) return null;
  const room = Math.max(300, Math.floor(EXCERPT * 1.5 / news.length));
  return { labels: news.map(([item]) => ITEMS[item][0]), text: news.map(([, body]) => excerpt(body, Math.min(room, EXCERPT))).join(' ') };
}

/** Why a report is late, from the notice's own explanation. */
export function lateNotice(html) {
  const text = flat(filingText(html));
  const reason = text.split(/could not be filed within the prescribed time period\.?/i).at(-1);
  return excerpt(reason.split(/PART IV\b/)[0]);
}

const TROUBLE = /subpoena|indict|investigat|material weakness|going concern|restatement|penalt|\bfine[sd]?\b|delist|event of default|class action|export control|not effective/i;
/** Warnings about what could happen, tax and expense commentary, and rewritten contracts are not news. */
const BOILERPLATE = /\b(could|may|might|would)\b|income tax|\btax (?:benefit|position|return|provision)|(?:driven|offset) by|(?:primarily|partially|largely|mainly) (?:due|attributed|reflect|comprised)|amend(?:ed|ment) and restate|premium or penalty|interest and penalties/i;
const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December';
const DATED = new RegExp(`\\b(${MONTHS})(?: \\d{1,2},)? (20\\d\\d)\\b`, 'g');
const AMOUNT = /[$€£] ?\d|\b(?:EUR|USD|GBP) \d/;
/** An event this long before the filing is background, not news. */
const RECENT_DAYS = 200;
/** Statements that are serious even without a date or an amount. */
const SERIOUS = /(?:is|are) reasonably possible and|\bnot effective\b|substantial doubt|identified (?:a )?material weakness|received (?:a )?subpoena|under investigation/i;

/** The same sentence with dates, periods, and amounts removed, so an updated number is not "new". */
const shape = sentence => sentence.toLowerCase()
  .replace(/\b(january|february|march|april|may|june|july|august|september|october|november|december|first|second|third|fourth|three|six|nine|twelve|quarter|months|fiscal|year)\b/g, '')
  .replace(/[^a-z]+/g, ' ').trim();
const sentences = text => text.split(/(?<=[.;])\s+(?=[A-Z])|\n/).map(flat).filter(sentence => sentence.length > 60 && sentence.length < 900);

/** The newest month a sentence names, as a time, or null when it names none. */
const newestDate = sentence => [...sentence.matchAll(DATED)].map(([, month, year]) => Date.parse(`${month} 28, ${year} UTC`)).sort((a, b) => b - a)[0] ?? null;

function weight(sentence) {
  return (SERIOUS.test(sentence) ? 4 : 0)
    + (/penalt|\bfine[sd]?\b|subpoena|indict/i.test(sentence) ? 2 : 0)
    + (/[$€£] ?\d[\d.,]* ?billion/.test(sentence) ? 2 : 0)
    + (/investigat|restatement|export control|event of default/i.test(sentence) ? 1 : 0);
}

/** Recent legal or accounting trouble in this report that the previous report did not have, most serious first. */
export function newTrouble(html, previousHtml, filedAt) {
  const before = new Set(sentences(filingText(previousHtml)).map(shape));
  const fresh = new Map();
  for (const sentence of sentences(filingText(html))) {
    const key = shape(sentence);
    if (before.has(key) || fresh.has(key) || !TROUBLE.test(sentence)) continue;
    const newest = newestDate(sentence);
    if (newest !== null && Date.parse(filedAt) - newest > RECENT_DAYS * 86_400_000) continue;
    if (!SERIOUS.test(sentence) && (BOILERPLATE.test(sentence) || (newest === null && !AMOUNT.test(sentence)))) continue;
    fresh.set(key, { sentence, weight: weight(sentence) });
  }
  // Two statements on one subject are enough; reports repeat themselves.
  const subjects = new Map();
  return [...fresh.values()].filter(item => item.weight > 0).sort((a, b) => b.weight - a.weight).filter(({ sentence }) => {
    const subject = sentence.match(TROUBLE)[0].toLowerCase();
    subjects.set(subject, (subjects.get(subject) ?? 0) + 1);
    return subjects.get(subject) <= 2;
  }).slice(0, MAX_STATEMENTS).map(item => excerpt(item.sentence, 350));
}

export const validContact = value => /^[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+$/.test(value ?? '');

/** Lists a company's recent filings and turns a new one into an item, or null when it has no news. */
export function createSecReader({ fetchImpl = fetch, contact, gap = REQUEST_GAP } = {}) {
  let last = 0;
  async function read(url) {
    const wait = last + gap - Date.now();
    if (wait > 0) await new Promise(done => setTimeout(done, wait));
    last = Date.now();
    const response = await fetchImpl(url, { headers: { 'user-agent': `research-agent/2.0 ${contact}` }, signal: AbortSignal.timeout(TIMEOUT) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.text();
  }

  return {
    async list(source) {
      const { filings } = JSON.parse(await read(`https://data.sec.gov/submissions/CIK${source.sec_cik}.json`));
      const recent = filings?.recent;
      if (!Array.isArray(recent?.form)) throw new Error('the SEC filing list changed format');
      const found = recent.form.map((form, i) => ({
        form, published_at: new Date(recent.acceptanceDateTime[i]).toISOString(),
        url: `https://www.sec.gov/Archives/edgar/data/${Number(source.sec_cik)}/${recent.accessionNumber[i].replaceAll('-', '')}/${recent.primaryDocument[i]}`
      })).filter(filing => FORMS.test(filing.form));
      if (!found.length) throw new Error('the SEC lists no readable filings');
      const reports = found.filter(filing => /^10-/.test(filing.form));
      return found.slice(0, MAX_FILINGS).map(filing => ({ ...filing, title: `${source.ticker} ${filing.form} filing`,
        previous: reports[reports.indexOf(filing) + 1]?.url ?? null }));
    },
    async read(source, filing) {
      const item = (what, description) => ({ title: `${source.ticker} ${filing.form} filing: ${what}`, description, published_at: filing.published_at });
      if (filing.form.startsWith('8-K')) {
        const news = currentReport(await read(filing.url));
        return news && item(news.labels.join(', '), news.text);
      }
      if (filing.form.startsWith('NT')) {
        return item(`its ${filing.form.endsWith('Q') ? 'quarterly' : 'annual'} report will be late`, lateNotice(await read(filing.url)));
      }
      if (!filing.previous) return null;
      const statements = newTrouble(await read(filing.url), await read(filing.previous), filing.published_at);
      return statements.length ? item('new statements about legal or accounting trouble since its last report', statements.join(' ')) : null;
    }
  };
}
