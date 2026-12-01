export const SIGNAL_DIRECTIONS = Object.freeze([
  "bullish",
  "bearish",
  "neutral",
]);

const JUDGMENT_FIELDS = Object.freeze([
  "stockRelevant",
  "whatHappened",
  "stockImpacts",
  "rationale",
]);

const IMPACT_FIELDS = Object.freeze([
  "company",
  "ticker",
  "direction",
  "strength",
  "confirmed",
  "why",
]);

/**
 * Validate stock-signal judgments supplied by a model, file, or other provider.
 * The provider interprets the evidence; this module deterministically enforces
 * its contract and never infers missing values.
 */
export function createSignalSubagent({ judgmentProvider } = {}) {
  if (typeof judgmentProvider !== "function") {
    throw new TypeError("judgmentProvider must be an async or synchronous function");
  }

  return Object.freeze({
    async analyze(posts) {
      if (!Array.isArray(posts)) {
        throw new TypeError("posts must be an array");
      }

      const signals = [];
      const seenPostIds = new Set();

      for (const rawPost of posts) {
        const post = validatePost(rawPost);
        const postId = post.post_id ?? post.id;
        if (seenPostIds.has(postId)) {
          throw new Error(`duplicate analysis post ID: ${postId}`);
        }
        seenPostIds.add(postId);

        const rawJudgment = await judgmentProvider(post);
        const judgment = validateSignalJudgment(rawJudgment);
        signals.push(
          Object.freeze({
            postId,
            post,
            ...judgment,
          }),
        );
      }

      return Object.freeze({
        signals: Object.freeze(signals),
        stats: Object.freeze({
          analyzed: signals.length,
          stockRelevant: signals.filter((signal) => signal.stockRelevant).length,
          notStockRelevant: signals.filter((signal) => !signal.stockRelevant).length,
          stockImpacts: signals.reduce(
            (total, signal) => total + signal.stockImpacts.length,
            0,
          ),
        }),
      });
    },
  });
}

export function validateSignalJudgment(judgment) {
  assertPlainObject(judgment, "judgment");
  assertExactFields(judgment, JUDGMENT_FIELDS, "judgment");

  if (typeof judgment.stockRelevant !== "boolean") {
    throw new TypeError("judgment.stockRelevant must be a boolean");
  }

  const whatHappened = requireNonEmptyString(
    judgment.whatHappened,
    "judgment.whatHappened",
  );
  const rationale = requireNonEmptyString(
    judgment.rationale,
    "judgment.rationale",
  );

  if (!Array.isArray(judgment.stockImpacts)) {
    throw new TypeError("judgment.stockImpacts must be an array");
  }

  const stockImpacts = judgment.stockImpacts.map(validateStockImpact);
  if (judgment.stockRelevant && stockImpacts.length === 0) {
    throw new TypeError(
      "judgment.stockImpacts must contain at least one impact when stockRelevant is true",
    );
  }
  if (!judgment.stockRelevant && stockImpacts.length !== 0) {
    throw new TypeError(
      "judgment.stockImpacts must be empty when stockRelevant is false",
    );
  }

  const seenTickers = new Set();
  for (const impact of stockImpacts) {
    if (seenTickers.has(impact.ticker)) {
      throw new Error(`duplicate stock impact ticker: ${impact.ticker}`);
    }
    seenTickers.add(impact.ticker);
  }

  return Object.freeze({
    stockRelevant: judgment.stockRelevant,
    whatHappened,
    stockImpacts: Object.freeze(stockImpacts),
    rationale,
  });
}

function validatePost(post) {
  assertPlainObject(post, "each post");

  const hasPostId = Object.hasOwn(post, "post_id");
  const hasId = Object.hasOwn(post, "id");
  if (!hasPostId && !hasId) {
    throw new TypeError("each post must have a post_id or id");
  }

  const postId = hasPostId
    ? requireNonEmptyString(post.post_id, "each post.post_id")
    : requireNonEmptyString(post.id, "each post.id");

  if (hasPostId && hasId) {
    const fallbackId = requireNonEmptyString(post.id, "each post.id");
    if (fallbackId !== postId) {
      throw new Error("each post.id must match post.post_id when both are present");
    }
  }

  requireNonEmptyString(post.text, `post ${postId}.text`);

  return Object.freeze({
    ...post,
    ...(hasPostId ? { post_id: postId } : { id: postId }),
    text: post.text.trim(),
  });
}

function validateStockImpact(impact, index) {
  const path = `judgment.stockImpacts[${index}]`;
  assertPlainObject(impact, path);
  assertExactFields(impact, IMPACT_FIELDS, path);

  const company = requireNonEmptyString(impact.company, `${path}.company`);
  const ticker = requireNonEmptyString(impact.ticker, `${path}.ticker`).toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9.-]{0,14}$/u.test(ticker)) {
    throw new TypeError(`${path}.ticker must be a valid stock ticker`);
  }

  if (!SIGNAL_DIRECTIONS.includes(impact.direction)) {
    throw new RangeError(
      `${path}.direction must be one of: ${SIGNAL_DIRECTIONS.join(", ")}`,
    );
  }
  if (!Number.isInteger(impact.strength)) {
    throw new TypeError(`${path}.strength must be an integer from 0 to 5`);
  }
  if (impact.strength < 0 || impact.strength > 5) {
    throw new RangeError(`${path}.strength must be an integer from 0 to 5`);
  }

  if (typeof impact.confirmed !== "boolean") {
    throw new TypeError(`${path}.confirmed must be a boolean`);
  }

  return Object.freeze({
    company,
    ticker,
    direction: impact.direction,
    strength: impact.strength,
    confirmed: impact.confirmed,
    why: requireNonEmptyString(impact.why, `${path}.why`),
  });
}

function assertPlainObject(value, path) {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new TypeError(`${path} must be a plain object`);
  }
}

function assertExactFields(value, expectedFields, path) {
  const expected = new Set(expectedFields);
  for (const key of Object.keys(value)) {
    if (!expected.has(key)) {
      throw new TypeError(`${path}.${key} is not a recognized field`);
    }
  }
  for (const key of expectedFields) {
    if (!Object.hasOwn(value, key)) {
      throw new TypeError(`${path}.${key} is required`);
    }
  }
}

function requireNonEmptyString(value, path) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${path} must be a non-empty string`);
  }
  return value.trim();
}
