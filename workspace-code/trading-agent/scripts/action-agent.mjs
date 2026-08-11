#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadLocalEnv } from "./fetch-alpaca-ohlcv.mjs";

const PAPER_BASE_URL = "https://paper-api.alpaca.markets";
const DATA_BASE_URL = "https://data.alpaca.markets";
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const defaultPolicyPath = path.join(projectRoot, "action-agent", "policy.default.json");
const defaultAnalysisDirectory = path.resolve(projectRoot, "..", "..", "wiki", "pages");

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function option(args, name, fallback = null) {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1] ?? fallback;
}

export function parseArgs(args) {
  if (args.includes("--help")) return { help: true };
  const execute = args.includes("--execute");
  if (execute && args.includes("--dry-run")) throw new Error("Choose either --dry-run or --execute, not both.");
  return {
    execute,
    policyPath: option(args, "--policy", defaultPolicyPath),
    analysisDirectory: option(args, "--analysis-dir", defaultAnalysisDirectory),
    symbols: option(args, "--symbols")?.split(",").map((symbol) => symbol.trim().toUpperCase()).filter(Boolean) ?? null,
  };
}

export function parseActionInputs(markdown) {
  const heading = markdown.match(/^## Action-Agent Inputs\s*$/m);
  if (!heading) return null;
  const rows = markdown.slice(heading.index + heading[0].length).split(/\r?\n/);
  const values = {};
  for (const row of rows) {
    if (!row.startsWith("|")) {
      if (Object.keys(values).length) break;
      continue;
    }
    const cells = row.split("|").slice(1, -1).map((cell) => cell.trim());
    if (cells.length !== 2 || cells[0] === "Field" || /^-+$/.test(cells[0])) continue;
    values[cells[0]] = cells[1];
  }
  return values.ticker ? values : null;
}

export function loadAnalysisPackets(directory) {
  return fs.readdirSync(directory)
    .filter((name) => name.endsWith(" Analysis.md"))
    .sort()
    .map((name) => ({ file: path.join(directory, name), inputs: parseActionInputs(fs.readFileSync(path.join(directory, name), "utf8")) }))
    .filter(({ inputs }) => inputs !== null);
}

export function filterPacketsBySymbol(packets, symbols) {
  if (!symbols) return packets;
  const requested = new Set(symbols);
  const selected = packets.filter(({ inputs }) => requested.has(inputs.ticker.toUpperCase()));
  const missing = symbols.filter((symbol) => !selected.some(({ inputs }) => inputs.ticker.toUpperCase() === symbol));
  assert(!missing.length, `No Action-Agent Input packet found for: ${missing.join(", ")}.`);
  return selected;
}

export function isFresh(asOf, now, maxAgeDays) {
  const date = new Date(`${asOf}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return false;
  const age = Math.floor((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - date.getTime()) / 86_400_000);
  return age >= 0 && age <= maxAgeDays;
}

export function makeClientOrderId({ ticker, side, asOf, policyVersion }) {
  const digest = crypto.createHash("sha256").update(`${ticker}|${side}|${asOf}|${policyVersion}`).digest("hex").slice(0, 12);
  return `action-${asOf.replaceAll("-", "")}-${ticker}-${side}-${digest}`;
}

function asBoolean(value) {
  return String(value).trim().toLowerCase() === "true";
}

export function evaluatePacket({ inputs, policy, account, positionsBySymbol, latestPrice, now = new Date() }) {
  const ticker = inputs.ticker.toUpperCase();
  const position = positionsBySymbol.get(ticker);
  const common = { ticker, as_of: inputs.as_of, position_qty: position?.qty ?? "0", avg_entry_price: position?.avg_entry_price ?? null };

  if (position && asBoolean(inputs.invalidation_breached) && policy.sell_only_on_invalidation) {
    return { ...common, decision: "SELL", side: "sell", qty: String(Math.floor(Number(position.qty))), reason: "documented_invalidation_breach" };
  }

  const blockers = [];
  if (inputs.rule_readiness !== policy.require_rule_readiness) blockers.push(`rule_readiness=${inputs.rule_readiness}`);
  if (inputs.research_gate !== "research_supported") blockers.push(`research_gate=${inputs.research_gate}`);
  if (inputs.overall_state !== "Strengthening") blockers.push(`overall_state=${inputs.overall_state}`);
  if (asBoolean(inputs.invalidation_breached)) blockers.push("invalidation_breached=true");
  if (!isFresh(inputs.as_of, now, policy.max_analysis_age_days)) blockers.push("analysis_stale_or_invalid_date");
  if (policy.require_technical_confirmation_for_entry && inputs.technical_confirmation !== "present") blockers.push(`technical_confirmation=${inputs.technical_confirmation}`);
  if (position) blockers.push("position_already_open");
  if (blockers.length) return { ...common, decision: "NO_ACTION", reason: blockers.join(", ") };

  const equity = Number(account.equity);
  const cash = Number(account.cash);
  const maxNotional = Math.min(equity * Number(policy.max_position_pct_of_equity), cash - equity * Number(policy.cash_reserve_pct_of_equity));
  const qty = Math.floor(maxNotional / latestPrice);
  if (!Number.isFinite(latestPrice) || latestPrice <= 0 || qty < 1) return { ...common, decision: "NO_ACTION", reason: "insufficient_cash_above_reserve" };
  return {
    ...common,
    decision: "BUY",
    side: "buy",
    qty: String(qty),
    latest_price: latestPrice,
    notional_estimate: Number((qty * latestPrice).toFixed(2)),
    reason: "all_entry_rules_satisfied",
  };
}

async function apiRequest({ baseUrl, endpoint, keyId, secretKey, method = "GET", body, fetchImpl = fetch }) {
  const response = await fetchImpl(`${baseUrl}${endpoint}`, {
    method,
    headers: {
      "APCA-API-KEY-ID": keyId,
      "APCA-API-SECRET-KEY": secretKey,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Alpaca request failed (${response.status}): ${await response.text()}`);
  return response.json();
}

export async function readAccountState({ keyId, secretKey, fetchImpl = fetch }) {
  const request = (endpoint) => apiRequest({ baseUrl: PAPER_BASE_URL, endpoint, keyId, secretKey, fetchImpl });
  const [account, positions] = await Promise.all([request("/v2/account"), request("/v2/positions")]);
  assert(account.paper !== false, "Refusing to trade: Alpaca account explicitly reports paper=false.");
  assert(account.status === "ACTIVE", `Refusing to trade: account status is ${account.status}.`);
  assert(account.trading_blocked !== true, "Refusing to trade: account is trading-blocked.");
  return { account, positions };
}

export async function latestPrice({ ticker, keyId, secretKey, fetchImpl = fetch }) {
  const trade = await apiRequest({ baseUrl: DATA_BASE_URL, endpoint: `/v2/stocks/${encodeURIComponent(ticker)}/trades/latest?feed=iex`, keyId, secretKey, fetchImpl });
  const price = Number(trade?.trade?.p);
  assert(Number.isFinite(price) && price > 0, `No valid latest Alpaca price for ${ticker}.`);
  return price;
}

export async function submitOrder({ intent, policy, keyId, secretKey, fetchImpl = fetch }) {
  const clientOrderId = makeClientOrderId({ ticker: intent.ticker, side: intent.side, asOf: intent.as_of, policyVersion: policy.version });
  const existing = await apiRequest({ baseUrl: PAPER_BASE_URL, endpoint: `/v2/orders:by_client_order_id?client_order_id=${encodeURIComponent(clientOrderId)}`, keyId, secretKey, fetchImpl });
  if (existing) return {
    ...intent,
    decision: "SKIPPED_DUPLICATE",
    client_order_id: clientOrderId,
    order_id: existing.id,
    order_status: existing.status,
    filled_qty: existing.filled_qty,
    filled_avg_price: existing.filled_avg_price,
    reason: "matching_client_order_id_exists",
  };
  const order = await apiRequest({
    baseUrl: PAPER_BASE_URL,
    endpoint: "/v2/orders",
    keyId,
    secretKey,
    method: "POST",
    body: { symbol: intent.ticker, qty: intent.qty, side: intent.side, type: "market", time_in_force: "day", client_order_id: clientOrderId },
    fetchImpl,
  });
  const filledQty = Number(order.filled_qty ?? 0);
  const filledPrice = Number(order.filled_avg_price);
  const isFilledSell = intent.side === "sell" && order.status === "filled" && filledQty > 0 && Number.isFinite(filledPrice) && Number.isFinite(Number(intent.avg_entry_price));
  return {
    ...intent,
    client_order_id: clientOrderId,
    order_id: order.id,
    order_status: order.status,
    filled_qty: order.filled_qty ?? "0",
    filled_avg_price: order.filled_avg_price ?? null,
    realized_pl: isFilledSell ? Number(((filledPrice - Number(intent.avg_entry_price)) * filledQty).toFixed(2)) : null,
    profit_loss_status: intent.side === "buy" ? "unrealized_until_marked_to_market" : isFilledSell ? "realized" : "pending_fill",
  };
}

export function writeAuditReport({ report, outputDirectory = path.join(projectRoot, "outputs", "action-agent") }) {
  fs.mkdirSync(outputDirectory, { recursive: true });
  const timestamp = report.evaluated_at.replace(/[:.]/g, "-");
  const file = path.join(outputDirectory, `${timestamp}.json`);
  fs.writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
  return file;
}

function printHelp() {
  process.stdout.write("Usage: node scripts/action-agent.mjs [--dry-run|--execute] [--symbols NVDA,AMD] [--policy path] [--analysis-dir path]\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) return printHelp();
  loadLocalEnv();
  const keyId = process.env.ALPACA_API_KEY_ID;
  const secretKey = process.env.ALPACA_API_SECRET_KEY;
  assert(keyId && secretKey, "Set ALPACA_API_KEY_ID and ALPACA_API_SECRET_KEY in your local environment before running this command.");
  const policy = JSON.parse(fs.readFileSync(args.policyPath, "utf8"));
  assert(policy.mode === "paper_only", "Refusing to run a non-paper policy.");
  const { account, positions } = await readAccountState({ keyId, secretKey });
  const packets = filterPacketsBySymbol(loadAnalysisPackets(args.analysisDirectory), args.symbols);
  assert(packets.length, "No Action-Agent Input packets were found.");
  const positionsBySymbol = new Map(positions.map((position) => [position.symbol, position]));
  const now = new Date();
  const decisions = [];
  for (const packet of packets) {
    const needsPrice = packet.inputs.rule_readiness === policy.require_rule_readiness && !positionsBySymbol.has(packet.inputs.ticker) && !asBoolean(packet.inputs.invalidation_breached);
    const price = needsPrice ? await latestPrice({ ticker: packet.inputs.ticker, keyId, secretKey }) : undefined;
    decisions.push(evaluatePacket({ inputs: packet.inputs, policy, account, positionsBySymbol, latestPrice: price, now }));
  }
  const orderResults = args.execute
    ? await Promise.all(decisions.filter((decision) => ["BUY", "SELL"].includes(decision.decision)).map((intent) => submitOrder({ intent, policy, keyId, secretKey })))
    : [];
  const report = {
    evaluated_at: now.toISOString(),
    mode: args.execute ? "execute" : "dry_run",
    policy_version: policy.version,
    account: { paper: true, broker_reported_paper: account.paper ?? null, status: account.status, equity: account.equity, cash: account.cash, buying_power: account.buying_power },
    positions: positions.map(({ symbol, qty, avg_entry_price, current_price, market_value, unrealized_pl, unrealized_plpc, unrealized_intraday_pl }) => ({ symbol, qty, avg_entry_price, current_price, market_value, unrealized_pl, unrealized_plpc, unrealized_intraday_pl })),
    decisions,
    order_results: orderResults,
  };
  report.audit_report = writeAuditReport({ report });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

if (process.argv[1]?.endsWith("action-agent.mjs")) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
