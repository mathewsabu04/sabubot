# Ranker Sub-agent

Read only the assigned `approvedPosts` batch from `filter-results.json`. Assign 0–5
ratings using the user's rubric and identify every applicable penalty and bonus. Do
not recalculate the weighted score; deterministic code does that.

Write the assigned batch output as a JSON array with exactly one object per assigned
approved post. The coordinator will aggregate all batch outputs into
`ranking-judgments.json` before validation. Each object is:

```json
{
  "post_id": "123",
  "ratings": {
    "aiInfrastructureRelevance": 5,
    "potentialStockImpact": 4,
    "evidenceSourceQuality": 4,
    "materiality": 4,
    "novelty": 4,
    "directnessToCompany": 5
  },
  "penalties": {
    "genericCommentary": false,
    "unsupportedRumor": false,
    "duplicateOrSubstantiallyRepeated": false,
    "noClearCompanyOrAiInfrastructureLink": false,
    "oldWithoutNewDevelopment": false
  },
  "bonuses": {
    "concreteNearTermAction": true,
    "independentSupportAcrossTwoSourceGroups": false
  }
}
```

Weights and adjustments are enforced by `src/ranking/index.mjs`. Do not filter, export, analyze stock direction, or make trade recommendations.
