import { decideTicker, explainDecision } from './decision.mjs';
import { SIGNAL_DIRECTIONS } from './signal.mjs';

export const SUMMARY_DECISIONS = Object.freeze(['BUY', 'SELL', 'NO_ACTION']);

const JUDGMENT_FIELDS = Object.freeze([
  'ticker',
  'company',
  'exactNews',
  'disclosedInvestments',
  'evidenceForDecision',
  'contradictionsRisksMissingInformation',
  'decisionRationale',
]);
const NEWS_FIELDS = Object.freeze(['postId', 'sourceUrl', 'detail']);
const INVESTMENT_FIELDS = Object.freeze(['postId', 'sourceUrl', 'commitment']);
const EVIDENCE_FIELDS = Object.freeze(['postId', 'sourceUrl', 'detail']);
const ISSUE_FIELDS = Object.freeze(['kind', 'detail', 'postIds']);
const ISSUE_KINDS = Object.freeze(['contradiction', 'risk', 'missing-information']);
const DIRECTION_SET = new Set(SIGNAL_DIRECTIONS);
const DECISION_SET = new Set(SUMMARY_DECISIONS);
const ISSUE_KIND_SET = new Set(ISSUE_KINDS);

/**
 * Create the Summary sub-agent stage.
 *
 * The decision rule in decision.mjs sets each ticker's BUY / SELL / NO_ACTION
 * label from the validated signals. The supplied provider writes one grounded
 * explanation per ticker; this stage validates every source reference, attaches
 * the validated signals, and never executes trades.
 */
export function createSummarySubagent({ judgmentProvider } = {}) {
  if (typeof judgmentProvider !== 'function') {
    throw new TypeError('judgmentProvider must be an async or synchronous function');
  }

  return Object.freeze({
    async summarize(signalResult) {
      const contexts = buildTickerContexts(signalResult);
      const summaries = [];

      for (const context of contexts) {
        const rawJudgment = await judgmentProvider(context);
        const judgment = validateSummaryJudgment(rawJudgment, context);
        summaries.push(deepFreeze({
          ticker: context.ticker,
          company: context.company,
          exactNews: judgment.exactNews,
          disclosedInvestments: judgment.disclosedInvestments,
          evidenceForDecision: judgment.evidenceForDecision,
          signals: context.signals,
          contradictionsRisksMissingInformation:
            judgment.contradictionsRisksMissingInformation,
          decision: context.decision,
          decisionRule: context.decisionRule,
          decisionRationale: judgment.decisionRationale,
          sourcePosts: context.sourcePosts.map(({
            postId,
            sourceUrl,
            text,
            sourceName,
            rankScore,
            rankVerdict,
          }) => ({
            postId,
            sourceUrl,
            text,
            sourceName,
            rankScore,
            rankVerdict,
          })),
        }));
      }

      const result = deepFreeze({
        summaries,
        stats: {
          tickersSummarized: summaries.length,
          buy: summaries.filter((item) => item.decision === 'BUY').length,
          sell: summaries.filter((item) => item.decision === 'SELL').length,
          noAction: summaries.filter((item) => item.decision === 'NO_ACTION').length,
        },
      });

      return deepFreeze({
        ...result,
        markdown: renderSummaryMarkdown(result),
      });
    },
  });
}

/** Validate one provider judgment against the exact ticker context it received. */
export function validateSummaryJudgment(judgment, context) {
  assertPlainObject(judgment, 'summary judgment');
  assertExactFields(judgment, JUDGMENT_FIELDS, 'summary judgment');
  validateContext(context);

  const ticker = requireNonEmptyString(judgment.ticker, 'summary judgment.ticker');
  const company = requireNonEmptyString(judgment.company, 'summary judgment.company');
  if (ticker !== context.ticker || company !== context.company) {
    throw new Error('summary judgment ticker and company must exactly match its ticker context');
  }

  const exactNews = validateReferencedArray(
    judgment.exactNews,
    NEWS_FIELDS,
    'detail',
    'summary judgment.exactNews',
    context,
  );
  const expectedNewsPosts = new Set(context.sourcePosts.map((source) => source.postId));
  const actualNewsPosts = new Set(exactNews.map((item) => item.postId));
  if (
    exactNews.length !== expectedNewsPosts.size ||
    [...expectedNewsPosts].some((postId) => !actualNewsPosts.has(postId))
  ) {
    throw new Error('summary judgment.exactNews must cover every source post exactly once');
  }

  const disclosedInvestments = validateReferencedArray(
    judgment.disclosedInvestments,
    INVESTMENT_FIELDS,
    'commitment',
    'summary judgment.disclosedInvestments',
    context,
    { allowEmpty: true, uniquePostIds: false },
  );
  const evidenceForDecision = validateReferencedArray(
    judgment.evidenceForDecision,
    EVIDENCE_FIELDS,
    'detail',
    'summary judgment.evidenceForDecision',
    context,
  );

  if (!Array.isArray(judgment.contradictionsRisksMissingInformation)) {
    throw new TypeError(
      'summary judgment.contradictionsRisksMissingInformation must be an array',
    );
  }
  const knownPostIds = new Set(context.sourcePosts.map((source) => source.postId));
  const contradictionsRisksMissingInformation =
    judgment.contradictionsRisksMissingInformation.map((rawIssue, index) => {
      const path = `summary judgment.contradictionsRisksMissingInformation[${index}]`;
      assertPlainObject(rawIssue, path);
      assertExactFields(rawIssue, ISSUE_FIELDS, path);
      if (!ISSUE_KIND_SET.has(rawIssue.kind)) {
        throw new RangeError(`${path}.kind must be one of: ${ISSUE_KINDS.join(', ')}`);
      }
      if (!Array.isArray(rawIssue.postIds)) {
        throw new TypeError(`${path}.postIds must be an array`);
      }
      const postIds = rawIssue.postIds.map((postId, postIndex) => {
        const normalized = requireNonEmptyString(postId, `${path}.postIds[${postIndex}]`);
        if (!knownPostIds.has(normalized)) {
          throw new Error(`${path}.postIds[${postIndex}] does not reference ticker evidence`);
        }
        return normalized;
      });
      if (new Set(postIds).size !== postIds.length) {
        throw new Error(`${path}.postIds must not contain duplicates`);
      }
      return deepFreeze({
        kind: rawIssue.kind,
        detail: requireNonEmptyString(rawIssue.detail, `${path}.detail`),
        postIds,
      });
    });

  return deepFreeze({
    ticker,
    company,
    exactNews,
    disclosedInvestments,
    evidenceForDecision,
    contradictionsRisksMissingInformation,
    decisionRationale: requireNonEmptyString(
      judgment.decisionRationale,
      'summary judgment.decisionRationale',
    ),
  });
}

/** Render validated ticker summaries in stable ticker order. */
export function renderSummaryMarkdown(summaryResult) {
  assertPlainObject(summaryResult, 'summaryResult');
  if (!Array.isArray(summaryResult.summaries)) {
    throw new TypeError('summaryResult.summaries must be an array');
  }
  if (summaryResult.summaries.length === 0) {
    return '# Analysis Summary\n\nNo publicly traded stock signals were available to summarize.\n';
  }

  return summaryResult.summaries
    .map((summary) => renderTickerSummaryMarkdown(summary).trimEnd())
    .join('\n\n---\n\n') + '\n';
}

export function renderTickerSummaryMarkdown(summary) {
  validateRenderableSummary(summary);
  const signalItems = SIGNAL_DIRECTIONS.flatMap((direction) =>
    summary.signals[direction].map((item) => ({ ...item, direction })));
  const lines = [
    `# ${escapeMarkdown(summary.ticker)} — ${escapeMarkdown(summary.company)}`,
    '',
    '## Exact news and what happened',
  ];

  for (const [index, item] of summary.exactNews.entries()) {
    lines.push(
      '',
      escapeMarkdown(item.detail),
      '',
      markdownLink('Open the post', item.sourceUrl, `each summary.exactNews[${index}].sourceUrl`),
    );
  }

  lines.push(
    '',
    '## Decision',
    '',
    `**Decision:** ${summary.decision}`,
    '',
    `**Rule:** ${escapeMarkdown(summary.decisionRule)}`,
    '',
    `**Why:** ${escapeMarkdown(summary.decisionRationale)}`,
    '',
    '## Signals',
  );

  for (const [index, item] of signalItems.entries()) {
    lines.push(
      '',
      markdownLink(
        `Post ${item.postId}`,
        item.sourceUrl,
        `each summary signal item[${index}].sourceUrl`,
      ),
      '',
      `**Direction:** ${item.direction} · **Strength:** ${item.strength}/5 · **Confirmed:** ${item.confirmed ? 'Yes' : 'No'}`,
      '',
      `**Why:** ${escapeMarkdown(item.why)}`,
    );
  }

  return `${lines.join('\n')}\n`;
}

function buildTickerContexts(signalResult) {
  assertPlainObject(signalResult, 'signalResult');
  if (!Array.isArray(signalResult.signals)) {
    throw new TypeError('signalResult.signals must be an array');
  }

  const seenPosts = new Set();
  const contextMap = new Map();
  for (const [index, signal] of signalResult.signals.entries()) {
    const path = `signalResult.signals[${index}]`;
    assertPlainObject(signal, path);
    const postId = requireNonEmptyString(signal.postId, `${path}.postId`);
    if (seenPosts.has(postId)) throw new Error(`signalResult has duplicate postId ${postId}`);
    seenPosts.add(postId);
    if (typeof signal.stockRelevant !== 'boolean') {
      throw new TypeError(`${path}.stockRelevant must be a boolean`);
    }
    if (!Array.isArray(signal.stockImpacts)) {
      throw new TypeError(`${path}.stockImpacts must be an array`);
    }
    if (signal.stockRelevant !== (signal.stockImpacts.length > 0)) {
      throw new Error(`${path}.stockRelevant must agree with stockImpacts`);
    }
    assertPlainObject(signal.post, `${path}.post`);
    const sourceUrl = validateSourceUrl(signal.post.url, `${path}.post.url`);
    const whatHappened = requireNonEmptyString(signal.whatHappened, `${path}.whatHappened`);

    for (const [impactIndex, impact] of signal.stockImpacts.entries()) {
      const impactPath = `signal ${postId}.stockImpacts[${impactIndex}]`;
      assertPlainObject(impact, impactPath);
      const company = requireNonEmptyString(impact.company, `${impactPath}.company`);
      const ticker = requireNonEmptyString(impact.ticker, `${impactPath}.ticker`);
      if (!DIRECTION_SET.has(impact.direction)) {
        throw new RangeError(`${impactPath}.direction must be one of: ${SIGNAL_DIRECTIONS.join(', ')}`);
      }
      validateScore(impact.strength, `${impactPath}.strength`);
      if (typeof impact.confirmed !== 'boolean') {
        throw new TypeError(`${impactPath}.confirmed must be a boolean`);
      }
      const why = requireNonEmptyString(impact.why, `${impactPath}.why`);

      let context = contextMap.get(ticker);
      if (!context) {
        context = {
          ticker,
          company,
          sourcePosts: [],
          signals: { bullish: [], bearish: [], neutral: [] },
        };
        contextMap.set(ticker, context);
      } else if (context.company !== company) {
        throw new Error(`ticker ${ticker} has conflicting company names`);
      }
      if (!context.sourcePosts.some((source) => source.postId === postId)) {
        const rankScore = signal.post.rank_score;
        if (rankScore !== null && rankScore !== undefined &&
            (typeof rankScore !== 'number' || !Number.isFinite(rankScore))) {
          throw new TypeError(`signal ${postId}.post.rank_score must be numeric or null`);
        }
        context.sourcePosts.push(deepFreeze({
          postId,
          sourceUrl,
          text: requireNonEmptyString(signal.post.text, `signal ${postId}.post.text`),
          whatHappened,
          sourceName: String(signal.post.author_handle || signal.post.source_name || '').trim() || null,
          rankScore: rankScore ?? null,
          rankVerdict: String(signal.post.rank_verdict || '').trim() || null,
        }));
      }
      context.signals[impact.direction].push(deepFreeze({
        postId,
        sourceUrl,
        whatHappened,
        strength: impact.strength,
        confirmed: impact.confirmed,
        why,
      }));
    }
  }

  return [...contextMap.values()]
    .sort((left, right) => left.ticker.localeCompare(right.ticker))
    .map((context) => deepFreeze({
      ...context,
      decision: decideTicker(context.signals),
      decisionRule: explainDecision(context.signals),
    }));
}

function validateReferencedArray(
  value,
  expectedFields,
  detailField,
  path,
  context,
  { allowEmpty = false, uniquePostIds = true } = {},
) {
  if (!Array.isArray(value)) throw new TypeError(`${path} must be an array`);
  if (!allowEmpty && value.length === 0) throw new TypeError(`${path} must not be empty`);
  const sourceByPost = new Map(context.sourcePosts.map((source) => [source.postId, source]));
  const seen = new Set();
  return Object.freeze(value.map((rawItem, index) => {
    const itemPath = `${path}[${index}]`;
    assertPlainObject(rawItem, itemPath);
    assertExactFields(rawItem, expectedFields, itemPath);
    const postId = requireNonEmptyString(rawItem.postId, `${itemPath}.postId`);
    const sourceUrl = validateSourceUrl(rawItem.sourceUrl, `${itemPath}.sourceUrl`);
    const source = sourceByPost.get(postId);
    if (!source || source.sourceUrl !== sourceUrl) {
      throw new Error(`${itemPath} must exactly reference a source post and URL for this ticker`);
    }
    if (uniquePostIds && seen.has(postId)) {
      throw new Error(`${path} must not reference the same post more than once`);
    }
    seen.add(postId);
    return deepFreeze({
      postId,
      sourceUrl,
      [detailField]: requireNonEmptyString(rawItem[detailField], `${itemPath}.${detailField}`),
    });
  }));
}

function validateContext(context) {
  assertPlainObject(context, 'ticker context');
  requireNonEmptyString(context.ticker, 'ticker context.ticker');
  requireNonEmptyString(context.company, 'ticker context.company');
  if (!Array.isArray(context.sourcePosts) || context.sourcePosts.length === 0) {
    throw new TypeError('ticker context.sourcePosts must be a non-empty array');
  }
  if (!DECISION_SET.has(context.decision)) {
    throw new RangeError(`ticker context.decision must be one of: ${SUMMARY_DECISIONS.join(', ')}`);
  }
}

function validateRenderableSummary(summary) {
  assertPlainObject(summary, 'each summary');
  requireNonEmptyString(summary.ticker, 'each summary.ticker');
  requireNonEmptyString(summary.company, 'each summary.company');
  if (!DECISION_SET.has(summary.decision)) {
    throw new RangeError(`each summary.decision must be one of: ${SUMMARY_DECISIONS.join(', ')}`);
  }
  requireNonEmptyString(summary.decisionRule, 'each summary.decisionRule');
  requireNonEmptyString(summary.decisionRationale, 'each summary.decisionRationale');
  for (const field of [
    'exactNews',
    'disclosedInvestments',
    'evidenceForDecision',
    'contradictionsRisksMissingInformation',
    'sourcePosts',
  ]) {
    if (!Array.isArray(summary[field])) throw new TypeError(`each summary.${field} must be an array`);
  }
  if (summary.exactNews.length === 0) {
    throw new TypeError('each summary.exactNews must not be empty');
  }
  const newsByPost = new Map();
  for (const [index, item] of summary.exactNews.entries()) {
    const path = `each summary.exactNews[${index}]`;
    assertPlainObject(item, path);
    const postId = requireNonEmptyString(item.postId, `${path}.postId`);
    if (newsByPost.has(postId)) throw new Error('each summary.exactNews must not repeat a postId');
    newsByPost.set(postId, validateSourceUrl(item.sourceUrl, `${path}.sourceUrl`));
    requireNonEmptyString(item.detail, `${path}.detail`);
  }
  assertPlainObject(summary.signals, 'each summary.signals');
  assertExactFields(summary.signals, SIGNAL_DIRECTIONS, 'each summary.signals');
  const signalPostIds = new Set();
  for (const direction of SIGNAL_DIRECTIONS) {
    if (!Array.isArray(summary.signals[direction])) {
      throw new TypeError(`each summary.signals.${direction} must be an array`);
    }
    for (const [index, item] of summary.signals[direction].entries()) {
      const path = `each summary.signals.${direction}[${index}]`;
      assertPlainObject(item, path);
      const postId = requireNonEmptyString(item.postId, `${path}.postId`);
      if (signalPostIds.has(postId)) {
        throw new Error(`each summary has duplicate signal postId ${postId}`);
      }
      signalPostIds.add(postId);
      const sourceUrl = validateSourceUrl(item.sourceUrl, `${path}.sourceUrl`);
      if (newsByPost.get(postId) !== sourceUrl) {
        throw new Error(`${path} must match an exact-news post and URL`);
      }
      validateScore(item.strength, `${path}.strength`);
      if (typeof item.confirmed !== 'boolean') {
        throw new TypeError(`${path}.confirmed must be a boolean`);
      }
      requireNonEmptyString(item.why, `${path}.why`);
    }
  }
  if (signalPostIds.size === 0) {
    throw new TypeError('each summary must contain at least one signal item');
  }
  if (
    signalPostIds.size !== newsByPost.size ||
    [...newsByPost.keys()].some((postId) => !signalPostIds.has(postId))
  ) {
    throw new Error('each summary requires one-to-one exact-news and signal coverage');
  }
}

function markdownLink(label, sourceUrl, path) {
  return `[${escapeMarkdown(label)}](<${validateSourceUrl(sourceUrl, path)}>)`;
}

function escapeMarkdown(value) {
  return String(value)
    .replace(/\r\n?|\n/gu, ' ')
    .replace(/[\\`*_{}\[\]<>|]/gu, '\\$&')
    .replace(/^(\s*)([#>+\-])/u, '$1\\$2')
    .replace(/^(\s*\d+)([.)])\s/u, '$1\\$2 ');
}

function validateSourceUrl(value, path) {
  const text = requireNonEmptyString(value, path);
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new TypeError(`${path} must be a valid HTTP or HTTPS URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new TypeError(`${path} must be a valid HTTP or HTTPS URL`);
  }
  return url.href;
}

function validateScore(value, path) {
  if (!Number.isInteger(value)) throw new TypeError(`${path} must be an integer from 0 to 5`);
  if (value < 0 || value > 5) throw new RangeError(`${path} must be an integer from 0 to 5`);
  return value;
}

function assertPlainObject(value, path) {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new TypeError(`${path} must be a plain object`);
  }
}

function assertExactFields(value, expectedFields, path) {
  const expected = new Set(expectedFields);
  for (const key of Object.keys(value)) {
    if (!expected.has(key)) throw new TypeError(`${path}.${key} is not a recognized field`);
  }
  for (const key of expectedFields) {
    if (!Object.hasOwn(value, key)) throw new TypeError(`${path}.${key} is required`);
  }
}

function requireNonEmptyString(value, path) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(`${path} must be a non-empty string`);
  }
  return value.trim();
}

function deepFreeze(value) {
  if (Array.isArray(value)) return Object.freeze(value.map(deepFreeze));
  if (value !== null && typeof value === 'object') {
    return Object.freeze(Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, deepFreeze(child)]),
    ));
  }
  return value;
}
