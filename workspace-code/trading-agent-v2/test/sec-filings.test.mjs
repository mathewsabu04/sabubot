import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWebsiteCollector, commitWebsiteState } from '../src/collection/website-collector.mjs';
import { createSecReader, currentReport, filingText, lateNotice, newTrouble, validContact } from '../src/collection/sec-filings.mjs';
import { loadConfig } from '../src/core/config.mjs';

const CONTACT = 'reader@example.com';
const source = { id: 'sec-xyz', name: 'XYZ Corp (SEC filings)', x_accounts: [], index_url: 'https://www.sec.gov/edgar/browse/?CIK=1234', ticker: 'XYZ', sec_cik: '0000001234' };
const page = (...lines) => `<html><style>p{}</style><ix:header>hidden</ix:header>${lines.map(line => `<p>${line}</p>`).join('')}</html>`;
const OFFICERS = 'Departure of Directors or Certain Officers; Election of Directors; Appointment of Certain Officers; Compensatory Arrangements of Certain Officers.';
const RESIGNED = 'On November 11, 2026, the Board of XYZ Corp accepted the resignation of Pat Lee as Chief Executive Officer, effective immediately, after a review of conduct.';
const eightK = (...lines) => page('FORM 8-K', ...lines, 'SIGNATURES', 'Pursuant to the requirements of the Act, signed by Sam Roe.');

test('an 8-K gives its news in the company\'s own words, without the form\'s headings or signatures', () => {
  assert.deepEqual(currentReport(eightK(`Item&#160;5.02.`, OFFICERS, RESIGNED)), { labels: ['executive or director change'], text: RESIGNED });
  // A table of contents names the items and the signatures before the real text.
  const contents = eightK('Item 5.02', 'SIGNATURES', '4', `Item 5.02 ${OFFICERS}`, RESIGNED);
  assert.equal(currentReport(contents).text, RESIGNED);
  const two = currentReport(eightK('Item 2.06 Material Impairments', 'On December 1, 2026, XYZ concluded that a $2.0 billion charge is required for its cloud unit.',
    `Item 5.02 ${OFFICERS}`, RESIGNED, 'Forward-Looking Statements', 'This report contains statements about the future.'));
  assert.deepEqual(two.labels, ['write-down', 'executive or director change']);
  assert.match(two.text, /\$2\.0 billion charge.*resignation of Pat Lee/);
  assert.doesNotMatch(two.text, /about the future|signed by/);
  const long = currentReport(eightK('Item 8.01 Other Events', `${RESIGNED} `.repeat(20))).text;
  assert.ok(long.length <= 700 && long.endsWith('conduct.'), 'a long item is cut at the end of a sentence');
  const country = currentReport(eightK('Item 8.01 Other Events', `${'XYZ has long worked with many partners abroad and at home, '.repeat(9)}and with the U.S. Government on ${'very '.repeat(60)}large orders.`)).text;
  assert.ok(country.endsWith('...'), 'the full stop in U.S. does not end a sentence');
});

test('an 8-K is read when its item number runs straight into the heading, as Supermicro writes it', () => {
  const joined = currentReport(eightK(`Item 5.02${OFFICERS}`, RESIGNED, 'Item 8.01Other Events', 'On December 1, 2026, XYZ said a regulator has opened an investigation into its exports.'));
  assert.deepEqual(joined.labels, ['executive or director change', 'other news']);
  assert.ok(joined.text.startsWith(RESIGNED));
  assert.match(joined.text, /opened an investigation/);
  // Routine items are still skipped, and a longer number is not an item.
  assert.equal(currentReport(eightK('Item 8.01Other Events', 'On December 9, 2026, the Board of XYZ declared a quarterly cash dividend of $0.72 per share on its common stock.')), null);
  assert.equal(currentReport(eightK('Item 5.021 Other matters', RESIGNED)), null);
});

test('routine 8-Ks are skipped: votes, bylaws, results pointers, dividends, credit lines, and cross-references', () => {
  const skipped = [
    ['Item 5.07 Submission of Matters to a Vote', 'Holders elected each of the ten nominees to the board of directors at the annual meeting held this week.'],
    ['Item 2.02 Results of Operations', 'XYZ issued a press release announcing results for the quarter, attached as Exhibit 99.1 to this report.'],
    ['Item 8.01 Other Events', 'On December 9, 2026, the Board of XYZ declared a quarterly cash dividend of $0.72 per share on its common stock.'],
    ['Item 1.02 Termination of a Material Definitive Agreement', 'XYZ replaced its existing revolving credit agreement with a new one with the same group of lending banks.'],
    ['Item 2.03 Creation of a Direct Financial Obligation or an Obligation under an Off-Balance Sheet Arrangement of a Registrant', 'The information set forth in Item 1.01 above is incorporated by reference into this item in full.']
  ];
  for (const lines of skipped) assert.equal(currentReport(eightK(...lines)), null, lines[0]);
  assert.equal(currentReport(page('Quarterly slides')), null);
});

test('a late notice gives the reason, not the form\'s own instructions', () => {
  const notice = lateNotice(page('PART III - NARRATIVE', 'State below why the report could not be filed within the prescribed time period.',
    'XYZ cannot file on time because its Board began an investigation on November 8, 2026.', 'PART IV - OTHER INFORMATION', 'Name and telephone number'));
  assert.equal(notice, 'XYZ cannot file on time because its Board began an investigation on November 8, 2026.');
});

test('a quarterly report gives only recent trouble its last report did not have', () => {
  const same = 'On October 1, 2026, the Department of Commerce issued a subpoena to the company about its exports.';
  const before = page('In the quarter we accrued penalties of $10 million for the storage matter with the state regulator.', same.replace('October 1, 2026', 'July 2, 2026'));
  const now = page(
    'In the quarter we accrued penalties of $14 million for the storage matter with the state regulator.', same,
    'We believe potential fines related to this export matter are reasonably possible and could be material.',
    'On October 21, 2026, the court issued an order imposing a civil penalty in the amount of $25 billion on us.',
    'Any violation could result in fines of $1 million and penalties that would harm our business and results.',
    'In December 2023, the European Commission opened a formal investigation into the company and one subsidiary.',
    'The total accrued interest and penalties were $691 million as of the end of the most recent fiscal year.',
    'Gross margin was 54%, where the increase was driven by the absence of $800 million of export control charges.',
    'Revenue grew to $9 billion in the quarter on strong demand for accelerators from all of our customers.'
  );
  const found = newTrouble(now, before, '2026-12-09T21:00:00Z');
  assert.equal(found.length, 2, found.join('\n'));
  assert.match(found[0], /reasonably possible/);
  assert.match(found[1], /\$25 billion/);
  assert.deepEqual(newTrouble(now, now, '2026-12-09T21:00:00Z'), []);
});

test('filing text drops hidden data and decodes the characters filings use', () => {
  assert.equal(filingText('<ix:header>secret</ix:header><p>XYZ&#8217;s  &ldquo;plan&rdquo;&nbsp;is &#x24;5</p><p>Next</p>'), 'XYZ\'s "plan" is $5\nNext');
});

/** A fake SEC: one company's filings, newest first, as [form, time, name, html]. */
function fakeSec(filings, { fail = [] } = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, agent: options.headers['user-agent'] });
    const name = url.split('/').at(-1);
    if (fail.includes(name)) return { ok: false, status: 503, text: async () => '' };
    if (url.startsWith('https://data.sec.gov/submissions/')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ filings: { recent: {
        form: filings.map(row => row[0]), acceptanceDateTime: filings.map(row => row[1]), accessionNumber: filings.map((row, i) => `0001-26-${filings.length - i}`), primaryDocument: filings.map(row => row[2]) } } }) };
    }
    const filing = filings.find(row => row[2] === name);
    return filing ? { ok: true, status: 200, text: async () => filing[3] } : { ok: false, status: 404, text: async () => '' };
  };
  return Object.assign(fetchImpl, { calls });
}
const old = [['10-Q', '2026-08-26T20:00:00.000Z', 'q2.htm', page('Nothing new here.')], ['4', '2026-08-01T20:00:00.000Z', 'insider.xml', '']];
const news = ['8-K', '2026-11-12T13:00:00.000Z', 'ceo.htm', eightK(`Item 5.02 ${OFFICERS}`, RESIGNED)];
const vote = ['8-K', '2026-11-13T13:00:00.000Z', 'vote.htm', eightK('Item 5.07 Submission of Matters to a Vote', 'Holders elected each of the ten nominees to the board of directors.')];
const late = ['NT 10-Q', '2026-12-04T13:00:00.000Z', 'late.htm', page('why it could not be filed within the prescribed time period.', 'XYZ is still investigating.')];
const quarter = ['10-Q', '2026-12-09T21:00:00.000Z', 'q3.htm', page('We believe potential fines related to this export matter are reasonably possible and could be material.')];

test('the first run only records a company\'s filings; later runs return new ones with news, dated and linked', async () => {
  const statePath = join(await mkdtemp(join(tmpdir(), 'sec-')), 'state.json');
  const run = async filings => {
    const fetchImpl = fakeSec(filings);
    const result = await createWebsiteCollector({ fetchImpl, statePath, secContact: CONTACT, secRequestGap: 0 }).collect({ sources: [source] });
    await commitWebsiteState(statePath, result.next_state);
    return { ...result, calls: fetchImpl.calls };
  };
  const first = await run(old);
  assert.deepEqual([first.items, first.baseline_sources, first.errors, first.calls.length], [[], ['sec-xyz'], [], 1]);

  const second = await run([quarter, late, vote, news, ...old]);
  assert.deepEqual(second.items.map(item => item.title), [
    'XYZ 10-Q filing: new statements about legal or accounting trouble since its last report',
    'XYZ NT 10-Q filing: its quarterly report will be late',
    'XYZ 8-K filing: executive or director change'
  ], 'the shareholder vote is read and left out');
  const [q, , ceo] = second.items;
  assert.match(q.description, /reasonably possible and could be material/);
  assert.deepEqual([ceo.description, ceo.published_at, ceo.source_name], [RESIGNED, '2026-11-12T13:00:00.000Z', 'XYZ Corp (SEC filings)']);
  assert.equal(ceo.url, 'https://www.sec.gov/Archives/edgar/data/1234/0001263/ceo.htm');
  assert.ok(second.calls.some(call => call.url.endsWith('/q2.htm')), 'the previous quarterly report is read to compare');
  assert.ok(!second.calls.some(call => call.url.endsWith('insider.xml')), 'insider forms are never opened');
  assert.deepEqual((await run([quarter, late, vote, news, ...old])).items, [], 'nothing comes back twice');
});

test('a filing that fails to load is reported and tried again on the next run', async () => {
  const statePath = join(await mkdtemp(join(tmpdir(), 'sec-')), 'state.json');
  const collect = options => createWebsiteCollector({ fetchImpl: fakeSec([news, ...old], options), statePath, secContact: CONTACT, secRequestGap: 0 }).collect({ sources: [source] });
  await commitWebsiteState(statePath, { 'sec-xyz': { seen_urls: ['https://www.sec.gov/Archives/edgar/data/1234/000126-old/q2.htm'] } });
  const failed = await collect({ fail: ['ceo.htm', 'q2.htm'] });
  assert.equal(failed.items.length, 0);
  assert.match(failed.errors.join('\n'), /sec-xyz article .*ceo\.htm: HTTP 503/);
  await commitWebsiteState(statePath, failed.next_state);
  assert.deepEqual((await collect()).items.map(item => item.title), ['XYZ 8-K filing: executive or director change']);
});

test('without a contact email no filing is requested, one line says why, and every other site is still read', async () => {
  const statePath = join(await mkdtemp(join(tmpdir(), 'sec-')), 'state.json');
  const kept = { 'sec-xyz': { seen_urls: ['https://www.sec.gov/seen'] } };
  await commitWebsiteState(statePath, kept);
  const site = { id: 'site', name: 'Site', x_accounts: [], index_url: 'https://example.com/news/', include_path_prefixes: ['/news/'] };
  for (const secContact of [undefined, '', 'not-an-email']) {
    const asked = [];
    const fetchImpl = async url => { asked.push(url); return { ok: true, status: 200, text: async () => '<a href="/news/one">One story</a>' }; };
    const result = await createWebsiteCollector({ fetchImpl, statePath, secContact }).collect({ sources: [source, { ...source, id: 'sec-abc' }, site] });
    assert.deepEqual(asked, ['https://example.com/news/']);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0], /^SEC filings for 2 companies were not read: add SEC_CONTACT_EMAIL/);
    assert.deepEqual(result.next_state['sec-xyz'], kept['sec-xyz'], 'what was already seen is kept');
  }
  assert.deepEqual([validContact(CONTACT), validContact('a b@c.d'), validContact('x@y')], [true, false, false]);
});

test('the contact email goes only to the SEC, and never into results, errors, or saved state', async () => {
  const statePath = join(await mkdtemp(join(tmpdir(), 'sec-')), 'state.json');
  await commitWebsiteState(statePath, { 'sec-xyz': { seen_urls: ['https://www.sec.gov/seen'] }, site: { seen_urls: ['https://example.com/seen'] } });
  const sec = fakeSec([news, late, ...old], { fail: ['late.htm'] });
  const others = [];
  const fetchImpl = async (url, options) => {
    if (/^https:\/\/(www|data)\.sec\.gov\//.test(url)) return sec(url, options);
    others.push(options.headers['user-agent']);
    return { ok: true, status: 200, text: async () => '<a href="/news/one">One story</a>' };
  };
  const site = { id: 'site', name: 'Site', x_accounts: [], index_url: 'https://example.com/news/', include_path_prefixes: ['/news/'] };
  const result = await createWebsiteCollector({ fetchImpl, statePath, secContact: CONTACT, secRequestGap: 0 }).collect({ sources: [source, site] });
  assert.ok(sec.calls.length > 2 && sec.calls.every(call => call.agent === `research-agent/2.0 ${CONTACT}`));
  assert.ok(others.length && others.every(agent => agent === 'research-agent/2.0 (+official website monitoring)'));
  assert.ok(result.errors.length && result.items.length);
  assert.ok(!JSON.stringify(result).includes(CONTACT));
});

test('requests to the SEC are spaced out', async () => {
  const reader = createSecReader({ fetchImpl: fakeSec(old), contact: CONTACT, gap: 40 });
  const started = Date.now();
  for (let i = 0; i < 4; i += 1) await reader.list(source);
  assert.ok(Date.now() - started >= 115, 'three gaps of 40 ms');
  await assert.rejects(createSecReader({ fetchImpl: async () => ({ ok: true, text: async () => '{}' }), contact: CONTACT, gap: 0 }).list(source), /changed format/);
});

test('the configured companies each have one SEC number and ticker', async () => {
  const { websites } = await loadConfig();
  const companies = websites.filter(site => site.sec_cik);
  assert.equal(companies.length, 20);
  for (const key of ['ticker', 'sec_cik']) assert.equal(new Set(companies.map(site => site[key])).size, 20, key);
  for (const site of companies) assert.equal(site.index_url, `https://www.sec.gov/edgar/browse/?CIK=${Number(site.sec_cik)}`);
  assert.doesNotMatch(await readFile('config/websites.json', 'utf8'), /@/, 'no email address in the shared list');
});

test('a mistyped SEC number or a missing ticker is refused when the list loads', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sec-config-'));
  await cp('config', join(root, 'config'), { recursive: true });
  const load = async change => {
    await writeFile(join(root, 'config/websites.json'), JSON.stringify({ schema_version: 1, sources: [{ ...source, ...change }] }));
    return loadConfig({ root });
  };
  assert.equal((await load({})).websites.length, 1);
  await assert.rejects(load({ sec_cik: '1234' }), /sec-xyz needs a 10-digit sec_cik and a ticker/);
  await assert.rejects(load({ ticker: undefined }), /sec-xyz needs a 10-digit sec_cik and a ticker/);
});
