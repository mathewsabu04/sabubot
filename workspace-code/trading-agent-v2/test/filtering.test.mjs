import assert from "node:assert/strict";
import test from "node:test";

import {
  createFilteringSubagent,
  normalizeContentForDeduplication,
  REASON_CODES,
} from "../src/filtering/index.mjs";

function acceptableJudgment(overrides = {}) {
  const { scores: scoreOverrides, flags: flagOverrides, ...rest } = overrides;
  return {
    category: "accelerators-and-compute-silicon",
    companies: [{ name: "NVIDIA", ticker: "nvda" }],
    scores: {
      relevance: 5,
      novelty: 4,
      credibility: 4,
      materiality: 4,
      ...scoreOverrides,
    },
    flags: {
      genericCommentary: false,
      marketing: false,
      lowQualitySpeculation: false,
      unlikelyToAffectInvestmentExpectations: false,
      ...flagOverrides,
    },
    semanticDuplicateOf: null,
    rationale: "A concrete accelerator supply development.",
    ...rest,
  };
}

test("approves a relevant post and enriches it with structured filtering data", async () => {
  const filter = createFilteringSubagent({
    judgmentProvider: async () => acceptableJudgment(),
  });

  const result = await filter.review([
    { id: "101", text: "NVIDIA reports a new accelerator supply agreement." },
  ]);

  assert.deepEqual(result.stats, { reviewed: 1, approved: 1, rejected: 0 });
  assert.equal(result.decisions[0].approved, true);
  assert.deepEqual(result.decisions[0].reasonCodes, [REASON_CODES.APPROVED]);
  assert.equal(result.approvedPosts[0].filtering.companies[0].ticker, "NVDA");
  assert.equal(
    result.approvedPosts[0].filtering.category,
    "accelerators-and-compute-silicon",
  );
});

test("rejects duplicate IDs and exact normalized content without calling provider", async () => {
  let calls = 0;
  const filter = createFilteringSubagent({
    judgmentProvider: () => {
      calls += 1;
      return acceptableJudgment();
    },
  });

  const result = await filter.review(
    [
      { id: "prior", text: "Different body" },
      { id: "new-id", text: "  SAME   NEWS https://example.com/a?tracking=1  " },
    ],
    {
      priorPosts: [
        { id: "prior", text: "An older post" },
        { id: "old-id", text: "same news https://example.com/a?tracking=2" },
      ],
    },
  );

  assert.equal(calls, 0);
  assert.deepEqual(
    result.decisions.map((decision) => decision.reasonCodes[0]),
    [REASON_CODES.DUPLICATE_POST_ID, REASON_CODES.DUPLICATE_CONTENT],
  );
  assert.deepEqual(
    result.decisions.map((decision) => decision.duplicateOf),
    ["prior", "old-id"],
  );
});

test("rejects reposts deterministically without calling the judgment provider", async () => {
  let calls = 0;
  const filter = createFilteringSubagent({
    judgmentProvider: () => {
      calls += 1;
      return acceptableJudgment();
    },
  });

  const result = await filter.review([
    { id: "repost", text: "Repeated source material", is_repost: true },
  ]);

  assert.equal(calls, 0);
  assert.deepEqual(result.decisions[0].reasonCodes, [REASON_CODES.REPOST]);
});

test("rejects qualitative failure modes with explicit reason codes", async () => {
  const filter = createFilteringSubagent({
    judgmentProvider: () =>
      acceptableJudgment({
        scores: { relevance: 1, novelty: 1, credibility: 1, materiality: 1 },
        flags: {
          genericCommentary: true,
          marketing: true,
          lowQualitySpeculation: true,
          unlikelyToAffectInvestmentExpectations: true,
        },
        semanticDuplicateOf: "earlier-post",
        rationale: "Repeated promotional speculation without support.",
      }),
  });

  const result = await filter.review([{ id: "bad", text: "AI will change everything!" }]);
  const codes = result.decisions[0].reasonCodes;

  assert.equal(result.approvedPosts.length, 0);
  assert.equal(result.decisions[0].duplicateOf, "earlier-post");
  assert.deepEqual(codes, [
    REASON_CODES.DUPLICATE_SEMANTIC,
    REASON_CODES.GENERIC_COMMENTARY,
    REASON_CODES.MARKETING,
    REASON_CODES.LOW_QUALITY_SPECULATION,
    REASON_CODES.UNLIKELY_TO_AFFECT_INVESTMENT_EXPECTATIONS,
    REASON_CODES.NOT_AI_INFRASTRUCTURE,
    REASON_CODES.LOW_NOVELTY,
    REASON_CODES.LOW_CREDIBILITY,
    REASON_CODES.LOW_MATERIALITY,
  ]);
});

test("supports explicit score thresholds", async () => {
  const filter = createFilteringSubagent({
    thresholds: { materiality: 4 },
    judgmentProvider: () => acceptableJudgment({ scores: { materiality: 3 } }),
  });

  const result = await filter.review([{ id: "102", text: "Minor supplier update." }]);

  assert.deepEqual(result.decisions[0].reasonCodes, [REASON_CODES.LOW_MATERIALITY]);
});

test("allows an irrelevant judgment to have no category but never approves it", async () => {
  const filter = createFilteringSubagent({
    judgmentProvider: () =>
      acceptableJudgment({
        category: null,
        scores: { relevance: 0 },
        rationale: "The post is unrelated to AI infrastructure.",
      }),
  });

  const result = await filter.review([{ id: "unrelated", text: "A consumer product post." }]);

  assert.equal(result.decisions[0].category, null);
  assert.deepEqual(result.decisions[0].reasonCodes, [
    REASON_CODES.NOT_AI_INFRASTRUCTURE,
  ]);
});

test("passes historical posts to the provider for semantic duplicate review", async () => {
  let receivedHistory;
  const filter = createFilteringSubagent({
    judgmentProvider: (_post, context) => {
      receivedHistory = context.priorPosts;
      return acceptableJudgment();
    },
  });
  const history = [{ id: "historic", text: "Earlier distinct wording." }];

  await filter.review([{ id: "current", text: "New wording." }], {
    priorPosts: history,
  });

  assert.deepEqual(receivedHistory, history);
  assert.equal(Object.isFrozen(receivedHistory), true);
});

test("rejects malformed provider output instead of silently accepting it", async () => {
  const filter = createFilteringSubagent({
    judgmentProvider: () => ({ ...acceptableJudgment(), scores: { relevance: 10 } }),
  });

  await assert.rejects(
    () => filter.review([{ id: "103", text: "A post." }]),
    /scores\.relevance must be an integer from 0 to 5/u,
  );
});

test("normalization is stable across case, Unicode form, whitespace, and URL tracking", () => {
  assert.equal(
    normalizeContentForDeduplication("  NVIDIA  Café https://x.com/a?utm=one "),
    normalizeContentForDeduplication("nvidia cafe\u0301 https://x.com/a?utm=two"),
  );
});
