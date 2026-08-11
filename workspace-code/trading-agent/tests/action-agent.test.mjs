import assert from "node:assert/strict";
import { evaluatePacket, filterPacketsBySymbol, isFresh, makeClientOrderId, parseActionInputs, parseArgs, submitOrder } from "../scripts/action-agent.mjs";

const policy = {
  version: 1,
  max_position_pct_of_equity: 0.1,
  cash_reserve_pct_of_equity: 0.25,
  max_analysis_age_days: 5,
  require_technical_confirmation_for_entry: true,
  require_rule_readiness: "ready_for_policy_check",
  sell_only_on_invalidation: true,
};
const account = { equity: "100000", cash: "100000" };
const packet = {
  ticker: "NVDA", as_of: "2026-08-10", overall_state: "Strengthening", rule_readiness: "ready_for_policy_check",
  research_gate: "research_supported", invalidation_breached: "false", technical_confirmation: "present",
};

assert.deepEqual(parseArgs(["--dry-run"]).execute, false);
assert.deepEqual(parseArgs(["--symbols", "nvda, AMD"]).symbols, ["NVDA", "AMD"]);
assert.throws(() => parseArgs(["--dry-run", "--execute"]), /Choose either/);
assert.equal(isFresh("2026-08-05", new Date("2026-08-10T12:00:00Z"), 5), true);
assert.equal(isFresh("2026-08-04", new Date("2026-08-10T12:00:00Z"), 5), false);
assert.equal(makeClientOrderId({ ticker: "NVDA", side: "buy", asOf: "2026-08-10", policyVersion: 1 }), makeClientOrderId({ ticker: "NVDA", side: "buy", asOf: "2026-08-10", policyVersion: 1 }));
assert.match(makeClientOrderId({ ticker: "NVDA", side: "buy", asOf: "2026-08-10", policyVersion: 1 }), /^action-20260810-NVDA-buy-/);

const parsed = parseActionInputs("## Action-Agent Inputs\n\n| Field | Value |\n| --- | --- |\n| ticker | NVDA |\n| research_gate | research_supported |\n\n## Later");
assert.equal(parsed.ticker, "NVDA");
assert.deepEqual(filterPacketsBySymbol([{ inputs: { ticker: "NVDA" } }, { inputs: { ticker: "AMD" } }], ["AMD"]), [{ inputs: { ticker: "AMD" } }]);
assert.throws(() => filterPacketsBySymbol([{ inputs: { ticker: "NVDA" } }], ["AMD"]), /No Action-Agent Input packet/);

const buy = evaluatePacket({ inputs: packet, policy, account, positionsBySymbol: new Map(), latestPrice: 200, now: new Date("2026-08-10T12:00:00Z") });
assert.equal(buy.decision, "BUY");
assert.equal(buy.qty, "50", "entry is capped at 10% of equity");

const blocked = evaluatePacket({ inputs: { ...packet, research_gate: "blocked_by_research", overall_state: "Contested", rule_readiness: "blocked_by_research" }, policy, account, positionsBySymbol: new Map(), latestPrice: 200, now: new Date("2026-08-10T12:00:00Z") });
assert.equal(blocked.decision, "NO_ACTION");
assert.match(blocked.reason, /research_gate=blocked_by_research/);

const sell = evaluatePacket({ inputs: { ...packet, invalidation_breached: "true" }, policy, account, positionsBySymbol: new Map([["NVDA", { qty: "12" }]]), latestPrice: 200, now: new Date("2026-08-10T12:00:00Z") });
assert.deepEqual({ decision: sell.decision, side: sell.side, qty: sell.qty }, { decision: "SELL", side: "sell", qty: "12" });

const calls = [];
const fetchImpl = async (url, options) => {
  calls.push({ url, options });
  if (options.method === "GET") return { status: 404, ok: false, text: async () => "not found" };
  return { status: 200, ok: true, json: async () => ({ id: "order-1", status: "filled", filled_qty: "12", filled_avg_price: "215" }) };
};
const executedSell = await submitOrder({ intent: { ...sell, avg_entry_price: "200" }, policy, keyId: "key", secretKey: "secret", fetchImpl });
assert.equal(executedSell.realized_pl, 180, "realized P/L uses the broker fill and recorded cost basis");
assert.equal(executedSell.profit_loss_status, "realized");
assert.equal(calls[1].options.body.includes('"side":"sell"'), true);

console.log("action agent tests passed");
