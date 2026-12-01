export const REASON_CODES = Object.freeze({
  APPROVED: "APPROVED",
  DUPLICATE_POST_ID: "DUPLICATE_POST_ID",
  DUPLICATE_CONTENT: "DUPLICATE_CONTENT",
  DUPLICATE_SEMANTIC: "DUPLICATE_SEMANTIC",
  REPOST: "REPOST",
  NOT_AI_INFRASTRUCTURE: "NOT_AI_INFRASTRUCTURE",
  GENERIC_COMMENTARY: "GENERIC_COMMENTARY",
  MARKETING: "MARKETING",
  LOW_QUALITY_SPECULATION: "LOW_QUALITY_SPECULATION",
  LOW_NOVELTY: "LOW_NOVELTY",
  LOW_CREDIBILITY: "LOW_CREDIBILITY",
  LOW_MATERIALITY: "LOW_MATERIALITY",
  UNLIKELY_TO_AFFECT_INVESTMENT_EXPECTATIONS:
    "UNLIKELY_TO_AFFECT_INVESTMENT_EXPECTATIONS",
});

export const AI_INFRASTRUCTURE_CATEGORIES = Object.freeze([
  "accelerators-and-compute-silicon",
  "cpus-and-custom-asics",
  "memory-and-storage",
  "foundry-and-semiconductor-equipment",
  "advanced-packaging-and-substrates",
  "networking-interconnect-and-optics",
  "servers-and-data-center-hardware",
  "power-grid-cooling-and-electrical",
  "cloud-and-hyperscaler-capex",
  "ai-labs-inference-and-infrastructure-demand",
  "supply-chain-constraints",
  "export-controls-tariffs-and-industrial-policy",
  "other-ai-infrastructure",
]);
