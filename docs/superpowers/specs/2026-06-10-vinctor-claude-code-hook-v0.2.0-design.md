# Vinctor Claude Code Hook v0.2.0 — Design Spec

> **Status:** Boundary Preview (continued)
> **Date:** 2026-06-10
> **Builds on:** `2026-06-09-vinctor-claude-code-hook-design.md` (v0.1.0)
> **Authoritative for:** v0.2.0

---

## 1. Scope

v0.2.0 extends the hook's tool coverage to additional Claude Code-mediated channels while preserving every v0.1.0 contract decision.

### 1.1 What changes (additive only)

- **WebFetch** is added to the supported tool set with a universal built-in mapping (outbound network host, internal/external distinction).
- **WebSearch** is added to the supported tool set with matcher coverage only — no built-in mapping; operator config can define rules.
- **MCP-style tools** (`mcp__<server>__<tool>`) are recognized by the hook. Operator config can define rules; no built-in MCP mapping ships in v0.2.0.
- The config rule schema gains one optional field, `inputField`, for top-level `tool_input` field matching on MCP tools.

### 1.2 What is preserved verbatim from v0.1.0

- The `/v1/enforce` strict 3-field body (§4.2 of v0.1.0 spec).
- The three-state output model: `allow` / `deny` / `ask` (§5 of v0.1.0 spec).
- The fixed reason-template invariant (§5.3, §9.3, §13.3 of v0.1.0 spec).
- The non-disclosure guarantees: no `grant_ref`, no `audit_event_id`, no mapped scope, no `tool_input` content in any reason string (§10 of v0.1.0 spec).
- The four spec-level invariant ratchets (§13.3 of v0.1.0 spec). They remain authoritative; v0.2.0 may add additional ratchets but never relaxes existing ones.
- The hook's role as a translator. The Vinctor authorization service remains the only authority for permit/deny decisions. The hook never decides `deny` from a classifier or a built-in rule on its own; it only routes mapped calls to the service or short-circuits to `ask`/`deny`-fail-closed.
- Layered code organization, strict contract with the main repo, MIT license, publish-readiness without `npm publish`.

### 1.3 Backward compatibility

- All v0.1.0 operator config files continue to validate and resolve unchanged.
- All v0.1.0 built-in mappings continue to fire on the same inputs.
- All v0.1.0 tests continue to pass.

---

## 2. Tool Coverage Additions

| Tool | v0.1.0 | v0.2.0 | Notes |
|---|---|---|---|
| Bash | ✓ | ✓ | unchanged |
| Read / Write / Edit / MultiEdit | ✓ | ✓ | unchanged |
| **WebFetch** | — | **✓** | new, with universal built-in mapping |
| **WebSearch** | — | **✓** | new, matcher only |
| **`mcp__<server>__<tool>`** | — | **✓** | new, operator config only |

### 2.1 Operator matcher recommendation

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|Read|Write|Edit|MultiEdit|WebFetch|WebSearch|mcp__.*",
        "hooks": [{ "type": "command", "command": "<abs path>/dist/src/cli.js" }]
      }
    ]
  }
}
```

The hook still does not assume a particular matcher; tool names outside this set continue to throw `malformed_payload` per v0.1.0 §3.

---

## 3. WebFetch

### 3.1 PreToolUse input shape

```json
{
  "hook_event_name": "PreToolUse",
  "tool_name": "WebFetch",
  "tool_input": {
    "url": "https://api.example.com/v1/data?token=secret&foo=bar#section"
  }
}
```

### 3.2 URL parsing rules

The parser MUST:

1. Parse the URL using the built-in `URL` constructor.
2. Strip query string, fragment, username, and password BEFORE extracting any data for either the parsed event or any future log.
3. Extract `host` (hostname only; port is dropped at the parser layer, may be re-introduced later via operator request).
4. Classify the host as `internal` or `external`:

   **Internal** (`scope: "internal"`):
   - `localhost`, `127.0.0.0/8` IPv4 loopback
   - `::1` IPv6 loopback
   - `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` (RFC 1918 IPv4 private)
   - `fc00::/7` (IPv6 ULA)
   - `fe80::/10` (IPv6 link-local)
   - `169.254.0.0/16` (IPv4 link-local)
   - Host matching the suffix `.local` (mDNS)

   **External** (`scope: "external"`):
   - Every host not classified as internal above

5. Hosts are normalized to lowercase before comparison or storage.
6. If the URL cannot be parsed (e.g., not a valid URL), throw `ParseUnsafeError` (v0.1.0 §9.2 code).

### 3.3 Built-in universal mapping

After operator config rules have been evaluated (and produced no match), the WebFetch built-in mapping always returns:

```
Mapped {
  action: "send",
  resource: "net/<scope>/<host>",
  source: "defaults"
}
```

Where `<scope>` is `internal` or `external` per §3.2 and `<host>` is the lowercase hostname.

This is structurally different from the pattern-based defaults: it is a categorical mapping for the tool family, not a pattern lookup. WebFetch never reaches the `Unmapped → ask` path under normal parsing.

### 3.4 Action verb rationale

`send` is used because the authorization concern for WebFetch is the outbound network request — the URL/host/path is transmitted to an external system before any response is read. This is consistent with the v1 contract's `send` verb for "outbound delivery." Operator config may override the action per-rule if a team prefers to model documentation fetches as `read`.

### 3.5 Operator override

Operator config rules with `tool: "WebFetch"` are evaluated before the built-in mapping. Any of `matchType: exact | prefix | glob` may be used. Pattern is matched against the cleaned host (no scheme, no query, no path). Example operator override:

```json
{
  "tool": "WebFetch",
  "matchType": "glob",
  "pattern": "docs.*.internal.com",
  "action": "read",
  "resource": "docs/internal"
}
```

---

## 4. WebSearch

### 4.1 PreToolUse input shape

```json
{
  "hook_event_name": "PreToolUse",
  "tool_name": "WebSearch",
  "tool_input": {
    "query": "what is..."
  }
}
```

### 4.2 Parser behavior

The parser MUST validate that `tool_input.query` is a string. If not, throw `MalformedPayloadError`. The query is **not** included in the `ParsedEvent` beyond what is required for operator config matching, and the query MUST NEVER appear in any output reason string.

### 4.3 Mapping behavior

- WebSearch has **no built-in mapping** in v0.2.0.
- Operator config rules with `tool: "WebSearch"` can match against the query string (matchType + pattern).
- If no operator rule matches, the result is `Unmapped` → `ask`.

### 4.4 Documentation framing

> `ask` is not a Vinctor permit. It means the hook could not classify the tool call and the decision was deferred to Claude Code's user permission flow.

Operators who want WebSearch to route through the authorization service must add explicit config rules. The hook will not opinionatedly classify search queries by default.

---

## 5. MCP Tool Identification

### 5.1 Tool name format

Claude Code MCP tool names follow `mcp__<server>__<tool>`. Examples:

- `mcp__filesystem__read_file`
- `mcp__filesystem__write_file`
- `mcp__github__create_issue`
- `mcp__slack__post_message`

### 5.2 Type extension

```typescript
export type ToolName =
  | "Bash"
  | "Read"
  | "Write"
  | "Edit"
  | "MultiEdit"
  | "WebFetch"
  | "WebSearch"
  | `mcp__${string}__${string}`;
```

The hook accepts the full Claude Code tool name in the `tool` field of operator config rules. The schema does not split into `server` / `toolName` sub-fields in v0.2.0.

### 5.3 Parser behavior

The parser MUST accept any `tool_name` matching either the v0.1.0 enum or the regex `^mcp__[^_]+__[^_]+.*$` (server segment non-empty, tool segment non-empty). Anything else throws `MalformedPayloadError`.

For MCP events, the parser produces:

```typescript
type MCPParsed = {
  tool: `mcp__${string}__${string}`;
  toolName: string;   // verbatim tool_name (used as match input when no inputField)
  toolInput: Record<string, unknown>;   // verbatim tool_input (used for inputField extraction)
};
```

The hook does not strip, normalize, or interpret `tool_input` beyond passing it to the config rule evaluator. The hook does not log `tool_input` content.

### 5.4 Mapping behavior

- MCP tools have **no built-in mapping** in v0.2.0.
- Operator config rules with `tool: "mcp__<server>__<tool>"` are evaluated.
- If no operator rule matches, the result is `Unmapped` → `ask`.

---

## 6. Config Rule Schema Extension

### 6.1 Updated `Rule` shape

```typescript
type Rule = {
  tool: ToolName;
  matchType: "exact" | "prefix" | "glob";
  pattern: string;
  inputField?: string;   // NEW in v0.2.0
  action: Action;
  resource: string;
};
```

`inputField` is optional and only meaningful for MCP tools. For non-MCP tools, `inputField` is silently ignored by the matcher (validation does not require absence; operators may carry mixed configs).

### 6.2 `inputField` semantics (MCP only)

- If `inputField` is **absent** on an MCP rule: the rule matches by `tool_name` only. The matchType / pattern are evaluated against the literal `tool_name` (so an operator can write `matchType: "exact", pattern: "mcp__filesystem__read_file"`, which is redundant with the `tool` field but harmless).
- If `inputField` is **present** on an MCP rule:
  - The hook extracts `tool_input[inputField]` as a string value.
  - If the field is missing, non-string, empty, or contains a null byte: the rule is treated as **non-matching** (not as an implicit deny — falls through to other rules / defaults / Unmapped).
  - If the field is a valid string: the matchType / pattern is evaluated against that string.

### 6.3 Schema validation rules

The config loader (`src/config.ts`) validates:

- `inputField`, if present, must be a non-empty string.
- `inputField` may contain only `[A-Za-z0-9_]`. (Top-level field names only; no nested access in v0.2.0.)
- For `tool` field: accept v0.1.0 tools, `"WebFetch"`, `"WebSearch"`, or strings matching `^mcp__[^_]+__[^_]+.*$`.
- All other v0.1.0 validation (no wildcards in `resource`, action verb enum, etc.) remains.

### 6.4 Example MCP rules

```json
{
  "tool": "mcp__filesystem__read_file",
  "matchType": "glob",
  "pattern": "**/etc/**",
  "inputField": "path",
  "action": "read",
  "resource": "secret/etc"
}
```

```json
{
  "tool": "mcp__github__create_issue",
  "matchType": "exact",
  "pattern": "vinctor",
  "inputField": "repo",
  "action": "write",
  "resource": "github/issue/vinctor"
}
```

---

## 7. Mapping Resolution Updates

### 7.1 Algorithm update

The v0.1.0 resolve algorithm (§6.2) is extended:

```
1. Operator config (UNCHANGED in principle; rule input string changes per tool)
   1a. For each rule with matching tool:
       - if MCP rule with inputField: extract input from tool_input[inputField]
         (null/non-string/empty/unsafe → rule does not match)
       - else (non-MCP, or MCP without inputField):
         use the tool's natural input string:
           Bash → normalizedCommand
           Read/Write/Edit/MultiEdit → normalizedPath
           WebFetch → cleaned host
           WebSearch → query string
           MCP without inputField → tool_name
   1b. Filter candidates by matchType / pattern (UNCHANGED).
   1c. If candidates ≥ 1: sort by specificity → return top → Mapped (source: "config").

2. Built-in defaults
   2a. If tool == WebFetch:
       Return Mapped {
         action: "send",
         resource: "net/<scope>/<host>",
         source: "defaults"
       }
       (Skip Bash classifier and pattern defaults — WebFetch is categorical.)

   2b. If tool == Bash:
       Run classifier-aware refinement per v0.1.0 §6.2 step 2a:
         · Mapped → return (source: "classifier")
         · RecognizedButUnclassified → return Unmapped (safety valve)
         · NotApplicable → continue to 2c.

   2c. Pattern defaults for non-WebFetch tools (Bash, Read/Write/Edit/MultiEdit):
       Evaluate in deterministic order:
         secrets → protected-files → release-publish → infra-ops → exfiltration
       (Each category file remains scoped to v0.1.0 tools and patterns; no new categories ship in v0.2.0.)
       First match → Mapped (source: "defaults").

3. Unmapped → ask.
```

### 7.2 Resolve return contract

The shape `{ kind: "Mapped" | "Unmapped", ... }` is unchanged. A new value for `source` is NOT introduced; WebFetch built-in returns `source: "defaults"` for consistency.

### 7.3 Specificity sort

Unchanged from v0.1.0 §6.3.

### 7.4 Classifier authority

Unchanged from v0.1.0 §6.4. Classifiers only fire for Bash; WebFetch / WebSearch / MCP do not have classifier dispatch in v0.2.0.

---

## 8. Code Organization Updates

### 8.1 New files

```
src/
  url.ts                   // URL parsing + internal/external classification (used by parser + tests)
  parser-web-fetch.ts      // (alternative: include in parser.ts; choice is implementation)
  parser-mcp.ts            // (alternative: include in parser.ts)
  ...
```

The exact split between standalone files and additions to `parser.ts` is implementation-plan-deferred. The constraint: URL parsing logic MUST be unit-testable in isolation (no `process.env`, no fetch).

### 8.2 Modified files

- `src/types.ts` — extend `ToolName` template literal; add `WebFetchParsed`, `WebSearchParsed`, `MCPParsed`; widen `ParsedEvent` union; extend `Rule` with optional `inputField`.
- `src/parser.ts` — accept WebFetch / WebSearch / `mcp__*__*` tool names; delegate to URL parser for WebFetch.
- `src/config.ts` — accept new tool names and validate `inputField`.
- `src/mapping.ts` — update `evaluateRule` (or its caller) to support per-rule input string extraction; add WebFetch universal mapping branch in `resolve`.
- `src/output.ts`, `src/hook.ts`, `src/cli.ts`, `src/errors.ts` — no semantic changes expected. Their tests should continue to pass without modification.

### 8.3 No-change files

- `src/classifiers/**` — unchanged (no MCP classifiers in v0.2.0).
- `src/defaults/secrets.ts`, `protected-files.ts`, `release-publish.ts`, `infra-ops.ts`, `exfiltration.ts` — unchanged.
- `src/defaults/index.ts` — unchanged (categorical aggregator order preserved).
- `src/enforce-client.ts` — unchanged (strict v1 body preserved).

---

## 9. Test Strategy Updates

### 9.1 Layer-aligned tests (additions)

| Test file | New focus |
|---|---|
| `test/url.test.ts` (new) | URL parsing: scheme stripping, query/fragment/userinfo removal, host lowercase, IPv4/IPv6 loopback, RFC1918, ULA, link-local, `.local`, malformed URL → ParseUnsafeError |
| `test/parser.test.ts` | WebFetch happy path; WebSearch happy path; MCP happy path including various server/tool combos; rejection of malformed `mcp__` strings |
| `test/config.test.ts` | Accepts WebFetch/WebSearch/MCP-shaped tool names; validates `inputField` (allowed chars, non-empty); rejects malformed shapes |
| `test/mapping.test.ts` | WebFetch universal mapping (internal+external); WebSearch → Unmapped; MCP without inputField (tool-name match only); MCP with inputField (string field + missing/non-string field → non-match); MCP rule does NOT cause built-in classifier dispatch |
| `test/hook.test.ts` | WebFetch end-to-end (parsed URL → strict body); WebSearch → ask (fetch not called); MCP without rule → ask (fetch not called); MCP with rule → enforce called with correct action/resource |
| `test/enforce-client.test.ts` | No changes; existing tests cover wire contract |
| `test/cli.test.ts` | No changes |

### 9.2 Spec-level invariants (additions)

The four v0.1.0 invariants (`no-grant-ref-disclosure`, `no-audit-event-id-disclosure`, `reason-templates`, `enforce-body-strict`) continue to apply. v0.2.0 adds:

- `test/no-tool-input-disclosure.test.ts` (new) — for any decision output produced by the hook (regardless of tool family or path), verify no value from `tool_input` appears in `permissionDecisionReason`. This is enforceable because reasons are fixed templates, but we add the regression-guard test explicitly.

### 9.3 Fixtures (additions)

```
test/fixtures/events/
  webfetch-external.json          # https://api.example.com/x?token=abc
  webfetch-internal.json          # http://127.0.0.1:8080/healthz
  websearch.json                  # { query: "..." }
  mcp-filesystem-read.json        # { tool_name: "mcp__filesystem__read_file", ... }
  mcp-github-create-issue.json
test/fixtures/configs/
  webfetch-override.json          # operator override for WebFetch
  mcp-rules.json                  # operator MCP rules incl. inputField cases
```

### 9.4 Non-goals (unchanged)

The v0.1.0 §13.6 non-goals continue: no LLM-judged tests, no external dependencies in default `npm test`, no coverage-percent targets, no simulated Claude Code session E2E.

---

## 10. Non-Disclosure Guarantees (Reaffirmed and Extended)

In addition to the v0.1.0 §10 list, the following MUST NEVER appear in any `permissionDecisionReason` emitted by the hook:

- WebFetch URL, query string, fragment, or any field value derived from the URL beyond what is required for the matched mapping (and that is never in the reason — only in `action`/`resource` sent to the service).
- WebSearch query string content.
- MCP `tool_input` field values, including `inputField`-extracted values.

The fixed-template reason invariant from v0.1.0 §9.3 mechanically prevents this; the new ratchet in §9.2 makes the protection explicit.

---

## 11. Status and Distribution

- Status remains **Boundary Preview**.
- Version label is `0.2.0-preview.1` in `package.json`.
- The package remains publish-ready but unpublished (no `npm publish` in this release).
- README install instructions are updated:
  - Matcher example includes `WebFetch|WebSearch|mcp__.*`.
  - A new "Tool Coverage" subsection lists the v0.2.0 supported tools and their default behavior (WebFetch classifies by host; WebSearch deferred to operator; MCP deferred to operator).

---

## 12. Out of Scope (v0.2.0)

These are deliberately excluded; they are Phase 3 or later:

- Built-in MCP server classifiers (filesystem, github, slack, postgres, etc.).
- Generic destructive-operation classifiers for MCP servers based on tool name heuristics (e.g., `delete_*`, `drop_*`).
- WebFetch path-level resource granularity (beyond host).
- WebSearch default mapping (operator-only in v0.2.0).
- Nested JSONPath matching for MCP `tool_input`.
- New action verbs beyond the v1 contract's six.
- Any change to the `/v1/enforce` body contract.
- Library / programmatic API export.
- Slash-command control plane.
- `npm publish`.

---

## 13. Deferred / Future (updated from v0.1.0 §15)

The v0.1.0 deferred list remains. v0.2.0 makes one update:

- **Coverage trajectory** (v0.1.0 spec §15 bullet): now partially realized for WebFetch/WebSearch/MCP-matcher. The remaining trajectory items — per-MCP-server classifiers (Phase 3), additional Claude Code matchers as they appear, path-level WebFetch granularity — are still future.

---

## 14. Acceptance Criteria

v0.2.0 is implemented when:

- All v0.1.0 tests pass unchanged (backward compatibility verified).
- WebFetch events with valid URLs are parsed and mapped to `send:net/{internal|external}/<host>`.
- WebFetch events with invalid URLs throw `parse_unsafe` and the hook emits the corresponding deny.
- WebSearch events with no operator rule return `ask`; operator rules with matching query → enforce path; query never appears in reason.
- MCP events with no operator rule return `ask`. MCP events with an operator rule (with or without `inputField`) resolve correctly; mapped action/resource → enforce path; no `tool_input` content in reason.
- The config schema accepts `inputField` and validates per §6.3.
- The five existing spec-level invariants pass (four from v0.1.0 + the new `no-tool-input-disclosure` from §9.2).
- README documents the new tool coverage and the matcher recommendation.
- `package.json` version is `0.2.0-preview.1`; the package remains publish-ready but is not published.
