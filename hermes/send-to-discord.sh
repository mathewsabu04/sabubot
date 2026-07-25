#!/usr/bin/env bash
# Hermes → Discord outbound delivery.
#
# Reads a composed brief from a file arg ($1) or stdin, splits it into
# <=1900-char chunks on blank-line/line boundaries, and POSTs each as a message
# to the configured Discord webhook, branded as "Hermes".
#
# This script CARRIES text that Hermes already composed. It does not fetch,
# verify, score, or edit anything — keep it that way. The only side effect is
# posting the given text to the one pre-configured channel.
#
# Webhook URL resolution (first hit wins):
#   1. $HERMES_DISCORD_WEBHOOK
#   2. first line starting with https:// in ~/.config/sabubot/discord-webhook
# The URL is a secret and never lives in the repo/vault.
#
# Usage:
#   ./send-to-discord.sh brief.md
#   printf '%s' "$brief" | ./send-to-discord.sh
#   ./send-to-discord.sh --dry-run brief.md   # print chunks, send nothing

set -euo pipefail

DRY_RUN=0
if [[ "${1:-}" == "--dry-run" ]]; then DRY_RUN=1; shift; fi

WEBHOOK="${HERMES_DISCORD_WEBHOOK:-}"
CONF="${HOME}/.config/sabubot/discord-webhook"
if [[ -z "$WEBHOOK" && -f "$CONF" ]]; then
  WEBHOOK="$(grep -m1 '^https://' "$CONF" || true)"
fi

if [[ ! "$WEBHOOK" =~ ^https://(canary\.|ptb\.)?discord(app)?\.com/api/webhooks/[0-9]+/.+ ]]; then
  {
    echo "hermes: no valid Discord webhook configured."
    echo "  Put the webhook URL as the only https:// line of:"
    echo "    $CONF"
    echo "  (or export HERMES_DISCORD_WEBHOOK). Get one in Discord:"
    echo "    Server Settings -> Integrations -> Webhooks -> New Webhook -> Copy Webhook URL."
  } >&2
  exit 1
fi

# --- read the brief -----------------------------------------------------------
if [[ $# -ge 1 && "${1:-}" != "-" ]]; then
  [[ -f "$1" ]] || { echo "hermes: brief file not found: $1" >&2; exit 1; }
  BRIEF="$(cat "$1")"
else
  BRIEF="$(cat)"
fi

if [[ -z "${BRIEF//[$'\n\t ']/}" ]]; then
  echo "hermes: empty brief, nothing to send." >&2
  exit 1
fi

# --- split into <=MAX-char chunks on line boundaries --------------------------
MAX=1900
WORKDIR="$(mktemp -d "${TMPDIR:-/tmp}/hermes-discord.XXXXXX")"
trap 'rm -rf "$WORKDIR"' EXIT

printf '%s' "$BRIEF" | awk -v max="$MAX" -v dir="$WORKDIR" '
  function flush(   f) {
    if (buf != "") { n++; f = sprintf("%s/chunk.%04d", dir, n); print buf > f; close(f); buf = "" }
  }
  {
    line = $0
    if (length(buf) + length(line) + 1 > max) {
      flush()
      while (length(line) > max) {
        n++; f = sprintf("%s/chunk.%04d", dir, n)
        print substr(line, 1, max) > f; close(f)
        line = substr(line, max + 1)
      }
    }
    buf = (buf == "" ? line : buf "\n" line)
  }
  END { flush() }
'

# --- send (or dry-run) --------------------------------------------------------
count=0
for f in "$WORKDIR"/chunk.*; do
  [[ -e "$f" ]] || continue
  count=$((count + 1))
  content="$(cat "$f")"
  if [[ "$DRY_RUN" == "1" ]]; then
    echo "----- chunk $count ($(wc -c < "$f" | tr -d ' ') bytes) -----"
    cat "$f"; echo
    continue
  fi
  jq -n --arg u "Hermes" --arg c "$content" '{username:$u, content:$c}' \
    | curl -sS -f -H "Content-Type: application/json" -X POST --data-binary @- "$WEBHOOK" >/dev/null
  sleep 0.7   # stay under Discord's webhook rate limit between messages
done

if [[ "$DRY_RUN" == "1" ]]; then
  echo "hermes: dry run — $count message(s) would be sent to Discord." >&2
else
  echo "hermes: delivered $count message(s) to Discord." >&2
fi
