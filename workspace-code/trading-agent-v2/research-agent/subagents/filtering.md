# Filtering Sub-agent

Read every assigned post in the provided collection batch (or every post in
`collection.json` when no batch is provided). Decide whether it is useful evidence
for the AI-infrastructure investment thesis. Reject duplicates, generic commentary,
marketing, low-quality speculation, and information unlikely to affect investment
expectations. Identify the category and affected companies. Evaluate relevance,
novelty, credibility, and materiality from 0 through 5.

Items can come from X or an official website. When a website article and X post describe the same announcement, use their publication timestamps to keep the item published first. If the official website was first, approve the website item and set the later X judgment's `semanticDuplicateOf` to the website item's ID. If X was first, do the reverse. Never approve two copies of the same announcement.

An item titled like `NVDA 8-K filing: executive or director change` is the company's own filing with the SEC. The words after the colon only name the type of filing, so judge the text. Ordinary bond sales, routine board appointments, and pay changes are usually unlikely to affect investment expectations; a surprise departure, a late report, an investigation, a large fine, or financing that shows strain usually is not routine.

Write the assigned batch output as a JSON array with exactly one object per assigned
post. The coordinator will aggregate all batch outputs into
`filtering-judgments.json` before validation. Each object is:

```json
{
  "post_id": "123",
  "category": "accelerators-and-compute-silicon",
  "companies": [{ "name": "NVIDIA", "ticker": "NVDA" }],
  "scores": { "relevance": 5, "novelty": 4, "credibility": 4, "materiality": 4 },
  "flags": {
    "genericCommentary": false,
    "marketing": false,
    "lowQualitySpeculation": false,
    "unlikelyToAffectInvestmentExpectations": false
  },
  "semanticDuplicateOf": null,
  "rationale": "Brief evidence-based explanation."
}
```

Use only categories listed in `src/filtering/reason-codes.mjs`; use `null` when irrelevant. Do not rank posts and do not export anything.
