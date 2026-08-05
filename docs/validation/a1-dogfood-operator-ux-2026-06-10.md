# A1 Dogfood — Operator UX: authoring a first policy config

> **Date:** 2026-06-10
> **Version under test:** 0.3.0-preview.3 (already built)
> **Persona:** Security-conscious operator at a company, first time installing the hook,
> writing `.vinctor/claude-code-hook.json` from scratch. Started from README + docs only.
> **Method:** Read only operator-facing docs first; tested every rule with the documented
> stdin-event CLI. No auth env set, so a mapped call returns `deny:missing_auth_env`
> ("reached the service") and an unmapped call returns `ask`.

## Summary

I could eventually author all six intentions and every rule worked exactly as designed —
but **not from the operator-facing docs alone**. The README has no config-schema section at
all (despite `docs/troubleshooting.md` telling me to "see the README config schema"), so I
had to reconstruct the full rule schema by reading three internal `docs/superpowers/specs/`
design documents. The two biggest friction points are (1) there is no schema documentation
or examples in any operator-facing surface, and (2) every config error — eight structurally
different mistakes — collapses to the same opaque `invalid_config` string with nothing on
stderr and a `0` exit code, so debugging a multi-rule config is pure trial-and-error.

## Scenario walkthrough

For every intention: a matching event returned `deny:missing_auth_env` (= mapped, reached
the service) and a non-matching event returned `ask` or kept its built-in mapping, as
expected. Config files lived in `/tmp/a1-policy.json` and friends.

### 1. Block reads of `.env` / cloud-credential files (verify built-ins, add one they miss)
```json
{ "tool": "Read", "matchType": "glob",
  "pattern": "**/.terraform/credentials.tfrc.json",
  "action": "read", "resource": "secret/terraform" }
```
- **Expected:** built-ins already cover `.env*`, `.aws/credentials`; my added rule covers a
  Terraform creds file the built-ins miss.
- **Observed:** `/srv/app/.env.production` → `deny:missing_auth_env` (built-in fired).
  `~/.aws/credentials` → `deny:missing_auth_env` (built-in fired). My Terraform rule →
  `deny:missing_auth_env` (mapped). `/infra/main.tf` (non-match) → `ask`. All correct.
- **Friction:** I had to *guess* which credential files the built-ins already cover. The
  README tool-coverage table says "secrets, protected files" but never lists the actual
  globs. The authoritative list (`**/.ssh/*.pem`, `**/.aws/credentials`,
  `**/.config/gcloud/**/credentials*`, `.env`/`**/.env*`, …) is only in a v0.3.0 internal
  spec. So I can't know what to *add* without knowing what's already covered.

### 2. Treat `npm publish` and `docker push` as `deploy`
```json
{ "tool": "Bash", "matchType": "prefix", "pattern": "docker push",
  "action": "deploy", "resource": "container/registry" }
```
- **Expected:** `npm publish` covered by a built-in; `docker push` I write myself.
- **Observed:** `npm publish` → `deny:missing_auth_env` *with no config* (built-in covers).
  `docker push myrepo/img:1.0` → `deny:missing_auth_env` (my rule). `docker build .`
  (non-match) → `ask`. All correct.
- **Friction:** Same "is `docker push` already covered?" uncertainty. I wrote a rule for it
  defensively; I still don't know from docs whether I duplicated a built-in. (Harmless —
  operator config is evaluated first — but I had no way to confirm intent.)

### 3. Route MCP `mcp__notion__create_page` (no built-in) through authorization
Without `inputField`:
```json
{ "tool": "mcp__notion__create_page", "matchType": "exact",
  "pattern": "mcp__notion__create_page", "action": "write", "resource": "notion/page" }
```
With `inputField` (`/tmp/a1-notion-inputfield.json`):
```json
{ "tool": "mcp__notion__create_page", "matchType": "glob", "pattern": "*Confidential*",
  "inputField": "title", "action": "write", "resource": "notion/page/confidential" }
```
- **Expected:** without `inputField`, any `create_page` maps; with `inputField`, only pages
  whose `title` matches map.
- **Observed:** no-field rule → `create_page` maps (`deny:missing_auth_env`);
  `mcp__notion__search` (non-match) → `ask`. inputField rule → title "Confidential Roadmap"
  maps; "Public Notes" → `ask`; title field *absent* → `ask`. All correct, matches spec.
- **Friction:** The no-`inputField` form forces a redundant `pattern` that repeats the tool
  name (`"matchType":"exact","pattern":"mcp__notion__create_page"`). It works but feels
  wrong to a newcomer — nothing in operator docs explains that for an MCP rule without
  `inputField` the match input *is* the tool name, so I initially expected `pattern` to be
  optional and was unsure what it matched against.

### 4. WebSearch rules for "salary" / "acquisition"
```json
{ "tool": "WebSearch", "matchType": "glob", "pattern": "*salary*",
  "action": "send", "resource": "search/sensitive" }
{ "tool": "WebSearch", "matchType": "glob", "pattern": "*acquisition*",
  "action": "send", "resource": "search/sensitive" }
```
- **Expected:** queries containing either word route to authorization; others fall to `ask`.
- **Observed:** "engineering salary bands 2026" → mapped; "pending acquisition rumors" →
  mapped; "typescript glob library" → `ask`. All correct.
- **Friction:** I had to *infer* that WebSearch's match input is the raw query string — it is
  documented only in a v0.2.0 internal spec, not in README/troubleshooting. A newcomer might
  reasonably try `matchType:"prefix","pattern":"salary"` and be surprised it never fires
  because the query is "engineering salary…". Needing two near-identical rules for an OR is
  also a small papercut (no list/regex alternation).

### 5. WebFetch host override for `docs.internal.company.com`
```json
{ "tool": "WebFetch", "matchType": "exact", "pattern": "docs.internal.company.com",
  "action": "read", "resource": "docs/internal" }
```
- **Expected:** that host maps to `read:docs/internal` instead of the default
  `send:net/internal/<host>`.
- **Observed:** `https://docs.internal.company.com/runbook` → `deny:missing_auth_env`;
  `https://example.com/x` → `deny:missing_auth_env` (built-in `send:net/external/...`).
- **Friction — could not verify the override actually applied.** Both my override and the
  built-in WebFetch mapping produce the same `deny:missing_auth_env` envelope. The hook never
  echoes the resolved `(action, resource)`, so I have **no way to confirm** my rule won over
  the built-in vs. silently no-matching (e.g. if I'd typed the host wrong, or if `pattern`
  matched against a URL with scheme/path instead of the cleaned host). I only "know" it worked
  because I read in a spec that pattern matches the cleaned host. This is the weakest
  verification story of all six.

### 6. Deliberate mistakes (error-message quality)
Each in its own file, same event (`npm publish`). **All eight returned the identical string:**
`Denied by Vinctor authorization: invalid_config.`

| # | Mistake | Output |
|---|---|---|
| M1 | bad action verb `"publish"` | `invalid_config` |
| M2 | wildcard in resource `"npm/*"` | `invalid_config` |
| M3 | bad inputField char `"title.name"` | `invalid_config` |
| M4 | unsupported tool `"Terminal"` | `invalid_config` |
| M5 | `"version": 2` | `invalid_config` |
| M6 | malformed JSON (trailing comma) | `invalid_config` |
| M7 | missing required field (`resource`) | `invalid_config` |
| M8 | `matchType: "regex"` | `invalid_config` |

- **Diagnosable from output alone?** No. The code tells me *that* the file is broken, never
  *which rule*, *which field*, or *what value*. With one rule I could binary-search; with a
  realistic 6-rule policy I'd have to bisect by deleting rules. There is **nothing on stderr**
  and the **exit code is `0`** even for `invalid_config` and `malformed_payload`, so I can't
  even script a lint gate on exit status.

## Docs gaps (what the docs should have told me but didn't)

1. **No config schema anywhere operator-facing.** `docs/troubleshooting.md:27` says "See the
   README config schema and `docs/superpowers/specs/` for rule shape." The README has **no
   such section**, and `superpowers/specs/` are internal design docs (dated, "Authoritative
   for vX.Y.Z", written in RFC-2119 voice) — not where you send a new operator. I rebuilt the
   schema from three specs (v0.1.0 §8, v0.2.0 §6, v0.3.0 secrets table).
2. **Built-in coverage is described but never enumerated.** The tool-coverage table lists
   *categories* ("secrets, protected files, release, infra, exfiltration") but no operator can
   author "add what the built-ins miss" (intention 1) without the actual glob/command list.
3. **Per-tool "match input" is undocumented for operators.** That Bash matches the normalized
   command, file tools match the path, WebFetch matches the *cleaned host* (no scheme/path),
   WebSearch matches the *query string*, and MCP matches the tool name (or
   `tool_input[inputField]`) — all only in internal specs. This is the single most important
   thing to know to write a working `pattern`, and it's invisible to a doc-only operator.
4. **`matchType` semantics and glob `*` vs `**`.** `*` = one path segment / one Bash token;
   `**` = across segments / tokens. Specificity order (`exact > prefix > glob`, then literal
   tokens, fewer wildcards, longer pattern) is entirely in a spec. Not in operator docs.
5. **No mention that `resource` forbids wildcards**, that `inputField` is MCP-only and
   `[A-Za-z0-9_]` top-level only, or that `version` must be exactly `1`. Each is a config
   landmine an operator only learns by tripping `invalid_config`.
6. **MCP name regex trap not documented.** README's install matcher is `mcp__.*`, but the
   parser requires `^mcp__[^_]+__[^_]+` (server and tool segments, **no underscores in the
   server segment**). An MCP server whose name contains an underscore (e.g.
   `mcp__notion_internal__create_page`) gets routed to the hook by the README matcher and then
   hard-`deny`'d as `malformed_payload` — a fail-closed block of a legitimate tool, with no
   hint that the server name is the cause.

## Schema discoverability

**Could not author from operator docs alone.** I got stuck immediately: after reading README +
troubleshooting + `--help`, I knew the file *path* and that it has "rules," but had zero field
names. I had to open `docs/superpowers/specs/` (which the troubleshooting doc does point to,
but which is clearly internal). Once I had the specs, the schema was clear and complete and
every rule I wrote worked first try — so the *design* is discoverable, the *documentation
surface* is not. A doc-only operator who won't read design specs is blocked at step zero.

## Error-message quality

`invalid_config` is a single bucket for at least eight distinct failure modes (bad enum value,
wildcard in resource, bad `inputField`, unknown tool, bad version, JSON syntax error, missing
field, unknown matchType). It tells you the file is broken but not where or why. No stderr
output, exit code `0`. For a security operator this is the difference between a 30-second fix
and a multi-minute bisect. `malformed_payload` has the same opacity at the event layer (the
underscore-server case looks identical to a real wiring bug).

## Top friction items (prioritized — feed ROADMAP)

1. **No schema in operator docs.** README must carry the rule schema + per-tool match-input
   table, or troubleshooting must stop pointing at a nonexistent "README config schema."
2. **`invalid_config` is undiagnosable.** Include which rule index / field / reason (at least
   on stderr; stdout reason can stay templated for the non-disclosure invariant). Consider a
   non-zero exit code for config errors so it can gate CI.
3. **No way to validate a config without a live event** — and no way to see the resolved
   `(action, resource)`, so overrides (intention 5) can't be verified. A `validate`/`explain`
   subcommand or a `--dry-run` that prints the matched rule + mapping would fix both 2 and 3.
4. **Built-in coverage not enumerated** → "add what's missing" is guesswork.
5. **MCP underscore-in-server-name** silently turns a legit tool into a fail-closed `deny`;
   at minimum document the `^mcp__[^_]+__[^_]+` constraint and tighten the install matcher.
6. Minor: redundant `pattern` for MCP-without-`inputField`; two-rule OR for WebSearch.

## What would have saved the most time

A **`vinctor-claude-hook validate <path>` (or `explain`) subcommand** would have saved the
most time by a wide margin. It would (a) let me catch all eight M-mistakes with a precise
field-level message instead of bisecting `invalid_config`, and (b) print the resolved
`(action, resource)` for a sample input so I could *prove* my WebFetch override and MCP
`inputField` rules actually won — the one thing the live-event path can never show me. Second
most valuable: an **`examples/` directory** (or a README "Policy cookbook" section) with one
working rule per tool family and the per-tool match-input table — that single page would have
taken me from "blocked, reading internal specs" to "writing rules" in under a minute.
