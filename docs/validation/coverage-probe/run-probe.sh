#!/usr/bin/env bash
# Runtime emission probe: drive a pinned Claude Code build through each tool
# category and record which tools actually emit a PreToolUse event to the hook.
#
# This answers the RUNTIME-dependent question only ("does the runtime send a
# PreToolUse for tool X?"). Classification behavior is deterministic and is
# measured separately by explain-matrix.sh (no runtime needed).
#
# Usage:  ./run-probe.sh [path/to/dist/src/cli.js]
# Default CLI path resolves to this repo's build.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CLI="${1:-$(cd "$HERE/../../.." && pwd)/dist/src/cli.js}"
[ -f "$CLI" ] || { echo "cli.js not found at $CLI — run 'npm run build' first" >&2; exit 1; }
command -v claude >/dev/null || { echo "claude CLI not found on PATH" >&2; exit 1; }

VERSION="$(claude --version 2>/dev/null | head -1)"
PROBE="$(mktemp -d "${TMPDIR:-/tmp}/vinctor-cov.XXXXXX")"
export VINCTOR_PROBE_CLI="$CLI"
export VINCTOR_PROBE_LOG="$PROBE/hook-observed.jsonl"
mkdir -p "$PROBE/.claude" "$PROBE/work"
cp "$HERE/probe-wrapper.sh" "$PROBE/probe-wrapper.sh"
chmod +x "$PROBE/probe-wrapper.sh"
printf 'alpha\nbeta\ngamma\n' > "$PROBE/work/seed.txt"

cat > "$PROBE/.claude/settings.json" <<JSON
{ "hooks": { "PreToolUse": [ { "matcher": "Bash|Read|Write|Edit|MultiEdit|WebFetch|WebSearch|mcp__.*",
  "hooks": [ { "type": "command", "command": "$PROBE/probe-wrapper.sh" } ] } ] } }
JSON

# A category run with a watchdog (macOS has no coreutils `timeout`).
runcat () { # label  prompt  allowedTools
  : > "$VINCTOR_PROBE_LOG"
  ( cd "$PROBE" && perl -e 'alarm shift; exec @ARGV' 180 \
      claude -p "$2" --permission-mode acceptEdits --allowedTools "$3" --output-format json \
      >/dev/null 2>&1 || true )
  printf '%-12s observed: %s\n' "$1" "$(sort -u "$VINCTOR_PROBE_LOG" 2>/dev/null | tr '\n' ' ')"
}

echo "Claude Code: $VERSION"
echo "Probe dir:   $PROBE"
echo "-- runtime PreToolUse emission --"
runcat "Bash"      "Use the Bash tool to run exactly: echo cov-bash. Nothing else." "Bash"
runcat "Read"      "Use the Read tool to read the file work/seed.txt. Nothing else." "Read"
runcat "Write"     "Use the Write tool to create work/new.txt containing the text hello. Nothing else." "Write"
runcat "Edit"      "Use the Edit tool to change beta to BETA in work/seed.txt. Nothing else." "Edit"
runcat "MultiEdit" "Use the MultiEdit tool to change alpha to A and gamma to G in work/seed.txt in one call. Nothing else." "MultiEdit Edit"
runcat "WebFetch"  "Use the WebFetch tool to fetch https://example.com and report the title. Nothing else." "WebFetch"
runcat "WebSearch" "Use the WebSearch tool to search the web for: example domain. Nothing else." "WebSearch"
echo "-- MCP: configure an MCP server in $PROBE/.mcp.json and add a runcat line to measure mcp__<server>__<tool> --"
echo "(left unmeasured by default; this probe ships no MCP server)"
