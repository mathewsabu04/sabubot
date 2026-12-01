import assert from "node:assert/strict";
import test from "node:test";

import {
  createSignalSubagent,
  validateSignalJudgment,
} from "../src/analysis/signal.mjs";
import { createDecisionLookup } from "../src/judgment/file-provider.mjs";

function relevantJudgment(overrides = {}) {
  return {
    stockRelevant: true,
    whatHappened: "A hyperscaler ordered a new accelerator fleet.",
    stockImpacts: [
      {
        company: "NVIDIA",
        ticker: "nvda",
        direction: "bullish",
        strength: 4,
        confirmed: true,
        why: "The order creates direct accelerator revenue demand.",
      },
    ],
    rationale: "The evidence describes a concrete order from a named supplier.",
    ...overrides,
  };
}

test("analyzes each approved post and preserves the normalized input", async () => {
  const posts = [
    {
      post_id: "post-1",
      text: "CloudCo ordered NVIDIA accelerators.",
      filtering: { category: "accelerators-and-compute-silicon" },
    },
  ];
  let providedPost;
  const signal = createSignalSubagent({
    judgmentProvider: (post) => {
      providedPost = post;
      return relevantJudgment();
    },
  });

  const result = await signal.analyze(posts);

  assert.equal(Object.isFrozen(providedPost), true);
  assert.deepEqual(result.stats, {
    analyzed: 1,
    stockRelevant: 1,
    notStockRelevant: 0,
    stockImpacts: 1,
  });
  assert.equal(result.signals[0].postId, "post-1");
  assert.deepEqual(result.signals[0].post.filtering, posts[0].filtering);
  assert.equal(result.signals[0].stockImpacts[0].ticker, "NVDA");
});

test("accepts strict judgments loaded through the file decision provider", async () => {
  const judgmentProvider = createDecisionLookup(
    [{ post_id: "from-file", ...relevantJudgment() }],
    { kind: "signal" },
  );
  const signal = createSignalSubagent({ judgmentProvider });

  const result = await signal.analyze([
    { post_id: "from-file", text: "A filed judgment input." },
  ]);

  assert.equal(result.signals[0].postId, "from-file");
  assert.equal(result.signals[0].stockRelevant, true);
});

test("supports multiple stocks with independent direction and strength", async () => {
  const signal = createSignalSubagent({
    judgmentProvider: () =>
      relevantJudgment({
        stockImpacts: [
          {
            company: "Supplier",
            ticker: "SUP",
            direction: "bullish",
            strength: 5,
            confirmed: true,
            why: "It won the order.",
          },
          {
            company: "Incumbent",
            ticker: "INC.B",
            direction: "bearish",
            strength: 2,
            confirmed: true,
            why: "It may lose share.",
          },
        ],
      }),
  });

  const result = await signal.analyze([{ id: "fallback-id", text: "A supplier won." }]);

  assert.deepEqual(
    result.signals[0].stockImpacts.map(({ ticker, direction, strength }) => ({
      ticker,
      direction,
      strength,
    })),
    [
      { ticker: "SUP", direction: "bullish", strength: 5 },
      { ticker: "INC.B", direction: "bearish", strength: 2 },
    ],
  );
});

test("allows private or non-stock evidence only with an explicit negative decision", async () => {
  const signal = createSignalSubagent({
    judgmentProvider: () => ({
      stockRelevant: false,
      whatHappened: "A private AI lab released an internal benchmark.",
      stockImpacts: [],
      rationale: "No publicly traded company has a defensible direct connection.",
    }),
  });

  const result = await signal.analyze([{ post_id: "private", text: "Private lab news." }]);

  assert.deepEqual(result.stats, {
    analyzed: 1,
    stockRelevant: 0,
    notStockRelevant: 1,
    stockImpacts: 0,
  });
});

test("requires stock relevance and impact presence to agree", () => {
  assert.throws(
    () =>
      validateSignalJudgment(
        relevantJudgment({ stockRelevant: true, stockImpacts: [] }),
      ),
    /at least one impact when stockRelevant is true/u,
  );
  assert.throws(
    () =>
      validateSignalJudgment(
        relevantJudgment({ stockRelevant: false }),
      ),
    /must be empty when stockRelevant is false/u,
  );
});

test("rejects missing and unknown judgment fields", () => {
  const { whatHappened: _missing, ...missing } = relevantJudgment();

  assert.throws(
    () => validateSignalJudgment(missing),
    /judgment\.whatHappened is required/u,
  );
  assert.throws(
    () => validateSignalJudgment({ ...relevantJudgment(), recommendation: "buy" }),
    /judgment\.recommendation is not a recognized field/u,
  );
  assert.throws(
    () =>
      validateSignalJudgment(
        relevantJudgment({
          stockImpacts: [
            { ...relevantJudgment().stockImpacts[0], confidence: 5 },
          ],
        }),
      ),
    /stockImpacts\[0\]\.confidence is not a recognized field/u,
  );
});

test("rejects missing values and invalid field types", () => {
  assert.throws(
    () => validateSignalJudgment(relevantJudgment({ stockRelevant: "yes" })),
    /stockRelevant must be a boolean/u,
  );
  assert.throws(
    () => validateSignalJudgment(relevantJudgment({ whatHappened: " " })),
    /whatHappened must be a non-empty string/u,
  );
  assert.throws(
    () => validateSignalJudgment(relevantJudgment({ stockImpacts: {} })),
    /stockImpacts must be an array/u,
  );
});

test("enforces direction enum and 0-5 integer strengths", () => {
  const withImpact = (changes) =>
    relevantJudgment({
      stockImpacts: [{ ...relevantJudgment().stockImpacts[0], ...changes }],
    });

  assert.throws(
    () => validateSignalJudgment(withImpact({ direction: "positive" })),
    /direction must be one of: bullish, bearish, neutral/u,
  );
  assert.throws(
    () => validateSignalJudgment(withImpact({ strength: 3.5 })),
    /strength must be an integer from 0 to 5/u,
  );
  assert.throws(
    () => validateSignalJudgment(withImpact({ strength: 6 })),
    /strength must be an integer from 0 to 5/u,
  );
  assert.throws(
    () => validateSignalJudgment(withImpact({ confirmed: "yes" })),
    /confirmed must be a boolean/u,
  );
});

test("rejects duplicate ticker impacts, malformed posts, and duplicate post IDs", async () => {
  assert.throws(
    () =>
      validateSignalJudgment(
        relevantJudgment({
          stockImpacts: [
            relevantJudgment().stockImpacts[0],
            { ...relevantJudgment().stockImpacts[0], ticker: "NVDA" },
          ],
        }),
      ),
    /duplicate stock impact ticker: NVDA/u,
  );

  const signal = createSignalSubagent({ judgmentProvider: () => relevantJudgment() });
  await assert.rejects(
    () => signal.analyze([{ post_id: "missing-text" }]),
    /post missing-text\.text must be a non-empty string/u,
  );
  await assert.rejects(
    () =>
      signal.analyze([
        { post_id: "same", text: "First." },
        { post_id: "same", text: "Second." },
      ]),
    /duplicate analysis post ID: same/u,
  );
});

test("rejects mismatched post_id and id instead of choosing one silently", async () => {
  const signal = createSignalSubagent({ judgmentProvider: () => relevantJudgment() });

  await assert.rejects(
    () => signal.analyze([{ post_id: "one", id: "two", text: "News." }]),
    /post\.id must match post\.post_id/u,
  );
});
