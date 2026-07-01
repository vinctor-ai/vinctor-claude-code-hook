# Roadmap

> Vinctor Claude Code Hook — work tracked for the cycles after v0.2.0.

This document is **not a release commitment.** It records the work currently
recognized as the most valuable next steps and the smaller deferred items
identified during v0.2.0 spec, plan, and implementation. Priorities can shift
based on operator-evaluation signal.

For the current contract, see:
- `docs/superpowers/specs/2026-06-09-vinctor-claude-code-hook-design.md` (v0.1.0)
- `docs/superpowers/specs/2026-06-10-vinctor-claude-code-hook-v0.2.0-design.md` (v0.2.0)

---

## v0.3.0 — Phase 3: MCP server-specific classifiers

The primary v0.3.0 work. v0.2.0 made MCP calls boundary-addressable but kept the
mapping config-only. v0.3.0 introduces per-server **classifiers** that ship as
built-in defaults, matching the v0.1.0 pattern (`src/classifiers/git.ts`,
`npm.ts`, etc.).

### Status (as of 0.3.0-preview.3)

**Shipped** — three server classifiers, each via the brainstorm → spec → plan →
TDD flow, each its own spec + plan under `docs/superpowers/`:

| Server | Version | Classifier | Spec |
|---|---|---|---|
| `filesystem` | 0.3.0-preview.1 | `src/classifiers/mcp/filesystem.ts` | `specs/2026-06-10-…-v0.3.0-design.md` |
| `github` | 0.3.0-preview.2 | `src/classifiers/mcp/github.ts` | `specs/2026-06-10-…-github-mcp-classifier-design.md` |
| `slack` | 0.3.0-preview.3 | `src/classifiers/mcp/slack.ts` | `specs/2026-06-10-…-slack-mcp-classifier-design.md` |

The MCP dispatch infrastructure (`dispatchMcpClassifier` + `MCP_REGISTRY` in
`src/classifiers/index.ts`, and the `mcp__*` branch in `resolve()`) was built with
`filesystem`; `github` and `slack` were each added as one registry line + one
classifier file. The shared sensitive-path module (`src/classifiers/mcp/`'s
neighbor `src/classifiers/sensitive-paths.ts`) keeps `filesystem`, the Bash
secret-reader, and the Read-tool defaults agreeing on `secret/<kind>`.

**To add another MCP server classifier:** write `src/classifiers/mcp/<server>.ts`
exporting `<server>Classifier(tool, input): ClassifierResult`, add one line to
`MCP_REGISTRY`, bump the version, and update the README coverage row. No
`mapping.ts` change is needed. Follow an existing server's spec + plan as the
template.

**Remaining** — `postgres` and `browser` (below), deferred until operator signal.

### Goals
- Operators get useful default mappings for common MCP servers without
  hand-writing config.
- Classifier semantics stay 3-state (`Mapped` / `RecognizedButUnclassified` /
  `NotApplicable`) so operator config always wins.
- New classifiers are additive; existing behavior of unmapped MCP → `ask` is
  preserved as the fallback.

### Non-goals (intentional)
- No LLM-based classification.
- No content/payload inspection beyond top-level field shape.
- No coverage of niche servers without operator demand.
- No automatic deny based on heuristic tool-name patterns (e.g., `delete_*`)
  — semantics are server-defined and heuristics misclassify.

### Candidate servers (in rough priority order)
1. ✅ **`filesystem`** — SHIPPED (0.3.0-preview.1). `read|write|delete:fs/<path>`,
   sensitive paths → `secret/<kind>` via the shared module.
2. ✅ **`github`** — SHIPPED (0.3.0-preview.2). Common toolsets mapped to
   `read|write|deploy|execute|delete` over `github/<owner>/<repo>/<kind>`;
   `merge_pull_request` → deploy, workflow run → execute, secret-scanning →
   `secret/gh`. Niche toolsets → ask.
3. ✅ **`slack`** — SHIPPED (0.3.0-preview.3). `read`/`send` over
   `slack/<channel-or-target>`; one table spans the reference (`slack_*`) and
   korotovsky (`conversations_*`) servers. Niche tools → ask.
4. ⏳ **`postgres`** / database servers — destructive query risk. Tools:
   `execute`, `query`. Argument-aware classifier should distinguish read-only
   `SELECT` from `DROP`/`DELETE`/`TRUNCATE` where possible without parsing SQL
   beyond a safe prefix check; ambiguous queries → `RecognizedButUnclassified`.
5. ⏳ **Browser / puppeteer** — external network surface. Tools: `navigate`,
   `screenshot`, `click`. Likely `send:net/external/<host>` for navigations
   (overlaps with WebFetch trajectory).

The shipped starter set (filesystem, github, slack) was chosen for breadth of
real usage. The remaining two are deferred until operator signal.

### Approach
- Extend `src/classifiers/index.ts` registry to dispatch by MCP `server`
  segment in addition to Bash first-token. Add `src/classifiers/mcp/<server>.ts`
  per server.
- Each classifier reads `MCPParsed` and returns the same `ClassifierResult` type.
- Update the resolve algorithm to call MCP classifier dispatch in step 2 (built-in
  layer) parallel to the existing Bash classifier dispatch. Operator config still
  evaluates first.
- Per-server tests + fixtures (similar density to git/npm/docker/gh).

### Open spec questions for v0.3.0
- ~~Should each MCP classifier own its own "default category file" or be the
  source of truth itself?~~ **Resolved:** the classifier is the source of truth;
  it returns `(action, resource)` directly, no `defaults/`-style file per server.
  The one shared piece is `sensitive-paths.ts` (path → `secret/<kind>`).
- How does an operator disable a specific server's classifier? Still no toggle; an
  operator can override any mapping with a more-specific config rule, but a
  `disableBuiltinClassifiers: ["filesystem"]` option remains a possible future
  addition.

---

## Smaller refinements (v0.3.x / v0.4.0)

Identified during v0.2.0 design but explicitly out of scope. Each can ship in a
narrow point release.

### Semantic config warnings (deferred)
`validate` checks schema only. Semantic warnings — action/resource mismatch,
patterns that can never match, rules fully shadowed by a built-in — were
considered and deferred: "suspicious" is a judgment call with false-positive risk,
and `explain` with a sample event is the decisive way to confirm a rule fires.
Revisit if operators ask for it.

### CLI ergonomics (raised by v0.2.0 validation)

Identified during the pre-dogfood validation pass. Each is small, but together
they make the difference between "I tried it and it just sat there" and "I
understood what I was looking at." None changes the stdin/stdout hook protocol
Claude Code relies on.

- ✅ **`--version` flag** — shipped (dogfooding PR #1).
- ✅ **`--help` flag** — shipped (dogfooding PR #1).
- ✅ **Config-path diagnostic on stderr** — DONE, gated behind `VINCTOR_HOOK_DEBUG`
  rather than firing whenever the override env is set (which would print on every
  PreToolUse event in a live session). When the flag is on, hook mode writes one
  stderr line per event with the resolved config path and found/absent status;
  stdout (the hook decision) is byte-identical and no secret env values are
  echoed. The `validate` subcommand also echoes its `configPath`, covering the
  offline case.

### A1 dogfood findings (2026-06-10)

From the two headless A1 dogfood passes — see
`docs/validation/a1-dogfood-2026-06-10.md` (behavior) and
`docs/validation/a1-dogfood-operator-ux-2026-06-10.md` (operator UX). Ordered
by priority; each is a real item, not speculation.

- ✅ **Write-side secrets gap** — FIXED. `Write`/`Edit`/`MultiEdit` of `.env`,
  SSH keys, and cloud-credential files now map to `write:secret/<kind>`,
  symmetric with the read-side rules. Previously these fell to `ask`, leaving
  credential *writes* outside the boundary.
- ✅ **MCP underscore server-name hard-deny** — FIXED. Extracted a single
  `splitMcpToolName` / `isMcpToolName` helper (`src/mcp-name.ts`) used by the
  parser, the config validator, and the classifier registry, so all three agree
  on what a valid MCP tool name is. The helper splits on the FIRST `__` after the
  `mcp__` prefix, so server and tool segments may contain single underscores
  (e.g. `mcp__notion_internal__create_page` now parses). Empty server/tool
  segments are still rejected. Removed the duplicate regex from parser.ts and
  config.ts and the duplicate split from the classifier registry.
- ✅ **Operator config schema docs** — DONE. Added a concise "Configuration"
  section to the README plus a full reference at `docs/configuration.md` (fields,
  allowed values, `matchType`/glob semantics, specificity, per-tool "what
  `pattern` matches against" table, MCP `inputField`, worked examples). Fixed the
  dangling "README config schema" link in `docs/troubleshooting.md`.
- ✅ **`validate` / `explain` subcommands** — DONE. `validate [path] [--json]`
  lints a config offline, collecting every schema error with rule index + field.
  `explain <event> [--json]` shows the resolved `(action, resource)` and which
  rule/built-in won, without calling the service. Both are agent-first (`--json`)
  with text fallback. Exit codes signal the outcome.
- ✅ **Granular config errors** — DELIVERED via `validate` (field-level, all at
  once) rather than by expanding the model-facing `invalid_config` reason, which
  stays a fixed template by design.
- ✅ **Document Bash first-token design limits** — DONE. Added a "Bash matching
  is literal, not a shell" subsection to `docs/configuration.md` covering
  `sudo`/`VAR=x` prefixes, `;`/`&&`/`|` chaining, and `..` (not resolved for Bash
  commands), and stating plainly that defeating deliberately obfuscated commands
  is the authorization service's / operator's job, not a string matcher's.
- ✅ **Slack coverage wording** — DONE. Replaced the README "slack: full" claim
  with an accurate description: the classifier maps the documented tool sets of
  the reference `@modelcontextprotocol/server-slack` (`slack_*`) and the Zencoder
  fork (`conversations_*` / `channels_*`), matched on those servers' field names;
  anything outside a server's recognized set falls to `ask`. (Widening the
  classifier to bare `post_message`/`channel` shapes is deferred until we confirm
  a real server variant operators use that naming.)

### WebFetch path-level granularity
v0.2.0 maps every WebFetch to `send:net/<scope>/<host>`. Operators who want
`send:net/external/<host>/<first-path-segment>` (e.g., distinguish
`api.example.com/v1` from `api.example.com/v2`) currently have to write a config
rule per path. Consider an opt-in resource granularity flag.

### WebSearch built-in default
v0.2.0 ships no WebSearch default per PM direction ("observe operational usage
first"). Once we have signal, decide whether a `send:web/search` default makes
sense or whether the friction would outweigh the value.

### Richer MCP `inputField` matching
v0.2.0 supports only top-level `tool_input` string fields. A future iteration
may add **JSONPath** (`$.repo`, `$.params.path`) for nested matching. Schema
surface vs. operator value tradeoff.

### Per-rule action verb override for WebFetch
PM noted: "operator may override the action per-rule if a team prefers to model
documentation fetches as `read`." Already possible via config (operator writes a
rule with `action: "read"`). Document this clearly in the operator policy guide.

### Operator config toggles for built-in defaults
Currently no way to disable a specific built-in pattern or classifier without
rewriting it with a different mapping. Future: `disableBuiltinPatterns: ["cat .env"]`
or `disableBuiltinClassifiers: ["git", "docker"]`.

---

## Test / quality hardening

Items raised by the Test-Design Reviewer during v0.2.0 plan review that were
**not** applied to keep the v0.2.0 plan focused. None are correctness gaps in
shipped code; they are coverage-hardening for future regressions.

- **URL classification boundary tests** (`test/url.test.ts`):
  - `fec0::1` (previously deprecated site-local) → external
  - `febf::1` (last fe80::/10) → internal
  - `fe7f::1` (just below) → external
  - `172.15.0.1` / `172.32.0.1` (just outside RFC1918) → external
  - Port-stripping regression test: `https://api.example.com:8443/x` → host
    `api.example.com`
  - Empty-host URL: `https://:8080/x`
- **`getInputForRule` cross-tool guard test** — direct assertion that the
  helper consults the *event* tool, not the rule tool, for the input string.
- **Backward-compat snapshot** — pin the v0.1.0 test names so a future change to
  the type system doesn't silently rename or remove an invariant.
- **Ratchet probe expansion** — more decision paths in
  `no-tool-input-disclosure.test.ts` (currently covers permit / service_deny /
  service_unavailable / missing_auth_env / ask + parse_unsafe; could add
  `invalid_config` and `malformed_payload`).

---

## Surface coverage documentation (added 2026-06-16)

**CONTEXT — why this work exists.** The measured coverage matrix
(`docs/validation/coverage-matrix-claude-code-2.1.169-2026-06-11.md`) measured
runtime `PreToolUse` emission on exactly **one surface**: the headless `claude -p`
CLI. Claude Code also runs in VS Code, JetBrains, the Desktop app, Remote Control
(web/mobile driving a local session), Jupyter-via-IDE-MCP, and Claude Code on the
web (cloud). Whether this local `command` hook is even in the path is a property of
the **surface**, not just the tool — so the single-surface measurement risked being
read as blanket coverage. The README claimed coverage without scoping it to the
surfaces where the local hook actually loads.

**WHAT THIS CHANGE DOES — current state after this PR (docs only).**
- Added **§4b Surface coverage** to the coverage matrix: a per-surface table
  (CLI / VS Code / JetBrains / Desktop / Remote Control / Jupyter-IDE-MCP /
  web-cloud) of whether the local `PreToolUse` hook fires, each row's status
  (measured vs. doc-reasoned-unmeasured vs. not-covered), and Claude Code doc
  citations (now at `code.claude.com/docs`).
- Recorded two nuanced findings verified against the docs: (1) Remote Control runs
  the agent **locally**, so the hook *is* in the path (doc-reasoned, unmeasured) —
  it is **not** a cloud surface; (2) `mcp__ide__executeCode` for Jupyter **does**
  fire `PreToolUse` (the hook can `deny`), but VS Code adds a **separate Quick Pick
  gate** the docs call "separate from `PreToolUse` hooks", so a hook `allow` does
  not by itself run the cell — this is an *additional gate the hook does not
  control*, not a bypass.
- Added a **README "Surface coverage caveat"** subsection scoping enforcement to
  local-agent surfaces and flagging Jupyter-IDE-MCP and web/cloud.
- No code, classifier, or enforce-semantics changes. Tests stay green (`npm test`,
  371 pass).

**Claim discipline applied.** Only the CLI row is empirically measured. All other
local-surface rows are marked **unmeasured** (doc-reasoned expectation from shared
`settings.json` + local engine). The web/cloud row is **not covered**. No new
coverage is claimed beyond the one measured surface.

**NEXT STEPS — what remains.**
- Empirically **probe each non-CLI surface per Claude Code version** to convert the
  doc-reasoned rows to measured: confirm `PreToolUse` fires (and the decision is
  honored) in the VS Code extension, JetBrains plugin, Desktop app, and a Remote
  Control session, on a pinned build.
- Specifically probe the **IDE-MCP `mcp__ide__executeCode` firing**: confirm the
  hook receives the event and that a hook `deny` actually blocks the cell, and
  document the interaction with the separate Quick Pick gate (e.g. whether a hook
  `deny` short-circuits before the Quick Pick).
- Re-run the probe whenever the matrix's pinned Claude Code version is bumped, since
  surface behavior is version-specific.

---

## Operational / release

### CI workflow
GitHub Actions for `npm test` on PR + main. Likely a single workflow file at
`.github/workflows/test.yml`. Node 20 and 22 matrix.

### Pre-commit hook
Run `npm test` (and optionally `tsc --noEmit`) before commit. Husky or native
`.git/hooks/pre-commit`. Decide opt-in vs. enforced.

### First npm publish decision
v0.2.0 remains publish-ready but unpublished. Publishing locks the package name
on the public registry and creates a public commitment to the API shape. Decide
when:
- After operational signal from at least one design partner.
- After resolving Vinctor naming (or accepting `vinctor-claude-code-hook` as
  permanent).
- Ideally simultaneous with the first non-preview status label.

### Vinctor rename plan
If/when the product name changes from "Vinctor," the rename must update:
- Repository name (GitHub rename)
- `package.json` `name` / `description`
- README headings + body references
- `docs/superpowers/specs/**` (historical; keep frozen and add note rather than
  rewrite)
- `docs/superpowers/plans/**` (same)
- Source code identifiers: deny templates, error class messages, env var prefix
  (`VINCTOR_*` → `<NEWNAME>_*` is a breaking change — coordinate with main
  authorization service)
- `LICENSE` copyright holder line
- `ROADMAP.md` (this file)
The audit fields in the main Vinctor service contract are not affected (they
are operator-owned strings, not branded).

### Repo settings hygiene (when going public)
- `SECURITY.md` for vulnerability disclosure.
- `CODE_OF_CONDUCT.md` (Contributor Covenant or similar).
- `CONTRIBUTING.md` once we accept external contributions.
- Issue/PR templates.
- License badge / status badge in README.
- Dependabot config.

---

## Out of scope (still — affirmed by every release)

These were out of scope for v0.1.0 and v0.2.0 and remain so for v0.3.x:

- Library / programmatic API. CLI is the only public interface.
- Multi-runtime abstraction (Codex, Hermes adapters). If shared logic emerges
  across runtimes, a library extraction discussion belongs in a separate ADR.
- Hosted Vinctor service in this repo.
- Approval workflow / escalation queue.
- Sandboxing / OS-level process isolation.
- Modifying the Vinctor v1 `/v1/enforce` body contract.
- Raw shell interception or hook-bypass detection.
- LLM-based risk classification.

---

## Documentation backlog

User-facing material to write before public release:

- **Operator policy authoring guide** — how to write
  `.vinctor/claude-code-hook.json` rules: per-tool examples, glob semantics,
  specificity sort, common patterns. Probably `docs/operator-policy.md`.
- **Example rule library** — `examples/policies/` directory with realistic
  scenarios: design-partner evaluation, CI/CD operator, secrets-strict.
- **Migration / version stability notes** — what changes between previews,
  what is committed-to.
- **Troubleshooting** — what each deny code means and how to diagnose.

Raised by v0.2.0 validation (see `docs/validation/v0.2.0-validation.md` §5):

- ✅ **`jq` pipe tip for stdout JSON** — DONE (README "Inspecting output").
- ✅ **`ask` vs `deny` side-by-side example** — DONE: the README Quickstart's
  "expected decisions at a glance" line plus the offline-evaluation bullets
  spell out when each fires.
- ✅ **Grant acquisition + offline evaluation** — DONE (README "Getting a grant,
  and evaluating offline"): states plainly that real decisions need a running
  Vinctor service + grant, that the hook does not issue grants, that there is no
  public service yet, and that offline a mapped call returns
  `deny: missing_auth_env` as the success signal. (Originally framed as a "local
  Vinctor service quickstart pointer" — the pointer to the separate service repo
  can be added once that repo is public.)

Raised by the adoption-readiness validation (`docs/validation/adoption-readiness-2026-06-10.md`):

- ✅ **End-to-end happy-path walkthrough** — DONE (README "Quickstart (end to
  end)"): build → settings → validate → explain → one hook event, with expected
  allow/deny/ask.
- ✅ **M1 coverage wording** — DONE: README Tool Coverage now states built-ins
  cover a high-impact subset, not a complete command catalog, and names
  `npm test` / `npm install` / `git status` as examples that return `ask`.
- ✅ **M2 unknown-subcommand trap** — FIXED in code: an unknown CLI command exits
  2 with a stderr usage message instead of silently running hook mode.
- ⏳ **Built-in coverage catalog / `list-defaults`** — still deferred. `explain`
  shows one event at a time; a full catalog of what ships out of the box would
  help operators, but is intentionally not in the adoption-fix scope.

---

## How to update this file

When a v0.3.0 task lands, move it from "v0.3.0 — Phase 3" to a "Released"
section (or remove it). When a refinement is implemented, strike it through or
move it to the matching release. When a new item is identified during design or
review, add it under the appropriate section. Treat this file as a working
ledger, not a marketing document.
