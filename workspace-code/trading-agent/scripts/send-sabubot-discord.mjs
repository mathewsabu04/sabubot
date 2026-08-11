#!/usr/bin/env node

import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const DISCORD_API = "https://discord.com/api/v10";
const configDirectory = path.join(homedir(), ".config", "sabubot");
const defaultTokenFile = path.join(configDirectory, "discord-bot-token");
const defaultConfigFile = path.join(configDirectory, "bot.json");
const maxDiscordMessageLength = 1900;

function option(args, name, fallback = null) {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1] ?? fallback;
}

function firstMeaningfulLine(text) {
  return text.split(/\r?\n/).map((line) => line.trim()).find((line) => line && !line.startsWith("#")) ?? "";
}

export function parseArgs(args) {
  if (args.includes("--help")) return { help: true };
  const file = option(args, "--file");
  if (!file) throw new Error("Missing required --file <summary.md> option.");
  return { file, channelId: option(args, "--channel"), dryRun: args.includes("--dry-run") };
}

export function chunkMessage(message, maxLength = maxDiscordMessageLength) {
  const chunks = [];
  let remaining = message.trim();
  while (remaining.length > maxLength) {
    const breakAt = Math.max(remaining.lastIndexOf("\n", maxLength), remaining.lastIndexOf(" ", maxLength));
    const boundary = breakAt > 0 ? breakAt : maxLength;
    chunks.push(remaining.slice(0, boundary).trim());
    remaining = remaining.slice(boundary).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

export function loadDiscordConfiguration({ env = process.env, tokenFile = defaultTokenFile, configFile = defaultConfigFile } = {}) {
  const token = env.SABUBOT_DISCORD_BOT_TOKEN?.trim()
    || env.HERMES_DISCORD_BOT_TOKEN?.trim()
    || (fs.existsSync(tokenFile) ? firstMeaningfulLine(fs.readFileSync(tokenFile, "utf8")) : "");
  let config = {};
  if (fs.existsSync(configFile)) {
    try {
      config = JSON.parse(fs.readFileSync(configFile, "utf8"));
    } catch {
      throw new Error(`Discord configuration is not valid JSON: ${configFile}`);
    }
  }
  return { token, channelId: config.hermesChannelId };
}

export async function postDiscordSummary({ content, channelId, token, fetchImpl = fetch }) {
  if (!token) throw new Error("Sabubot Discord bot token is not configured.");
  if (!channelId) throw new Error("Sabubot Discord briefs channel is not configured.");
  const messages = chunkMessage(content);
  if (!messages.length) throw new Error("Summary is empty; refusing to post an empty Discord message.");
  for (const message of messages) {
    const response = await fetchImpl(`${DISCORD_API}/channels/${encodeURIComponent(channelId)}/messages`, {
      method: "POST",
      headers: { Authorization: `Bot ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ content: message }),
    });
    if (!response.ok) throw new Error(`Discord bot post failed (${response.status}): ${await response.text()}`);
  }
  return { channelId, messagesSent: messages.length };
}

function printHelp() {
  process.stdout.write("Usage: node scripts/send-sabubot-discord.mjs --file <summary.md> [--channel <id>] [--dry-run]\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) return printHelp();
  const content = fs.readFileSync(args.file, "utf8").trim();
  const configuration = loadDiscordConfiguration();
  const channelId = args.channelId ?? configuration.channelId;
  const chunks = chunkMessage(content);
  if (!chunks.length) throw new Error("Summary is empty; refusing to post an empty Discord message.");
  if (args.dryRun) {
    process.stdout.write(`${JSON.stringify({ dry_run: true, channel_id: channelId ?? null, messages: chunks.length }, null, 2)}\n`);
    return;
  }
  const result = await postDiscordSummary({ content, channelId, token: configuration.token });
  process.stdout.write(`${JSON.stringify({ channel_id: result.channelId, messages_sent: result.messagesSent }, null, 2)}\n`);
}

if (process.argv[1]?.endsWith("send-sabubot-discord.mjs")) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
