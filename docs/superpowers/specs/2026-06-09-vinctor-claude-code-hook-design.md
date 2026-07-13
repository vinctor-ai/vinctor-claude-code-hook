# Vinctor Claude Code Hook — Design Spec

> **Status:** Boundary Preview
> **Date:** 2026-06-09
> **Source:** `superpowers:brainstorming` session
> **Authoritative for:** v0.1.0

---

## 1. Scope

This document specifies the v0.1.0 ("Boundary Preview") design for a Claude Code `PreToolUse` hook that routes selected tool calls through the Vinctor authorization service before execution.

### 1.1 In scope
- A single Node CLI binary, `vinctor-claude-hook`, invoked by Claude Code per `PreToolUse` event.
- Mapping of Claude Code tool input into `(action, resource)` pairs per the Vinctor v1 scope vocabulary.
- A synchronous call to the Vinctor authorization service `POST /v1/enforce` per mapped call.
- A Claude Code-compatible three-state output: `allow`, `deny`, or `ask`.
- Deterministic fail-closed behavior on all error paths.
- Internal modules organized by layered responsibility.

### 1.2 Out of scope (v0.1.0)
- Library / programmatic API. Only the CLI binary is a public interface.
- Multi-runtime abstraction. This repo is Claude Code-specific.
- Hook-local audit log. The Vinctor service audit is the single canonical record.
- Approval workflow, sandboxing, OS-level interception, raw shell interception.
- LLM-based risk classification or content safety.
- Slash commands or control plane UX.
- npm registry publication.
- Modifying the main Vinctor repository or extending the v1 API contract.

### 1.3 Boundary statement
This repository implements one runtime boundary for Claude Code. It does not provide grant management, policy evaluation, audit storage, revocation lifecycle, or any other authorization service concern. Those remain in the main Vinctor authorization service. The hook is a thin Claude Code adapter.

---

## 2. PreToolUse as the Primary Design Contract

Claude Code's `PreToolUse` hook lifecycle drives the design: event input shape, matcher/tool coverage, permission-decision output schema, fail-closed semantics, and reason-string content. The hook is invoked by Claude Code as a configured pre-execution lifecycle hook. It is not raw shell interception, not a plugin, and not a standalone authorization service.

---

## 3. Tool Coverage

The hook handles the following Claude Code tools:
- `Bash`
- `Read`
- `Write`
- `Edit`
- `MultiEdit`

The operator's `settings.json` matcher SHOULD list the five tools explicitly. If a tool reaches the hook for which there is no mapping (config or built-in), the result is `Unmapped` (see §6, §9) and the hook returns `ask`.

---

## 4. Authorization Service Connection

### 4.1 Environment variables

| Variable | Required | Purpose |
|---|---|---|
| `VINCTOR_ENDPOINT` | yes | Base URL of the Vinctor authorization service. |
| `VINCTOR_AGENT_KEY` | yes | Agent API key (`aak_…`). Sent as `X-Agent-Key` header. |
| `VINCTOR_GRANT_REF` | yes | Opaque grant reference (`grt_…`). Sent in the `/v1/enforce` body. Never echoed to any output. |
| `VINCTOR_CLAUDE_CODE_HOOK_CONFIG` | no | Override default config file path. |

Missing any of the three required variables for a *mapped* call returns `deny: missing_auth_env`. The check happens only after mapping; an `Unmapped` call short-circuits to `ask` without inspecting auth state.

### 4.2 `/v1/enforce` request — strict v1 contract

Body **MUST** contain exactly these three fields and no others:
```json
{
  "grant_ref": "grt_…",
  "action": "…",
  "resource": "…"
}
```

The hook MUST NOT add `client_metadata`, `boundary`, `tool`, `command_hash`, raw command text, `agent_id`, `task_id`, or any other field. Contract extension is a separate concern, owned by the main Vinctor repository via a separate ADR/PR.

### 4.3 `/v1/enforce` response handling

| Service response | Hook outcome |
|---|---|
| 200 with `decision: "permit"` | `allow` |
| 403 with `decision: "deny"` | `deny: action_denied` |
| 5xx | `deny: service_unavailable` |
| Network error / timeout | `deny: service_unavailable` |
| Any other status (including unexpected 4xx) | `deny: service_unavailable` |

The hook does not interpret service errors beyond "could not resolve."

---

## 5. Output Model — Three States

### 5.1 Output envelope (Claude Code compatible)

All outputs share this shape:
```json
{
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "permissionDecision": "<allow|deny|ask>",
    "permissionDecisionReason": "<string; omitted on allow>"
  }
}
```

The hook does not emit `updatedInput`, `additionalContext`, `defer`, or other extension fields in v0.1.0.

### 5.2 Per-decision shape

**allow**
```json
{
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "permissionDecision": "allow"
  }
}
```
`permissionDecisionReason` is omitted on allow.

**ask** (only emitted for `Unmapped`)
```json
{
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "permissionDecision": "ask",
    "permissionDecisionReason": "Vinctor authorization could not classify this tool call. Decision deferred to user."
  }
}
```

**deny** (one template, code-keyed)
```json
{
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "permissionDecision": "deny",
    "permissionDecisionReason": "Denied by Vinctor authorization: <code>."
  }
}
```
where `<code>` is one of the six codes defined in §9.2.

### 5.3 Visibility model for reasons

Claude Code treats `permissionDecisionReason` differently per decision:
- For `deny`, Claude may receive the reason.
- For `allow` and `ask`, Claude Code may show the reason to the user.

All reason strings use fixed templates and do not interpolate dynamic authorization or tool data. In all cases, the hook MUST NOT include `grant_ref`, `audit_event_id`, mapped `action`/`resource`, or original/normalized `tool_input` in any reason.

---

## 6. Mapping Resolution

### 6.1 Resolution layers

The hook resolves an input event to one of two outcomes, in this order:

1. **Operator config** — rules from the operator's config file (if present).
2. **Built-in defaults** — code-level rules shipped with the hook, including classifier-aware refinement for known command families.

If neither layer matches, the result is `Unmapped`. Operator config always overrides built-in defaults. Within each layer, specificity wins (see §6.3).

### 6.2 Algorithm

Input: `ParsedEvent { tool, normalizedInput }`
Output: `{ kind: "Mapped", action, resource } | { kind: "Unmapped" }`

```
1. Operator config
   1a. Collect rules whose tool matches and whose matchType evaluation passes.
   1b. If candidates ≥ 1: sort by specificity (§6.3); return top → Mapped.
   1c. Else: continue.

2. Built-in defaults
   2a. If tool == Bash and the first whitespace-separated token of
       normalizedInput names a known command family, call that family's
       classifier. The classifier returns one of:
         · Mapped { action, resource }
             → return Mapped. Defaults patterns are NOT evaluated.
         · RecognizedButUnclassified
             → return Unmapped (the hook emits ask).
               The family is recognized but flags/targets cannot be
               safely classified. The hook does not fall through to
               generic patterns for this command; misclassification is
               worse than ask.
         · NotApplicable
             → fall through to 2b. The classifier recognized the family
               but chose not to classify this specific invocation
               (e.g., a read-only listing).
   2b. Evaluate pattern rules in defaults/* in deterministic order:
         secrets → protected-files → release-publish →
         infra-ops → exfiltration
       Within each category, sort candidates by specificity (§6.3); return
       the first match → Mapped.
   2c. Nothing matched → Unmapped.
```

### 6.3 Specificity sort (used in both layers)

Within a candidate set:
1. matchType priority: `exact` > `prefix` > `glob`.
2. Within the same matchType, by tie-breaker order:
   1. More literal tokens > fewer.
   2. Fewer wildcards > more.
   3. Longer pattern length > shorter.
3. Final tie: in `config`, declaration order in the JSON wins. In `defaults`, file/declaration order wins. The result is deterministic.

### 6.4 Classifier semantics — authority

The principle: **when a classifier recognizes a command family, its result is authoritative for that command family.** A classifier exists to prevent unsafe generic classification of commands it understands.

- `Mapped` ends mapping. Defaults patterns do not run.
- `RecognizedButUnclassified` ends mapping. The hook emits `ask`. Default patterns do not get a fallback shot, because that would produce a generic answer for a family-specific situation the classifier already determined unsafe to classify.
- `NotApplicable` is the only branch that falls through to defaults. The classifier signals "this is in my family, but I have no specific classification for it; treat it as if no classifier had run."

### 6.5 Operator override

Operator config (layer 1) is always evaluated before built-in defaults (layer 2). An operator can therefore:
- Override a built-in mapping by writing a more-specific config rule (or one with a higher-specificity matchType).
- Add mappings for command families that have no built-in classifier.
- Add environment-specific infra / exfiltration mappings.

The hook does not provide config-side disabling of specific built-in patterns or classifiers in v0.1.0. If a built-in mapping creates friction, the operator writes a config rule that covers the same input and assigns a different `(action, resource)`. Category-level toggles are an ADR-backed future addition.

---

## 7. Built-in Defaults Coverage

### 7.1 Categories and depth

| Category | Depth | Reason |
|---|---|---|
| secrets / credentials | Deep | Broadly applicable to any Claude Code workflow. |
| protected files | Deep | Broadly applicable. |
| release / publish | Deep | Broadly applicable. |
| infra / production ops | Skeletal | Highly environment-dependent. Operator extension expected. |
| exfiltration / external transfer | Skeletal | Highly environment-dependent. Operator extension expected. |

Total target: approximately 30 built-in patterns plus a small number of argument-aware classifiers. Not 50+. Not exhaustive.

### 7.2 Framing in docs

The defaults are **preview mapping defaults**, not a comprehensive security policy and not final authorization decisions. They normalize Claude Code tool calls into `(action, resource)` pairs. The Vinctor authorization service still makes every permit/deny decision.

The README and docs must include language equivalent to:

> v0.1.0 includes built-in mapping defaults for common high-impact Claude Code actions. Environment-specific infra and external-transfer rules should be added by the operator.

### 7.3 Specific patterns and classifiers — implementation phase

The exact list of patterns per category, the specific argument-aware classifier families (initial candidates: `git`, `npm` / `pnpm` / `yarn`, `docker`, `gh`), and the exact flag-to-`(action, resource)` mappings per classifier are implementation-design decisions captured in the implementation plan, not in this design spec. They will be validated through tests per §13.

Examples in README, docs, and demo prioritize secrets, protected files, release / publish, and environment-specific infra patterns. `git push --force` MUST NOT be the primary public-facing example.

---

## 8. Config File

### 8.1 Location and resolution

- Default path: `.vinctor/claude-code-hook.json` (relative to the hook's process working directory).
- Override env: `VINCTOR_CLAUDE_CODE_HOOK_CONFIG`. If set, this path replaces the default.
- The config file is **optional in Boundary Preview**.
  - Absent → built-in defaults only. No error.
  - Present but JSON or schema invalid → `deny: invalid_config`.

The runtime-specific env name is used (rather than a generic `VINCTOR_HOOK_CONFIG`) so future runtime hooks (Codex, Hermes) can coexist with their own configs without naming conflicts.

### 8.2 Top-level envelope

```json
{
  "version": 1,
  "rules": [
    {
      "tool": "Bash",
      "matchType": "prefix",
      "pattern": "npm publish",
      "action": "deploy",
      "resource": "npm/package"
    },
    {
      "tool": "Read",
      "matchType": "glob",
      "pattern": "**/.env*",
      "action": "read",
      "resource": "secret/env"
    },
    {
      "tool": "Edit",
      "matchType": "glob",
      "pattern": "**/.github/workflows/*.yml",
      "action": "write",
      "resource": "ci/workflow"
    }
  ]
}
```

`version` is reserved for forward compatibility. v0.1.0 accepts only `1`.

### 8.3 Rule schema

| Field | Type | Notes |
|---|---|---|
| `tool` | enum: `Bash` / `Read` / `Write` / `Edit` / `MultiEdit` | Tool discriminator. |
| `matchType` | enum: `exact` / `prefix` / `glob` | No `regex` in v0.1.0. |
| `pattern` | string | Match pattern per matchType semantics (§6.3, §8.4, §8.5). |
| `action` | enum: `read` / `write` / `execute` / `deploy` / `delete` / `send` | v1 action verbs only. |
| `resource` | string | Resource ID per the v1 scope vocabulary. No wildcards in the resource field at config time. |

### 8.4 Glob semantics

- `*` matches a single path segment for file paths, and any character span within a single whitespace-separated Bash token for Bash commands.
- `**` matches across path segments for file paths, and across whitespace-separated tokens for Bash commands.
- The implementation MUST use one deterministic glob library; the choice is decided in the implementation plan and documented there.

### 8.5 Bash normalization

- `trim()` leading and trailing whitespace.
- Collapse consecutive whitespace runs to a single space.
- Do NOT perform shell interpretation, environment-variable substitution, quote stripping, or alias expansion.
- If safe normalization is impossible, return `deny: parse_unsafe`.

### 8.6 Path normalization (file tools)

- Resolve `~` to the home directory at hook runtime.
- Resolve `.` and `..` against the hook's process working directory (set by Claude Code to the project root).
- Collapse repeated `/`.
- Treat trailing slashes as path-only (no semantic difference).
- If safe normalization is impossible (e.g., embedded null bytes), return `deny: parse_unsafe`.

---

## 9. Fail-Closed Inventory

### 9.1 `ask` paths (exactly one)
- `Unmapped` result from mapping resolution (§6).

### 9.2 `deny` codes

| Code | Layer | Trigger |
|---|---|---|
| `malformed_payload` | parser | PreToolUse JSON parse failure, missing required field, schema violation. |
| `parse_unsafe` | parser | Bash tokenization or path normalization cannot be safely completed. |
| `invalid_config` | config | Config file exists but JSON or schema is invalid. |
| `missing_auth_env` | hook | After a mapped call, one of `VINCTOR_ENDPOINT` / `VINCTOR_AGENT_KEY` / `VINCTOR_GRANT_REF` is missing. |
| `service_unavailable` | enforce-client | `/v1/enforce` returns 5xx, times out, errors at the network layer, or returns an unexpected non-permit/non-403 status. |
| `action_denied` | enforce-client | `/v1/enforce` returns 403 with `decision: "deny"`. |

`missing_auth_env` is checked only after mapping. `Unmapped` short-circuits to `ask` without inspecting auth state.

### 9.3 Reason templates (verbatim)

- `Denied by Vinctor authorization: malformed_payload.`
- `Denied by Vinctor authorization: parse_unsafe.`
- `Denied by Vinctor authorization: invalid_config.`
- `Denied by Vinctor authorization: missing_auth_env.`
- `Denied by Vinctor authorization: service_unavailable.`
- `Denied by Vinctor authorization: action_denied.`
- (ask) `Vinctor authorization could not classify this tool call. Decision deferred to user.`

The output module holds these as a fixed set. The tests (§13.3) assert that every emitted reason string is exactly one of these.

---

## 10. Non-Disclosure Guarantees

The following MUST NEVER appear in any `permissionDecisionReason` emitted by the hook:
- `grant_ref` (any `grt_…` substring).
- `audit_event_id` (any `evt_…` substring).
- Mapped `(action, resource)` scope.
- Original or normalized `tool_input` content (Bash command text, file paths, etc.).

These are enforced both by design (fixed templates, no interpolation) and by isolated tests (§13.3).

For operator-side debugging, the authoritative source is the Vinctor service audit (`/v1/audit`). A hook-local debug log is explicitly not part of v0.1.0; if added later, it must be behind an explicit flag (e.g., `VINCTOR_HOOK_DEBUG=1`) and gated by ADR.

---

## 11. Code Organization

### 11.1 Layered modules

```
src/
  cli.ts                  // stdin → handleEvent → stdout. process entry only.
  hook.ts                 // orchestration: parse → map → enforce (if mapped) → output
  parser.ts               // PreToolUse schema validation + tool_input normalization
  config.ts               // .vinctor/claude-code-hook.json optional load + schema validation
  mapping.ts              // resolves (action, resource): config rules → built-in defaults,
                          //   with classifier-aware refinement for known command families,
                          //   otherwise unmapped
  classifiers/
    index.ts              // family registry + dispatch
    git.ts                // git command family (example)
    npm.ts                // npm / pnpm / yarn
    docker.ts
    gh.ts
  defaults/
    secrets.ts
    protected-files.ts
    release-publish.ts
    infra-ops.ts
    exfiltration.ts
  enforce-client.ts       // POST /v1/enforce. timeout, X-Agent-Key, response decoding.
  output.ts               // allow / deny / ask formatter
  types.ts                // shared types
  errors.ts               // typed error hierarchy for fail-closed paths
```

The exact set of classifier families and defaults categories implemented in v0.1.0 is decided in the implementation plan within the depth target of §7.

### 11.2 Module dependency direction

- `cli.ts` is the only public surface (npm `bin`). It has no business logic.
- `hook.ts` orchestrates only; no fetch/file IO/parsing of its own.
- `parser.ts` knows only the PreToolUse event format.
- `config.ts` knows only JSON + schema.
- `mapping.ts` performs deterministic resolution with no HTTP/file IO; imports classifier and default functions.
- `classifiers/*` and `defaults/*` take normalized input and return mapping results; nothing else.
- `enforce-client.ts` knows only HTTP. It does not know Claude Code.
- `output.ts` knows only the Claude Code output envelope. It does not know Vinctor internals.

This isolation means each module can be unit-tested with its dependencies mocked.

### 11.3 No public library API

v0.1.0 exports nothing as a library. The CLI binary is the only public interface. Sharing classifier or mapping logic with future Codex or Hermes adapters is an ADR-backed future decision, not a v0.1.0 concern.

---

## 12. Distribution and Install

### 12.1 Packaging

- `package.json` is configured for `npm publish` (with `bin`, `files`, `exports`, `engines`).
- `private` is NOT set to `true`. The package is publish-ready.
- v0.1.0 does NOT run `npm publish`. The package is not on the public npm registry in this release.

### 12.2 Documented install path

```bash
git clone <repo>
cd vinctor-claude-code-hook
npm install
npm run build
```

The built CLI is wired into Claude Code via `settings.json` per the README install instructions.

### 12.3 Status communication

The README must clearly state:
- Boundary Preview
- Not production-ready
- Not an official Claude Code plugin
- Not yet published as a public npm package

---

## 13. Test Strategy

### 13.1 Runner

- `node:test` (Node built-in). No vitest, no jest.
- Flow: `npm test` runs `npm run build && node --test dist/test/**/*.test.js`.
- TDD discipline (RED → GREEN → REFACTOR) is enforced per implementation task; each implementation task starts with a failing test.

### 13.2 Layer-aligned unit tests

| Test file | Targets |
|---|---|
| `parser.test.ts` | valid events → ParsedEvent; invalid → `malformed_payload`; unsafe normalization → `parse_unsafe`; Bash trim/whitespace; path `~`/`..`/`./` normalization |
| `config.test.ts` | absent file → empty rule set; valid → HookConfig; invalid → `invalid_config`; env override |
| `mapping.test.ts` | config priority; specificity sort (matchType + tie-breakers); classifier 3-state branching; config overrides built-in; `Unmapped` cases |
| `classifiers/<family>.test.ts` | per family: safe classification → `Mapped`; recognized-but-unsafe → `RecognizedButUnclassified`; recognized-but-no-classification → `NotApplicable`; out-of-family input is not dispatched |
| `defaults/<category>.test.ts` | representative pattern matches and non-matches; `*` vs `**` glob semantics |
| `enforce-client.test.ts` | 200 → `permit`; 403 → `action_denied`; 5xx/timeout/network → `service_unavailable`; **request body is exactly `{grant_ref, action, resource}`**; `X-Agent-Key` header present |
| `output.test.ts` | per-decision envelope shape; reason string is verbatim one of the fixed templates |
| `hook.test.ts` | orchestration with all dependencies mocked: every deny code path, ask path, allow path produces the correct stdout |
| `cli.test.ts` | stdin glue; JSON parse failure → `malformed_payload` deny output; exit code |

### 13.3 Spec-level invariants (isolated tests)

Four tests live in dedicated files to regression-guard the v0.1.0 invariants:

1. `no-grant-ref-disclosure.test.ts` — no output's `permissionDecisionReason` ever contains a `grt_…` substring.
2. `no-audit-event-id-disclosure.test.ts` — no output contains an `evt_…` substring.
3. `reason-templates.test.ts` — every emitted `permissionDecisionReason` is exactly one of the fixed templates from §9.3.
4. `enforce-body-strict.test.ts` — every `/v1/enforce` request body has exactly the three keys `grant_ref`, `action`, `resource` (subset and superset both fail).

### 13.4 Integration tests (optional, separate track)

- `npm run test:integration` (or similar) — runs against a real local Vinctor service.
- Validates `/v1/enforce` wire compatibility.
- Not part of the default `npm test`. No runtime dependency on the main Vinctor service for the default test run.

### 13.5 Fixtures

```
test/
  fixtures/
    events/            # sample PreToolUse JSON
    configs/           # sample config files (valid + invalid)
    responses/         # sample /v1/enforce responses
  parser.test.ts
  config.test.ts
  mapping.test.ts
  classifiers/
    <family>.test.ts
  defaults/
    <category>.test.ts
  enforce-client.test.ts
  output.test.ts
  hook.test.ts
  cli.test.ts
  no-grant-ref-disclosure.test.ts
  no-audit-event-id-disclosure.test.ts
  reason-templates.test.ts
  enforce-body-strict.test.ts
```

### 13.6 Test non-goals (v0.1.0)

- No LLM-judged tests. All assertions are deterministic.
- No external dependencies in default test runs (HTTP and fs are mocked).
- No coverage-percent target. Meaningful per-layer tests over arbitrary numbers.
- No simulated Claude Code session E2E.

---

## 14. Out of Scope (Explicit)

- Full policy engine, grant store, audit DB, revocation lifecycle. (Live in main Vinctor service.)
- Hosted service or marketplace publishing.
- Slash-command control plane.
- MCP-native integration.
- Codex / Hermes / generic boundary abstraction.
- LLM-based classifier or content safety.
- Sandbox / OS process isolation.
- Hook-local audit log or stderr structured log.
- Raw shell interception.
- Library / programmatic API.
- Approval workflow.
- Extending the Vinctor v1 `/v1/enforce` body shape.
- npm publish for v0.1.0.

---

## 15. Deferred / Future

Explicitly recognized for future ADR-backed decisions:

- Shared library extraction once Claude / Codex / Hermes hook patterns repeat (§11.3).
- Hook-local debug log behind an explicit flag (`VINCTOR_HOOK_DEBUG=1` or `--verbose`), separate from canonical service audit (§10).
- `npm publish` decision and version semantics (§12).
- `matchType: "regex"` as an opt-in for advanced users (§6.3, §8.3).
- Optional metadata extension to `/v1/enforce` body (separate main-repo ADR/PR track) (§4.2).
- Category-level disabling of built-in defaults via config (§6.5).
- Built-in coverage expansion past ~30 patterns and additional classifier families (§7).
- Expanded coverage for agent-touched surfaces beyond v0.1.0's mapping depth — deeper classification of third-party API calls and external system / service access (currently skeletal in the infra and exfiltration categories), and routing of additional Claude Code tool surfaces such as `WebFetch`, MCP server invocations, and matchers added in future Claude Code versions. The hook's basic contract (mapping events to `(action, resource)` and routing through `/v1/enforce`) is designed to absorb these without renegotiating the v1 API contract.
- Renaming of "Vinctor" once the product name is finalized — repository identifiers and READMEs must support a single grep-and-replace path.

---

## 16. Open Implementation Decisions

These are deferred to the implementation plan, not architectural decisions for this spec.

- Choice of glob library (e.g., `micromatch`, `minimatch`, `picomatch`). One deterministic library, documented in the plan.
- Specific list of argument-aware classifier families shipped in v0.1.0 (within the depth target of §7).
- Specific built-in pattern set per category.
- Bash tokenization edge cases (env-prefixed commands, multi-line, heredocs).
- Path normalization edge cases (Windows path separators if any platform support is targeted; v0.1.0 may be POSIX-only).
- Behavior on Claude Code matcher misconfiguration (e.g., hook invoked for a tool the matcher should have excluded).

---

## 17. Acceptance Criteria (v0.1.0)

This design is implemented when:

- All five tool types (`Bash`, `Read`, `Write`, `Edit`, `MultiEdit`) reaching the hook are processed per §6.
- Built-in defaults cover the depth target of §7.
- Config file at default path and override path is loaded and validated per §8.
- `/v1/enforce` is called per the strict contract of §4.2 and only for mapped events.
- Output decisions match the envelopes of §5 and the inventory of §9.
- All four spec-level invariant tests (§13.3) pass.
- Layer-aligned unit tests (§13.2) cover the happy and failure paths per module.
- README documents the install path, status, and non-claims per §12.3.
- The repository is publish-ready but unpublished (§12).
