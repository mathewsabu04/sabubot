import { EVIDENCE_CONCLUSIONS } from './conviction.mjs';
import { SIGNAL_DIRECTIONS } from './signal.mjs';

export const SUMMARY_DECISIONS = Object.freeze(['BUY', 'SELL', 'NO_ACTION']);

const SCORE_FIELDS = Object.freeze([
  'materialImpact',
  'truthConfidence',
  'meaningfulnessConfidence',
  'decisionEvidenceStrength',
]);
const JUDGMENT_FIELDS = Object.freeze([
  'ticker',
  'company',
  'exactNews',
  'disclosedInvestments',
  'evidenceForDecision',
  'contradictionsRisksMissingInformation',
  'decision',
  'decisionRationale',
]);
const NEWS_FIELDS = Object.freeze(['postId', 'sourceUrl', 'detail']);
const INVESTMENT_FIELDS = Object.freeze(['postId', 'sourceUrl', 'commitment']);
const EVIDENCE_FIELDS = Object.freeze(['postId', 'sourceUrl', 'detail']);
const ISSUE_FIELDS = Object.freeze(['kind', 'detail', 'postIds']);
const ASSESSMENT_FIELDS = Object.freeze([
  'postId',
  'company',
  'ticker',
  'signalDirection',
  'signalStrength',
  'scores',
  'evidenceConclusion',
  'requiresConfirmation',
  'rationale',
]);
const ISSUE_KINDS = Object.freeze(['contradiction', 'risk', 'missing-information']);
const DIRECTION_SET = new Set(SIGNAL_DIRECTIONS);
const CONCLUSION_SET = new Set(EVIDENCE_CONCLUSIONS);
const DECISION_SET = new Set(SUMMARY_DECISIONS);
const ISSUE_KIND_SET = new Set(ISSUE_KINDS);

/**
 * Create the Summary sub-agent stage.
 *
 * The supplied provider writes one grounded judgment for each distinct ticker.
 * This stage validates every source reference and decision, attaches the
 * already-validated signal and conviction evidence, and never executes trades.
 */
export function createSummarySubagent({ judgmentProvider } = {}) {
  if (typeof judgmentProvider !== 'function') {
    throw new TypeError('judgmentProvider must be an async or synchronous function');
  }

  return Object.freeze({
    async summarize(signalResult, convictionResult) {
      const contexts = buildTickerContexts(signalResult, convictionResult);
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
          decision: judgment.decision,
          decisionRationale: judgment.decisionRationale,
          sourcePosts: context.sourcePosts.map(({ postId, sourceUrl }) => ({
            postId,
            sourceUrl,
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

  if (!DECISION_SET.has(judgment.decision)) {
    throw new RangeError(
      `summary judgment.decision must be one of: ${SUMMARY_DECISIONS.join(', ')}`,
    );
  }
  const conclusions = context.convictionAssessments.map(
    (assessment) => assessment.evidenceConclusion,
  );
  if (judgment.decision === 'BUY' && !conclusions.includes('supports-buy')) {
    throw new Error('summary judgment.decision BUY requires a supports-buy conviction assessment');
  }
  if (judgment.decision === 'SELL' && !conclusions.includes('supports-sell')) {
    throw new Error('summary judgment.decision SELL requires a supports-sell conviction assessment');
  }

  return deepFreeze({
    ticker,
    company,
    exactNews,
    disclosedInvestments,
    evidenceForDecision,
    contradictionsRisksMissingInformation,
    decision: judgment.decision,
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

  const lines = [
    '# Analysis Summary',
    '',
    '> Decision support only. No order was placed, sized, timed, or sent to a broker.',
  ];

  for (const summary of summaryResult.summaries) {
    validateRenderableSummary(summary);
    lines.push(
      '',
      `## ${escapeMarkdown(summary.ticker)} — ${escapeMarkdown(summary.company)}`,
      '',
      `**Decision:** ${summary.decision} (decision support only)`,
      '',
      `**Decision rationale:** ${escapeMarkdown(summary.decisionRationale)}`,
      '',
      '### Exact news / what happened',
      '',
      ...summary.exactNews.map((item) =>
        `- ${escapeMarkdown(item.detail)} — ${sourceLink(item)}`,
      ),
      '',
      '### Disclosed investments or capital commitments',
      '',
      ...(summary.disclosedInvestments.length === 0
        ? ['- None disclosed in the supplied evidence.']
        : summary.disclosedInvestments.map((item) =>
          `- ${escapeMarkdown(item.commitment)} — ${sourceLink(item)}`,
        )),
      '',
      '### Evidence that led to the decision',
      '',
      ...summary.evidenceForDecision.map((item) =>
        `- ${escapeMarkdown(item.detail)} — ${sourceLink(item)}`,
      ),
      '',
      '### Signals',
    );

    for (const direction of SIGNAL_DIRECTIONS) {
      const label = `${direction[0].toUpperCase()}${direction.slice(1)}`;
      lines.push('', `#### ${label}`, '');
      const items = summary.signals[direction];
      if (items.length === 0) {
        lines.push('- None.');
      } else {
        lines.push(...items.map((item) =>
          `- Strength ${item.strength}/5; ${escapeMarkdown(item.why)} ` +
          `(conviction: ${escapeMarkdown(item.evidenceConclusion)}) — ${sourceLink(item)}`,
        ));
      }
    }

    lines.push('', '### Contradictions, risks, and missing information', '');
    if (summary.contradictionsRisksMissingInformation.length === 0) {
      lines.push('- None identified in the supplied evidence.');
    } else {
      lines.push(...summary.contradictionsRisksMissingInformation.map((issue) => {
        const sources = issue.postIds.length === 0
          ? ''
          : ` — sources: ${issue.postIds.map((postId) => {
            const source = summary.sourcePosts.find((item) => item.postId === postId);
            return sourceLink(source);
          }).join(', ')}`;
        return `- **${escapeMarkdown(issue.kind)}:** ${escapeMarkdown(issue.detail)}${sources}`;
      }));
    }

    lines.push(
      '',
      '### Sources',
      '',
      ...summary.sourcePosts.map((source) => `- ${sourceLink(source)}`),
    );
  }

  if (summaryResult.summaries.length === 0) {
    lines.push('', 'No publicly traded stock signals were available to summarize.');
  }

  return `${lines.join('\n')}\n`;
}

function buildTickerContexts(signalResult, convictionResult) {
  assertPlainObject(signalResult, 'signalResult');
  assertPlainObject(convictionResult, 'convictionResult');
  if (!Array.isArray(signalResult.signals)) {
    throw new TypeError('signalResult.signals must be an array');
  }
  if (!Array.isArray(convictionResult.convictions)) {
    throw new TypeError('convictionResult.convictions must be an array');
  }

  const signalByPost = new Map();
  for (const [index, signal] of signalResult.signals.entries()) {
    const path = `signalResult.signals[${index}]`;
    assertPlainObject(signal, path);
    const postId = requireNonEmptyString(signal.postId, `${path}.postId`);
    if (signalByPost.has(postId)) throw new Error(`signalResult has duplicate postId ${postId}`);
    if (typeof signal.stockRelevant !== 'boolean') {
      throw new TypeError(`${path}.stockRelevant must be a boolean`);
    }
    if (!Array.isArray(signal.stockImpacts)) {
      throw new TypeError(`${path}.stockImpacts must be an array`);
    }
    if (signal.stockRelevant !== (signal.stockImpacts.length > 0)) {
      throw new Error(`${path}.stockRelevant must agree with stockImpacts`);
    }
    const post = signal.post;
    assertPlainObject(post, `${path}.post`);
    const sourceUrl = validateSourceUrl(post.url, `${path}.post.url`);
    const whatHappened = requireNonEmptyString(signal.whatHappened, `${path}.whatHappened`);
    signalByPost.set(postId, { signal, sourceUrl, whatHappened });
  }

  const convictionByImpact = new Map();
  const convictionPosts = new Set();
  for (const [index, conviction] of convictionResult.convictions.entries()) {
    const path = `convictionResult.convictions[${index}]`;
    assertPlainObject(conviction, path);
    const postId = requireNonEmptyString(conviction.postId, `${path}.postId`);
    if (!signalByPost.has(postId)) throw new Error(`${path}.postId has no matching signal`);
    if (convictionPosts.has(postId)) throw new Error(`convictionResult has duplicate postId ${postId}`);
    convictionPosts.add(postId);
    if (typeof conviction.stockRelevant !== 'boolean') {
      throw new TypeError(`${path}.stockRelevant must be a boolean`);
    }
    if (conviction.stockRelevant !== signalByPost.get(postId).signal.stockRelevant) {
      throw new Error(`${path}.stockRelevant must match its signal`);
    }
    if (!Array.isArray(conviction.assessments)) {
      throw new TypeError(`${path}.assessments must be an array`);
    }
    for (const [assessmentIndex, assessment] of conviction.assessments.entries()) {
      const assessmentPath = `${path}.assessments[${assessmentIndex}]`;
      const validated = validateConvictionAssessment(assessment, assessmentPath);
      if (validated.postId !== postId) {
        throw new Error(`${assessmentPath}.postId must match its conviction postId`);
      }
      const key = impactKey(postId, validated.ticker);
      if (convictionByImpact.has(key)) {
        throw new Error(`convictionResult has duplicate assessment for ${postId}/${validated.ticker}`);
      }
      convictionByImpact.set(key, validated);
    }
  }
  if (convictionPosts.size !== signalByPost.size) {
    throw new Error('convictionResult must cover every signal post exactly once');
  }

  const contextMap = new Map();
  for (const [postId, { signal, sourceUrl, whatHappened }] of signalByPost) {
    for (const [impactIndex, impact] of signal.stockImpacts.entries()) {
      const path = `signal ${postId}.stockImpacts[${impactIndex}]`;
      assertPlainObject(impact, path);
      const company = requireNonEmptyString(impact.company, `${path}.company`);
      const ticker = requireNonEmptyString(impact.ticker, `${path}.ticker`);
      if (!DIRECTION_SET.has(impact.direction)) {
        throw new RangeError(`${path}.direction must be one of: ${SIGNAL_DIRECTIONS.join(', ')}`);
      }
      validateScore(impact.strength, `${path}.strength`);
      const why = requireNonEmptyString(impact.why, `${path}.why`);
      const assessment = convictionByImpact.get(impactKey(postId, ticker));
      if (!assessment) {
        throw new Error(`convictionResult is missing assessment for ${postId}/${ticker}`);
      }
      if (
        assessment.company !== company ||
        assessment.signalDirection !== impact.direction ||
        assessment.signalStrength !== impact.strength
      ) {
        throw new Error(`conviction assessment does not match signal impact ${postId}/${ticker}`);
      }

      let context = contextMap.get(ticker);
      if (!context) {
        context = {
          ticker,
          company,
          sourcePosts: [],
          signals: { bullish: [], bearish: [], neutral: [] },
          convictionAssessments: [],
        };
        contextMap.set(ticker, context);
      } else if (context.company !== company) {
        throw new Error(`ticker ${ticker} has conflicting company names`);
      }
      if (!context.sourcePosts.some((source) => source.postId === postId)) {
        context.sourcePosts.push(deepFreeze({
          postId,
          sourceUrl,
          text: requireNonEmptyString(signal.post.text, `signal ${postId}.post.text`),
          whatHappened,
        }));
      }
      context.signals[impact.direction].push(deepFreeze({
        postId,
        sourceUrl,
        whatHappened,
        strength: impact.strength,
        why,
        evidenceConclusion: assessment.evidenceConclusion,
        requiresConfirmation: assessment.requiresConfirmation,
        convictionRationale: assessment.rationale,
        scores: assessment.scores,
      }));
      context.convictionAssessments.push(assessment);
      convictionByImpact.delete(impactKey(postId, ticker));
    }
  }
  if (convictionByImpact.size !== 0) {
    throw new Error('convictionResult contains assessments with no matching signal impact');
  }

  return [...contextMap.values()]
    .sort((left, right) => left.ticker.localeCompare(right.ticker))
    .map((context) => deepFreeze(context));
}

function validateConvictionAssessment(assessment, path) {
  assertPlainObject(assessment, path);
  assertExactFields(assessment, ASSESSMENT_FIELDS, path);
  const postId = requireNonEmptyString(assessment.postId, `${path}.postId`);
  const company = requireNonEmptyString(assessment.company, `${path}.company`);
  const ticker = requireNonEmptyString(assessment.ticker, `${path}.ticker`);
  if (!DIRECTION_SET.has(assessment.signalDirection)) {
    throw new RangeError(`${path}.signalDirection must be one of: ${SIGNAL_DIRECTIONS.join(', ')}`);
  }
  const signalStrength = validateScore(assessment.signalStrength, `${path}.signalStrength`);
  assertPlainObject(assessment.scores, `${path}.scores`);
  assertExactFields(assessment.scores, SCORE_FIELDS, `${path}.scores`);
  const scores = Object.fromEntries(SCORE_FIELDS.map((field) => [
    field,
    validateScore(assessment.scores[field], `${path}.scores.${field}`),
  ]));
  if (!CONCLUSION_SET.has(assessment.evidenceConclusion)) {
    throw new RangeError(
      `${path}.evidenceConclusion must be one of: ${EVIDENCE_CONCLUSIONS.join(', ')}`,
    );
  }
  if (typeof assessment.requiresConfirmation !== 'boolean') {
    throw new TypeError(`${path}.requiresConfirmation must be a boolean`);
  }
  return deepFreeze({
    postId,
    company,
    ticker,
    signalDirection: assessment.signalDirection,
    signalStrength,
    scores,
    evidenceConclusion: assessment.evidenceConclusion,
    requiresConfirmation: assessment.requiresConfirmation,
    rationale: requireNonEmptyString(assessment.rationale, `${path}.rationale`),
  });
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
  if (!Array.isArray(context.convictionAssessments)) {
    throw new TypeError('ticker context.convictionAssessments must be an array');
  }
}

function validateRenderableSummary(summary) {
  assertPlainObject(summary, 'each summary');
  requireNonEmptyString(summary.ticker, 'each summary.ticker');
  requireNonEmptyString(summary.company, 'each summary.company');
  if (!DECISION_SET.has(summary.decision)) {
    throw new RangeError(`each summary.decision must be one of: ${SUMMARY_DECISIONS.join(', ')}`);
  }
  for (const field of [
    'exactNews',
    'disclosedInvestments',
    'evidenceForDecision',
    'contradictionsRisksMissingInformation',
    'sourcePosts',
  ]) {
    if (!Array.isArray(summary[field])) throw new TypeError(`each summary.${field} must be an array`);
  }
  assertPlainObject(summary.signals, 'each summary.signals');
  assertExactFields(summary.signals, SIGNAL_DIRECTIONS, 'each summary.signals');
  for (const direction of SIGNAL_DIRECTIONS) {
    if (!Array.isArray(summary.signals[direction])) {
      throw new TypeError(`each summary.signals.${direction} must be an array`);
    }
  }
}

function sourceLink(source) {
  return `[post ${escapeMarkdown(source.postId)}](${source.sourceUrl})`;
}

function escapeMarkdown(value) {
  return String(value).replace(/[\\`*_{}\[\]<>|]/gu, '\\$&').replace(/\r?\n/gu, ' ');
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
  return text;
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

function impactKey(postId, ticker) {
  return `${postId}\u0000${ticker}`;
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
