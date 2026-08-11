import assert from "node:assert/strict";
import { chunkMessage, parseArgs, postDiscordSummary } from "../scripts/send-sabubot-discord.mjs";

assert.deepEqual(parseArgs(["--file", "/tmp/summary.md", "--channel", "123", "--dry-run"]), {
  file: "/tmp/summary.md", channelId: "123", dryRun: true,
});
assert.throws(() => parseArgs([]), /Missing required/);
assert.deepEqual(chunkMessage("one\ntwo", 4), ["one", "two"]);

const calls = [];
const result = await postDiscordSummary({
  content: "first\nsecond", channelId: "123", token: "secret", fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return { ok: true, status: 200, text: async () => "" };
  },
});
assert.deepEqual(result, { channelId: "123", messagesSent: 1 });
assert.equal(calls[0].url, "https://discord.com/api/v10/channels/123/messages");
assert.equal(calls[0].options.headers.Authorization, "Bot secret");
assert.equal(calls[0].options.body, JSON.stringify({ content: "first\nsecond" }));

console.log("Sabubot Discord sender tests passed");
