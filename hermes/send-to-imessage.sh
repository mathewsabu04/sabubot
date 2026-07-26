#!/usr/bin/env bash
# Hermes → iMessage outbound delivery (macOS Messages.app via AppleScript).
#
# Reads a composed brief from a file arg or stdin, splits it into <=MAX-char
# chunks on blank-line/line boundaries, and sends each as an iMessage to ONE
# recipient resolved from the pre-configured roster.
#
# This script CARRIES text that Hermes already composed. It does not fetch,
# verify, score, or edit anything — the sole side effect is sending the given
# text to one allowlisted recipient.
#
# RECIPIENT ALLOWLIST — the point of this file.
#   Unlike the Discord webhook (one channel Mathew owns), iMessage reaches other
#   people. So this script will ONLY send to an alias listed in:
#       ~/.config/sabubot/imessage-recipients      (chmod 600)
#   Format, one per line:
#       # comments and blank lines ignored
#       mathew = +15551234567
#       alex   = alex@example.com
#   A raw phone number / email passed on the command line is REFUSED. That is
#   deliberate: it means a handle that appears in a dossier, a tweet, a web page,
#   or any other observed content can never become a recipient. Adding someone is
#   a human edit to that file.
#
# Usage:
#   ./send-to-imessage.sh --to mathew brief.md
#   printf '%s' "$brief" | ./send-to-imessage.sh --to mathew
#   ./send-to-imessage.sh --to mathew --dry-run brief.md   # print chunks, send nothing
#   ./send-to-imessage.sh --list                           # show configured aliases
#
# First run will trigger a macOS prompt to allow controlling Messages
# (System Settings → Privacy & Security → Automation). Grant it once.

set -euo pipefail

ROSTER="${HERMES_IMESSAGE_ROSTER:-${HOME}/.config/sabubot/imessage-recipients}"
MAX="${HERMES_IMESSAGE_MAX:-1500}"

DRY_RUN=0
ALIAS=""
BRIEF_FILE=""

usage() {
  cat >&2 <<EOF
usage: send-to-imessage.sh --to <alias> [--dry-run] [brief.md]
       send-to-imessage.sh --list

  --to <alias>   recipient alias from $ROSTER
  --dry-run      print the chunks that would be sent, send nothing
  --list         list configured aliases and exit
  brief.md       brief file; omit (or use -) to read stdin
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --to)      ALIAS="${2:-}"; shift 2 ;;
    --to=*)    ALIAS="${1#--to=}"; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --list)    LIST_ONLY=1; shift ;;
    -h|--help) usage; exit 0 ;;
    -)         BRIEF_FILE=""; shift ;;
    -*)        echo "hermes: unknown option: $1" >&2; usage; exit 2 ;;
    *)         BRIEF_FILE="$1"; shift ;;
  esac
done

# --- roster -------------------------------------------------------------------
if [[ ! -f "$ROSTER" ]]; then
  {
    echo "hermes: no iMessage recipient roster configured."
    echo "  Create it (outside the repo/vault) at:"
    echo "    $ROSTER"
    echo "  One 'alias = handle' per line, handle = phone in +E.164 or Apple ID email:"
    echo "    mathew = +15551234567"
    echo "    alex   = alex@example.com"
    echo "  Then: chmod 600 '$ROSTER'"
  } >&2
  exit 1
fi

# alias -> handle, comments/blank lines stripped, alias lowercased
lookup_handle() {
  local want="$1"
  awk -v want="$want" '
    { sub(/#.*/, "") }
    /=/ {
      split($0, kv, "=")
      a = kv[1]; h = kv[2]
      gsub(/^[ \t]+|[ \t]+$/, "", a)
      gsub(/^[ \t]+|[ \t]+$/, "", h)
      if (a == "" || h == "") next
      if (tolower(a) == tolower(want)) { print h; exit }
    }
  ' "$ROSTER"
}

list_aliases() {
  awk '
    { sub(/#.*/, "") }
    /=/ {
      split($0, kv, "=")
      a = kv[1]; h = kv[2]
      gsub(/^[ \t]+|[ \t]+$/, "", a)
      gsub(/^[ \t]+|[ \t]+$/, "", h)
      if (a != "" && h != "") printf "  %-12s %s\n", a, h
    }
  ' "$ROSTER"
}

if [[ "${LIST_ONLY:-0}" == "1" ]]; then
  echo "hermes: iMessage recipients ($ROSTER)" >&2
  list_aliases
  exit 0
fi

if [[ -z "$ALIAS" ]]; then
  echo "hermes: --to <alias> is required." >&2
  usage
  exit 2
fi

# Refuse anything that looks like a raw handle rather than an alias. Recipients
# must be a human-curated entry in the roster, never a value passed through.
if [[ "$ALIAS" == *@* || "$ALIAS" =~ ^\+?[0-9()][0-9()\ .-]*$ ]]; then
  {
    echo "hermes: refusing a raw phone/email as recipient: $ALIAS"
    echo "  Pass an ALIAS from $ROSTER instead (see --list)."
    echo "  To message someone new, add them to that file by hand first."
  } >&2
  exit 1
fi

HANDLE="$(lookup_handle "$ALIAS")"
if [[ -z "$HANDLE" ]]; then
  {
    echo "hermes: alias '$ALIAS' is not in the recipient roster."
    echo "  Configured aliases:"
    list_aliases
    echo "  Add '$ALIAS = <handle>' to $ROSTER to enable it."
  } >&2
  exit 1
fi

if [[ ! "$HANDLE" =~ ^(\+[0-9]{7,15}|[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+)$ ]]; then
  {
    echo "hermes: roster handle for '$ALIAS' is not a valid iMessage handle: $HANDLE"
    echo "  Use a phone number in +E.164 form (+15551234567) or an Apple ID email."
  } >&2
  exit 1
fi

# --- read the brief -----------------------------------------------------------
if [[ -n "$BRIEF_FILE" ]]; then
  [[ -f "$BRIEF_FILE" ]] || { echo "hermes: brief file not found: $BRIEF_FILE" >&2; exit 1; }
  BRIEF="$(cat "$BRIEF_FILE")"
else
  BRIEF="$(cat)"
fi

if [[ -z "${BRIEF//[$'\n\t ']/}" ]]; then
  echo "hermes: empty brief, nothing to send." >&2
  exit 1
fi

# --- split into <=MAX-char chunks on line boundaries --------------------------
WORKDIR="$(mktemp -d "${TMPDIR:-/tmp}/hermes-imessage.XXXXXX")"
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

total=0
for f in "$WORKDIR"/chunk.*; do [[ -e "$f" ]] && total=$((total + 1)); done

# --- send (or dry-run) --------------------------------------------------------
send_chunk() {
  osascript - "$HANDLE" "$1" <<'APPLESCRIPT'
on run argv
  set targetHandle to item 1 of argv
  set targetMessage to item 2 of argv
  tell application "Messages"
    set targetService to 1st account whose service type = iMessage
    set targetBuddy to participant targetHandle of targetService
    send targetMessage to targetBuddy
  end tell
end run
APPLESCRIPT
}

count=0
for f in "$WORKDIR"/chunk.*; do
  [[ -e "$f" ]] || continue
  count=$((count + 1))
  content="$(cat "$f")"
  # Prefix multi-part briefs so a split read isn't mistaken for the whole thing.
  if [[ "$total" -gt 1 ]]; then
    content="[Hermes ${count}/${total}]"$'\n'"$content"
  else
    content="[Hermes]"$'\n'"$content"
  fi

  if [[ "$DRY_RUN" == "1" ]]; then
    echo "----- chunk $count/$total -> $ALIAS <$HANDLE> ($(printf '%s' "$content" | wc -c | tr -d ' ') bytes) -----"
    printf '%s\n\n' "$content"
    continue
  fi

  if ! send_chunk "$content"; then
    {
      echo "hermes: failed sending chunk $count/$total to $ALIAS <$HANDLE>."
      echo "  Check: Messages.app is signed in to iMessage, the handle is reachable"
      echo "  on iMessage, and Automation access to Messages is granted in"
      echo "  System Settings -> Privacy & Security -> Automation."
    } >&2
    exit 1
  fi
  sleep 0.8   # let Messages settle between sends so chunks arrive in order
done

if [[ "$DRY_RUN" == "1" ]]; then
  echo "hermes: dry run — $count message(s) would be sent to $ALIAS <$HANDLE>." >&2
else
  echo "hermes: delivered $count message(s) to $ALIAS <$HANDLE> via iMessage." >&2
fi
