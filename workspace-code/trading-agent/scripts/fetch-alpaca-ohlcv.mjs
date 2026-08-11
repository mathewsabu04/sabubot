#!/usr/bin/env node

import { analyzeOhlcv } from "./technical-analysis.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ALPACA_BARS_URL = "https://data.alpaca.markets/v2/stocks/bars";
const DEFAULT_FEED = "iex";
const DAILY_LOOKBACK_DAYS = 420;
const TWO_HOUR_LOOKBACK_DAYS = 210;

export function loadLocalEnv(envPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".env")) {
  if (!fs.existsSync(envPath)) return false;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!match || process.env[match[1]]) continue;
    const value = match[2].replace(/^(['"])(.*)\1$/, "$2");
    process.env[match[1]] = value;
  }
  return true;
}

function option(args, name, fallback = null) {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1] ?? fallback;
}

function assertOption(value, name) {
  if (!value) throw new Error(`Missing required ${name} option.`);
  return value;
}

function isoDate(date) {
  return date.toISOString().slice(0, 10);
}

function marketParts(timestamp) {
  const values = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(timestamp));
  return Object.fromEntries(values.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
}

function marketDate(timestamp) {
  const parts = marketParts(timestamp);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function isCompletedRegularBar(bar, timeframe, now) {
  const currentMarketDate = marketDate(now.toISOString());
  const parts = marketParts(bar.t);
  if (marketDate(bar.t) >= currentMarketDate) return false;
  if (timeframe === "1Day") return !["Sat", "Sun"].includes(parts.weekday);

  const minuteOfDay = Number(parts.hour) * 60 + Number(parts.minute);
  return !["Sat", "Sun"].includes(parts.weekday) && minuteOfDay >= 570 && minuteOfDay < 960;
}

function normalizeBars(priceBars, rawBars, timeframe, feed, now) {
  const rawVolumeByTimestamp = new Map(rawBars.map((bar) => [bar.t, bar.v]));
  const volumeReliable = feed === "sip" || feed === "delayed_sip";
  return priceBars
    .filter((bar) => isCompletedRegularBar(bar, timeframe, now))
    .map((bar) => ({
      timestamp: bar.t,
      open: bar.o,
      high: bar.h,
      low: bar.l,
      close: bar.c,
      adjustedClose: bar.c,
      volume: rawVolumeByTimestamp.get(bar.t) ?? bar.v,
      completed: true,
      regularSession: true,
      volumeReliable,
    }));
}

async function fetchBarsPage({ symbol, timeframe, start, end, feed, adjustment, pageToken, fetchImpl, keyId, secretKey }) {
  const url = new URL(ALPACA_BARS_URL);
  url.searchParams.set("symbols", symbol);
  url.searchParams.set("timeframe", timeframe);
  url.searchParams.set("start", start);
  url.searchParams.set("end", end);
  url.searchParams.set("adjustment", adjustment);
  url.searchParams.set("feed", feed);
  url.searchParams.set("limit", "10000");
  if (pageToken) url.searchParams.set("page_token", pageToken);

  const response = await fetchImpl(url, {
    headers: {
      "APCA-API-KEY-ID": keyId,
      "APCA-API-SECRET-KEY": secretKey,
    },
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Alpaca market-data request failed (${response.status}): ${detail}`);
  }
  return response.json();
}

export async function fetchAlpacaBars({ symbol, timeframe, start, end, feed = DEFAULT_FEED, adjustment, keyId, secretKey, fetchImpl = fetch }) {
  const bars = [];
  let pageToken = null;
  do {
    const page = await fetchBarsPage({ symbol, timeframe, start, end, feed, adjustment, pageToken, fetchImpl, keyId, secretKey });
    bars.push(...(page.bars?.[symbol] ?? []));
    pageToken = page.next_page_token ?? null;
  } while (pageToken);
  return bars;
}

export async function fetchAlpacaOhlcv({ symbol, feed = DEFAULT_FEED, keyId, secretKey, now = new Date(), fetchImpl = fetch }) {
  const end = now.toISOString();
  const dailyStart = isoDate(new Date(now.getTime() - DAILY_LOOKBACK_DAYS * 86_400_000));
  const twoHourStart = isoDate(new Date(now.getTime() - TWO_HOUR_LOOKBACK_DAYS * 86_400_000));
  const requests = [
    fetchAlpacaBars({ symbol, timeframe: "1Day", start: dailyStart, end, feed, adjustment: "all", keyId, secretKey, fetchImpl }),
    fetchAlpacaBars({ symbol, timeframe: "1Day", start: dailyStart, end, feed, adjustment: "raw", keyId, secretKey, fetchImpl }),
    fetchAlpacaBars({ symbol, timeframe: "2Hour", start: twoHourStart, end, feed, adjustment: "all", keyId, secretKey, fetchImpl }),
    fetchAlpacaBars({ symbol, timeframe: "2Hour", start: twoHourStart, end, feed, adjustment: "raw", keyId, secretKey, fetchImpl }),
  ];
  const [dailyAdjusted, dailyRaw, twoHourAdjusted, twoHourRaw] = await Promise.all(requests);
  return {
    symbol,
    provider: "Alpaca Market Data API",
    timezone: "America/New_York",
    retrievedAt: now.toISOString(),
    adjustmentMethod: "adjustment=all prices; adjustment=raw volume",
    feed,
    volumeReliability: feed === "sip" || feed === "delayed_sip" ? "market_wide" : "single_exchange_iex",
    missingBars: "not assessed; Alpaca does not return explicit missing-bar metadata",
    daily: normalizeBars(dailyAdjusted, dailyRaw, "1Day", feed, now),
    twoHour: normalizeBars(twoHourAdjusted, twoHourRaw, "2Hour", feed, now),
  };
}

export function parseArgs(args) {
  if (args.includes("--help")) return { help: true };
  return {
    symbol: assertOption(option(args, "--symbol"), "--symbol"),
    researchGate: option(args, "--research-gate", "research_unknown"),
    feed: option(args, "--feed", DEFAULT_FEED),
  };
}

function printHelp() {
  process.stdout.write("Usage: node scripts/fetch-alpaca-ohlcv.mjs --symbol NVDA --research-gate research_supported [--feed iex|sip|delayed_sip]\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) return printHelp();
  loadLocalEnv();
  const keyId = process.env.ALPACA_API_KEY_ID;
  const secretKey = process.env.ALPACA_API_SECRET_KEY;
  if (!keyId || !secretKey) throw new Error("Set ALPACA_API_KEY_ID and ALPACA_API_SECRET_KEY in your local environment before running this command.");
  const data = await fetchAlpacaOhlcv({ symbol: args.symbol.toUpperCase(), feed: args.feed, keyId, secretKey });
  process.stdout.write(`${JSON.stringify(analyzeOhlcv({ ...data, researchGate: args.researchGate }), null, 2)}\n`);
}

const runningAsScript = process.argv[1]?.endsWith("fetch-alpaca-ohlcv.mjs");
if (runningAsScript) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
