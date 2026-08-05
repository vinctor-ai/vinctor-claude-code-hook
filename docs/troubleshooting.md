# Troubleshooting

How to read what the hook returned and what to do next. The hook emits a single
JSON object on stdout per `PreToolUse` event. It is intentionally single-line for
Claude Code to parse; to read it by hand, pipe through `jq`:

```bash
printf '%s' '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"ls"}}' \
  | node dist/src/cli.js | jq
```

## The three decisions

| `permissionDecision` | Meaning |
|---|---|
| `allow` | Mapped, and the Vinctor service permitted it. Claude Code runs the tool. |
| `deny`  | Either the service denied it (`action_denied`) or the hook **failed closed** (any other code below). Claude Code blocks the tool. |
| `ask`   | The hook could not classify the tool call, so the decision is deferred to Claude Code's own permission prompt. **Not** a Vinctor permit. |

## `ask` — "could not classify"

`ask` means neither an operator config rule nor a built-in mapping matched, so the
call never reached the authorization service. The remedy is to add a rule to the
hook config (default `.vinctor/claude-code-hook.json`) that maps this tool call to
an `(action, resource)` pair — then it will route through `/v1/enforce` and get a
real permit/deny instead of falling to the user prompt. See
[configuration.md](configuration.md) for the rule schema and matching semantics.

## `deny` codes

The reason string is always `Denied by Vinctor authorization: <code>.` — a fixed
template with no further detail by design (see Non-disclosure below). The code
tells you *where* the deny came from:

| Code | Origin | What it means | What to do |
|---|---|---|---|
| `action_denied` | **policy** | The Vinctor service evaluated the mapped `(action, resource)` against the active grant and **denied** it. | This is a real authorization decision. To see *why* (matched scope, grant, reason), consult the Vinctor service audit — see below. If it should be permitted, adjust the grant/policy in the authorization service, not the hook. |
| `missing_auth_env` | hook | The call mapped, but one of `VINCTOR_ENDPOINT` / `VINCTOR_AGENT_KEY` / `VINCTOR_GRANT_REF` is unset in the session. | Set all three env vars in the Claude Code session. |
| `service_unavailable` | hook | `/v1/enforce` returned 5xx, timed out, errored at the network layer, or returned an unexpected status. | Check the endpoint is reachable and healthy. The hook fails closed — it will not allow a call it cannot get a decision for. |
| `invalid_config` | hook | The config file exists but its JSON or schema is invalid. | Validate `.vinctor/claude-code-hook.json` against the rule schema. An absent file is fine (built-in defaults only); only a present-but-broken file denies. Run `vinctor-claude-hook validate <path>` for a field-by-field list of every problem at once. |
| `parse_unsafe` | hook | The Bash command or file path could not be safely normalized (e.g., an embedded null byte). | Inspect the offending tool input; the hook refuses to guess at unsafe input. |
| `malformed_payload` | hook | The PreToolUse event was not valid JSON, was missing a required field, or named an unsupported tool. | Usually a matcher/wiring issue — confirm the `settings.json` matcher and that the hook is invoked only for supported tools. |

Only `action_denied` is a policy decision. Every other code is the hook **failing
closed** because it could not obtain a decision — none of them mean "the service
said no."

## Why a denial happened: the service audit

The hook deliberately does **not** put the grant reference, audit event id, matched
scope, or any tool-input content in the reason string (see the v0.1.0 design spec
§10 and the invariant ratchet tests). For operator-side debugging of an
`action_denied`, the authoritative record — which grant was checked, which scope
matched, and why it was denied — lives in the Vinctor authorization service audit
(`/v1/audit`), not in the hook output. Start there when a permit you expected came
back denied.

## Inspecting the CLI directly

```bash
node dist/src/cli.js --version    # prints the version, exits 0
node dist/src/cli.js --help       # usage: hook mode, env vars, stdin/stdout contract
```

These are the only non-hook invocations; with no flag the CLI reads a PreToolUse
event on stdin and writes a decision on stdout.
