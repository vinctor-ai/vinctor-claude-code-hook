#!/usr/bin/env bash
# PreToolUse probe wrapper — measurement harness ONLY (not the production hook).
#
# Reads a PreToolUse event on stdin, records WHICH tool_name arrived and how the
# hook would classify it, then returns `allow` so the tool proceeds and the same
# run can observe subsequent tools.
#
# Non-disclosure invariant: this persists ONLY the tool_name and the MAPPED
# action/resource/source/decision (all model-facing-safe fields produced by
# `explain`). It never writes the raw event, raw command/path/url (explain's
# `matchInput`), tool_input, or any grant_ref to the log.
#
# Env (set by run-probe.sh):
#   VINCTOR_PROBE_CLI  absolute path to dist/src/cli.js
#   VINCTOR_PROBE_LOG  absolute path to the append-only observation log (jsonl)
set -euo pipefail
EVENT="$(cat)"
EXPLAIN="$(printf '%s' "$EVENT" | node "$VINCTOR_PROBE_CLI" explain --json 2>/dev/null || echo '{}')"
printf '%s' "$EVENT" | node -e '
let s = "";
process.stdin.on("data", (d) => (s += d)).on("end", () => {
  let tn = "?";
  try { tn = JSON.parse(s).tool_name || "?"; } catch {}
  let ex = {};
  try { ex = JSON.parse(process.argv[1]); } catch {}
  // Only safe, mapped fields — never matchInput / tool_input / grant_ref.
  const safe = {
    tool_name: tn,
    decision: ex.decision ?? null,
    action: ex.action ?? null,
    resource: ex.resource ?? null,
    source: ex.source ?? null,
  };
  require("fs").appendFileSync(process.argv[2], JSON.stringify(safe) + "\n");
});' "$EXPLAIN" "$VINCTOR_PROBE_LOG"
printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}'
