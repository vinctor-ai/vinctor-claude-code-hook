# Vinctor Claude Code Hook v0.3.0 — Design Spec (filesystem MCP classifier)

> **Status:** Boundary Preview (continued)
> **Date:** 2026-06-10
> **Builds on:** `2026-06-10-vinctor-claude-code-hook-v0.2.0-design.md` (v0.2.0)
> **Authoritative for:** the v0.3.0 first increment — a built-in classifier for the
> `filesystem` MCP server. Phase 3's other candidate servers (github, slack,
> postgres, browser) are explicitly out of this increment.

---

## 1. Scope

v0.2.0 made MCP calls boundary-addressable but kept their mapping **config-only**:
an `mcp__<server>__<tool>` call with no operator rule resolves to `Unmapped → ask`.
v0.3.0 introduces the first **built-in MCP classifier**, for the `filesystem`
server, so operators get useful default `(action, resource)` mappings without
hand-writing config. It follows the v0.1.0 classifier pattern
(`classifiers/git.ts`, `npm.ts`, …) extended to MCP-server dispatch.

### 1.1 What changes (additive only)
- A new MCP-server classifier dispatch in `classifiers/index.ts`, parallel to the
  existing Bash first-token dispatch.
- A `filesystem` classifier that maps known filesystem MCP tools to
  `(action, resource)`.
- A shared sensitive-path module extracted from the existing secret-reader so the
  filesystem classifier, the Bash secret-reader, and (future) other consumers
  classify sensitive paths **identically** — the boundary self-consistency lesson
  from the v0.2.0 dogfooding report (finding §3).

### 1.2 Preserved verbatim from v0.1.0 / v0.2.0
- The `/v1/enforce` strict 3-field body.
- The three-state output model (`allow` / `deny` / `ask`).
- The fixed reason-template invariant and the five spec-level ratchets. No reason
  string changes; the classifier only produces `(action, resource)`.
- Operator config is always evaluated **before** built-in classifiers; operator
  rules always win. Unmapped MCP still falls to `ask`.
- The hook never decides `deny` itself — it maps and routes; the service decides.

### 1.3 Backward compatibility
- All v0.1.0/v0.2.0 config files validate and resolve unchanged.
- All existing built-in mappings fire on the same inputs.
- The secret-reader refactor is behavior-preserving (same inputs → same results);
  existing tests stay green.

---

## 2. Resolution placement

The v0.2.0 `resolve()` algorithm gains one branch in the built-in layer:

```
1. Operator config            (UNCHANGED — evaluated first, always wins)
2. Built-in layer:
   2a. WebFetch universal mapping            (UNCHANGED)
   2b. If tool is an mcp__<server>__<tool>:  (NEW)
         r = dispatchMcpClassifier(event)
         · Mapped                  → return Mapped (source: "classifier")
         · RecognizedButUnclassified | NotApplicable → Unmapped (→ ask)
       (There are no MCP pattern-defaults; a non-Mapped MCP result is ask.)
   2c. If tool is Bash: Bash classifier refinement   (UNCHANGED)
   2d. Pattern defaults (Bash + file tools)          (UNCHANGED)
3. Unmapped → ask.
```

MCP, Bash, WebFetch, and file tools are disjoint tool types, so branch order among
them is immaterial; the MCP branch only fires for `mcp__*` tool names.

---

## 3. Server / tool extraction

The MCP tool name has the shape `mcp__<server>__<tool>` where `<server>` contains
no `__` and `<tool>` is the remainder (tool names may contain single underscores,
e.g. `read_text_file`). The dispatch splits on the first `__` after the `mcp__`
prefix:

- `mcp__filesystem__read_text_file` → server `filesystem`, tool `read_text_file`.

`dispatchMcpClassifier` routes by server segment. Only `filesystem` is registered
in v0.3.0; any other server → `NotApplicable` (→ ask, unchanged from v0.2.0).

---

## 4. The `filesystem` classifier

Input: `MCPParsed { tool, toolName, toolInput }`. Output: `ClassifierResult`.

### 4.1 Tool → action map

Verified against `@modelcontextprotocol/server-filesystem` (current `main`,
package tag 2026.1.14; tool set stable since 2025.11.25).

| Tool | Action | Path field(s) |
|---|---|---|
| `read_text_file` | read | `path` (string) |
| `read_file` *(deprecated alias)* | read | `path` |
| `read_media_file` | read | `path` |
| `read_multiple_files` | read | `paths` (string[]) |
| `list_directory` | read | `path` |
| `list_directory_with_sizes` | read | `path` |
| `directory_tree` | read | `path` |
| `search_files` | read | `path` (search root) |
| `get_file_info` | read | `path` |
| `list_allowed_directories` | read | *(none)* |
| `write_file` | write | `path` |
| `edit_file` | write | `path` |
| `create_directory` | write | `path` |
| `move_file` | write | `source`, `destination` |
| `delete_file` *(fork-compat)* | delete | `path` |
| `delete_directory` *(fork-compat)* | delete | `path` |

- `read_file` is handled identically to `read_text_file` (the server still
  registers it as a deprecated alias).
- `delete_*` are not in the canonical Node server but exist in popular forks
  (mark3labs). Because delete is high-impact, we map them to `delete` so they route
  through the service rather than silently falling to `ask`. Mapping a tool named
  `delete_*` to the `delete` verb cannot be semantically wrong.
- `edit_file` is **always** `write`, even when `dryRun: true`. The classifier never
  downgrades an action based on argument values — a `dryRun` read-classification
  would be a trivial write-authorization bypass.
- Any other `filesystem` tool name (unknown / future / other fork tools) →
  `RecognizedButUnclassified` (server known, tool not — defer to user, don't guess).

### 4.2 Resource derivation

1. Extract the path(s) for the tool per the table.
2. For each path: it must be a non-empty string with no null byte. Normalize it the
   same way the secret-reader does — strip a leading `./`, expand a leading `~/`,
   strip a leading `/`. (No `..` resolution; the resource faithfully reflects the
   requested path, and the service makes the final decision.)
3. Sensitive check via the shared module (§5): if the normalized path matches a
   sensitive pattern → `<action>:secret/<kind>`.
4. Otherwise → `<action>:fs/<normalized-path>`.

`<kind>` ∈ { `env`, `ssh`, `aws`, `gcp` } — **the same kinds the Read tool and Bash
secret-reader already produce** (single source of truth in §5).

### 4.3 Multi-path tools

- **`move_file`** (action `write`): check `source` first, then `destination`. If
  either is sensitive → `write:secret/<kind>` (the more sensitive of the two, source
  taking precedence). Else → `write:fs/<normalized-destination>` (the destination is
  the resource being written). If either path is missing/non-string/empty/null-byte
  → `RecognizedButUnclassified`.
- **`read_multiple_files`** (action `read`): scan every path in `paths`. If **any**
  is sensitive → `read:secret/<kind>` (first sensitive match wins) — a single
  sensitive file in a batch read is an exfiltration vector. If none is sensitive →
  `RecognizedButUnclassified`. Rationale: N distinct non-sensitive paths cannot be
  faithfully represented by one `(action, resource)`, and the hook contract is one
  enforce call per tool call; we defer to the user rather than invent a synthetic
  multi-path resource. (A per-path check would require a contract change — out of
  scope.) An empty or malformed `paths` array → `RecognizedButUnclassified`.

### 4.4 Path-less tool

- **`list_allowed_directories`** has no path. It reads server configuration, not
  user files, and is harmless. Map to `Mapped{ read, "fs/_allowed-dirs" }` — a
  stable, descriptive, non-path resource. It can never be sensitive.

### 4.5 Edge cases → state

| Case | State |
|---|---|
| Known tool, valid path, not sensitive | `Mapped{action, "fs/<path>"}` |
| Known tool, valid path, sensitive | `Mapped{action, "secret/<kind>"}` |
| Path field missing / non-string / empty / contains null byte | `RecognizedButUnclassified` |
| `read_multiple_files` empty/malformed array, no sensitive path | `RecognizedButUnclassified` |
| `move_file` missing source or destination | `RecognizedButUnclassified` |
| Unknown `filesystem` tool (incl. forks we don't map) | `RecognizedButUnclassified` |
| Non-`filesystem` MCP server | `NotApplicable` |

For MCP, both `RecognizedButUnclassified` and `NotApplicable` resolve to `ask`
(there are no MCP pattern-defaults); the distinction is kept for type fidelity and
future servers.

### 4.6 Known limitation (documented, not fixed this increment)

Listing or tree-walking a **sensitive directory** by name (e.g.
`list_directory {"path": "~/.ssh"}`) maps to `read:fs/<path>`, not
`read:secret/ssh`, because the shared sensitive-path module matches sensitive
**files**, not directories, and broadening it here would diverge it from its Read /
Bash consumers. This is a metadata-leak gap acknowledged for a future increment
(a sensitive-directory pattern set, applied across all consumers together).

---

## 5. Shared sensitive-path module

Extract the sensitive-path → `secret/<kind>` classification, currently embedded in
`src/classifiers/secret-reader.ts`, into `src/classifiers/sensitive-paths.ts`:

```ts
export function classifySensitivePath(normalizedPath: string): string | null;
// returns "secret/env" | "secret/ssh" | "secret/aws" | "secret/gcp" | null
```

Patterns (unchanged from today's secret-reader, verbatim — this is a refactor, not
a behavior change):

| Patterns | kind |
|---|---|
| `**/.ssh/id_*`, `**/.ssh/*.pem`, `**/*.pem` | `ssh` |
| `**/.aws/credentials` | `aws` |
| `**/.config/gcloud/**/credentials*` | `gcp` |
| `.env`, `**/.env`, `.env.*`, `**/.env.*` | `env` |

`secret-reader.ts` is refactored to call `classifySensitivePath`, deleting its
private copy of the patterns. Its existing tests must pass unchanged (regression
guard for the refactor). The filesystem classifier uses the same function, so the
three surfaces (Read-tool defaults, Bash readers, filesystem MCP) agree by
construction. (The Read-tool `defaults/secrets.ts` glob rules are left as-is in this
increment; aligning them onto the shared module is a separate, optional cleanup.)

---

## 6. Code organization

### 6.1 New files
```
src/classifiers/sensitive-paths.ts     # classifySensitivePath (extracted)
src/classifiers/mcp/filesystem.ts      # filesystemClassifier(MCPParsed) -> ClassifierResult
test/classifiers/sensitive-paths.test.ts
test/classifiers/mcp/filesystem.test.ts
```

### 6.2 Modified files
- `src/classifiers/index.ts` — add `dispatchMcpClassifier(parsed): ClassifierResult`
  with a server registry (`filesystem` → `filesystemClassifier`); export it.
- `src/classifiers/secret-reader.ts` — use `classifySensitivePath`; drop the local
  pattern copy. No behavior change.
- `src/mapping.ts` — add the MCP branch in `resolve()` (§2).
- `src/types.ts` — no new types required (`MCPParsed`, `ClassifierResult` already
  exist). A small server/tool split helper may live in `classifiers/index.ts`.

### 6.3 Unchanged
- `enforce-client.ts`, `output.ts`, `errors.ts`, `parser.ts`, `config.ts` — no
  changes. `defaults/**` unchanged. The strict body and reason templates are
  untouched.

---

## 7. Testing (TDD — superpowers Iron Law)

Every production change is preceded by a failing test (RED → GREEN → REFACTOR).

### 7.1 New tests
- `test/classifiers/sensitive-paths.test.ts` — each kind, each path form
  (relative, `./`, absolute, `~/`, nested), and non-sensitive → null.
- `test/classifiers/mcp/filesystem.test.ts` — the full case matrix from §4
  (per-tool action; sensitive → `secret/<kind>`; non-sensitive → `fs/<path>`;
  `move_file` source/destination incl. sensitive; `read_multiple_files` mixed and
  all-normal; path-less `list_allowed_directories`; missing/non-string/empty/null
  path; unknown filesystem tool; non-filesystem server).
- `mapping.test.ts` additions — an `mcp__filesystem__*` event resolves via the
  classifier; operator config still overrides it; an unmapped MCP server → `ask`;
  the MCP branch does not perturb Bash/WebFetch/file resolution.

### 7.2 Regression
- `secret-reader.test.ts` passes unchanged after the refactor.
- All v0.1.0/v0.2.0 tests pass (203 today). The five ratchets remain green
  (no reason strings or enforce-body changes).

### 7.3 Non-goals (unchanged)
No LLM classification, no payload inspection beyond top-level field shape, no
heuristic auto-deny by tool-name pattern, no E2E session test in the unit suite.

---

## 8. Out of scope (this increment)

- Other MCP servers (github, slack, postgres, browser) — later Phase 3 increments.
- Sensitive-directory listing classification (§4.6) — future, cross-consumer.
- Per-path multi-resource authorization for batch tools (§4.3) — needs a contract
  change.
- A config toggle to disable a built-in classifier (`disableBuiltinClassifiers`) —
  deferred; an operator can still override any mapping with a more-specific rule.
- Aligning `defaults/secrets.ts` Read-tool globs onto the shared module — optional
  cleanup, not required here.
- `npm publish`. Version label becomes `0.3.0-preview.1` in `package.json`.

---

## 9. Acceptance criteria

- `mcp__filesystem__<tool>` events with no operator rule resolve to the §4 mappings;
  sensitive paths map to the same `secret/<kind>` the Read/Bash paths produce.
- Unknown filesystem tools and unsafe/missing path inputs resolve to `ask`
  (never an implicit deny, never a wrong guess).
- Operator config still overrides any filesystem mapping; non-filesystem MCP
  servers still resolve to `ask`.
- The secret-reader refactor changes no behavior; its tests pass unchanged.
- `npm test` green, including the five invariant ratchets; `npm run build` clean.
- `package.json` is `0.3.0-preview.1`; package remains publish-ready, unpublished.
