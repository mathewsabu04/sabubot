import {
  AI_INFRASTRUCTURE_CATEGORIES,
  REASON_CODES,
} from "./reason-codes.mjs";

const DEFAULT_THRESHOLDS = Object.freeze({
  relevance: 3,
  novelty: 2,
  credibility: 2,
  materiality: 2,
});

/**
 * Stable normalization for exact-content deduplication. It intentionally does not
 * attempt semantic matching; the judgment provider owns that decision.
 */
export function normalizeContentForDeduplication(text) {
  if (typeof text !== "string") return "";

  return text
    .normalize("NFKC")
    .toLocaleLowerCase("en-US")
    .replace(/https?:\/\/[^\s]+/gu, (url) => {
      try {
        const parsed = new URL(url);
        parsed.hash = "";
        parsed.search = "";
        return parsed.toString().replace(/\/$/u, "");
      } catch {
        return url;
      }
    })
    .replace(/\s+/gu, " ")
    .trim();
}

export function createFilteringSubagent({
  judgmentProvider,
  thresholds = {},
} = {}) {
  if (typeof judgmentProvider !== "function") {
    throw new TypeError("judgmentProvider must be an async or synchronous function");
  }

  const resolvedThresholds = validateThresholds({
    ...DEFAULT_THRESHOLDS,
    ...thresholds,
  });

  return Object.freeze({
    async review(posts, options = {}) {
      if (!Array.isArray(posts)) {
        throw new TypeError("posts must be an array");
      }

      const priorPosts = options.priorPosts ?? [];
      if (!Array.isArray(priorPosts)) {
        throw new TypeError("priorPosts must be an array");
      }

      const seenIds = new Map();
      const seenContent = new Map();
      seedSeenIndexes(priorPosts, seenIds, seenContent);

      const decisions = [];
      for (const rawPost of posts) {
        const post = validatePost(rawPost);
        const deterministicDecision = findDeterministicDuplicate(
          post,
          seenIds,
          seenContent,
        );

        if (deterministicDecision) {
          decisions.push(deterministicDecision);
          continue;
        }

        // Register before qualitative review so later posts are compared with every
        // earlier normalized post, including one that the qualitative filter rejects.
        indexPost(post, seenIds, seenContent);

        const rawJudgment = await judgmentProvider(
          Object.freeze({ ...post }),
          Object.freeze({
            priorPosts: Object.freeze([...priorPosts]),
            priorReviewedPosts: Object.freeze(
              decisions.map((decision) => decision.post),
            ),
          }),
        );
        const judgment = validateJudgment(rawJudgment);
        decisions.push(
          makeQualitativeDecision(post, judgment, resolvedThresholds),
        );
      }

      const approvedPosts = decisions
        .filter((decision) => decision.approved)
        .map((decision) => ({
          ...decision.post,
          filtering: {
            category: decision.category,
            companies: decision.companies,
            scores: decision.scores,
            rationale: decision.rationale,
          },
        }));

      return {
        decisions,
        approvedPosts,
        stats: {
          reviewed: decisions.length,
          approved: approvedPosts.length,
          rejected: decisions.length - approvedPosts.length,
        },
      };
    },
  });
}

function validatePost(post) {
  if (!post || typeof post !== "object" || Array.isArray(post)) {
    throw new TypeError("each post must be an object");
  }
  if (typeof post.id !== "string" || post.id.trim() === "") {
    throw new TypeError("each post.id must be a non-empty string");
  }
  if (typeof post.text !== "string" || post.text.trim() === "") {
    throw new TypeError(`post ${post.id} must have non-empty text`);
  }

  return Object.freeze({ ...post, id: post.id.trim(), text: post.text.trim() });
}

function validateJudgment(judgment) {
  if (!judgment || typeof judgment !== "object" || Array.isArray(judgment)) {
    throw new TypeError("judgmentProvider must return an object");
  }

  const scores = {};
  for (const factor of ["relevance", "novelty", "credibility", "materiality"]) {
    const value = judgment.scores?.[factor];
    if (!Number.isInteger(value) || value < 0 || value > 5) {
      throw new RangeError(`judgment.scores.${factor} must be an integer from 0 to 5`);
    }
    scores[factor] = value;
  }

  const category = judgment.category ?? null;
  if (category !== null && !AI_INFRASTRUCTURE_CATEGORIES.includes(category)) {
    throw new RangeError(
      `judgment.category must be null or one of: ${AI_INFRASTRUCTURE_CATEGORIES.join(", ")}`,
    );
  }

  if (!Array.isArray(judgment.companies)) {
    throw new TypeError("judgment.companies must be an array");
  }
  const companies = judgment.companies.map(validateCompany);

  const flags = judgment.flags ?? {};
  const validatedFlags = {};
  for (const key of [
    "genericCommentary",
    "marketing",
    "lowQualitySpeculation",
    "unlikelyToAffectInvestmentExpectations",
  ]) {
    if (typeof flags[key] !== "boolean") {
      throw new TypeError(`judgment.flags.${key} must be a boolean`);
    }
    validatedFlags[key] = flags[key];
  }

  const semanticDuplicateOf = judgment.semanticDuplicateOf ?? null;
  if (
    semanticDuplicateOf !== null &&
    (typeof semanticDuplicateOf !== "string" || semanticDuplicateOf.trim() === "")
  ) {
    throw new TypeError("judgment.semanticDuplicateOf must be null or a post ID");
  }

  if (typeof judgment.rationale !== "string" || judgment.rationale.trim() === "") {
    throw new TypeError("judgment.rationale must be a non-empty string");
  }

  return Object.freeze({
    category,
    companies: Object.freeze(companies),
    scores: Object.freeze(scores),
    flags: Object.freeze(validatedFlags),
    semanticDuplicateOf,
    rationale: judgment.rationale.trim(),
  });
}

function validateCompany(company, index) {
  if (!company || typeof company !== "object" || Array.isArray(company)) {
    throw new TypeError(`judgment.companies[${index}] must be an object`);
  }
  if (typeof company.name !== "string" || company.name.trim() === "") {
    throw new TypeError(`judgment.companies[${index}].name must be non-empty`);
  }
  if (
    company.ticker !== undefined &&
    (typeof company.ticker !== "string" || company.ticker.trim() === "")
  ) {
    throw new TypeError(`judgment.companies[${index}].ticker must be non-empty`);
  }

  return Object.freeze({
    name: company.name.trim(),
    ...(company.ticker === undefined
      ? {}
      : { ticker: company.ticker.trim().toUpperCase() }),
  });
}

function validateThresholds(thresholds) {
  for (const [key, value] of Object.entries(thresholds)) {
    if (!(key in DEFAULT_THRESHOLDS)) {
      throw new TypeError(`unknown threshold: ${key}`);
    }
    if (!Number.isInteger(value) || value < 0 || value > 5) {
      throw new RangeError(`threshold ${key} must be an integer from 0 to 5`);
    }
  }
  return Object.freeze({ ...thresholds });
}

function seedSeenIndexes(posts, seenIds, seenContent) {
  for (const rawPost of posts) {
    const post = validatePost(rawPost);
    indexPost(post, seenIds, seenContent);
  }
}

function indexPost(post, seenIds, seenContent) {
  seenIds.set(post.id, post.id);
  seenContent.set(normalizeContentForDeduplication(post.text), post.id);
}

function findDeterministicDuplicate(post, seenIds, seenContent) {
  if (post.is_repost === true) {
    return {
      post,
      approved: false,
      reasonCodes: [REASON_CODES.REPOST],
      duplicateOf: null,
      category: null,
      companies: [],
      scores: null,
      rationale: "Repost without original information",
    };
  }

  if (seenIds.has(post.id)) {
    return makeDuplicateDecision(
      post,
      REASON_CODES.DUPLICATE_POST_ID,
      seenIds.get(post.id),
    );
  }

  const contentKey = normalizeContentForDeduplication(post.text);
  if (seenContent.has(contentKey)) {
    return makeDuplicateDecision(
      post,
      REASON_CODES.DUPLICATE_CONTENT,
      seenContent.get(contentKey),
    );
  }

  return null;
}

function makeDuplicateDecision(post, reasonCode, duplicateOf) {
  return {
    post,
    approved: false,
    reasonCodes: [reasonCode],
    duplicateOf,
    category: null,
    companies: [],
    scores: null,
    rationale: `Deterministic duplicate of post ${duplicateOf}`,
  };
}

function makeQualitativeDecision(post, judgment, thresholds) {
  const reasonCodes = [];
  if (judgment.semanticDuplicateOf !== null) {
    reasonCodes.push(REASON_CODES.DUPLICATE_SEMANTIC);
  }
  if (judgment.flags.genericCommentary) {
    reasonCodes.push(REASON_CODES.GENERIC_COMMENTARY);
  }
  if (judgment.flags.marketing) {
    reasonCodes.push(REASON_CODES.MARKETING);
  }
  if (judgment.flags.lowQualitySpeculation) {
    reasonCodes.push(REASON_CODES.LOW_QUALITY_SPECULATION);
  }
  if (judgment.flags.unlikelyToAffectInvestmentExpectations) {
    reasonCodes.push(
      REASON_CODES.UNLIKELY_TO_AFFECT_INVESTMENT_EXPECTATIONS,
    );
  }
  if (
    judgment.scores.relevance < thresholds.relevance ||
    judgment.category === null
  ) {
    reasonCodes.push(REASON_CODES.NOT_AI_INFRASTRUCTURE);
  }
  if (judgment.scores.novelty < thresholds.novelty) {
    reasonCodes.push(REASON_CODES.LOW_NOVELTY);
  }
  if (judgment.scores.credibility < thresholds.credibility) {
    reasonCodes.push(REASON_CODES.LOW_CREDIBILITY);
  }
  if (judgment.scores.materiality < thresholds.materiality) {
    reasonCodes.push(REASON_CODES.LOW_MATERIALITY);
  }

  const approved = reasonCodes.length === 0;
  return {
    post,
    approved,
    reasonCodes: approved ? [REASON_CODES.APPROVED] : reasonCodes,
    duplicateOf: judgment.semanticDuplicateOf,
    category: judgment.category,
    companies: judgment.companies,
    scores: judgment.scores,
    rationale: judgment.rationale,
  };
}

export { AI_INFRASTRUCTURE_CATEGORIES, REASON_CODES };
