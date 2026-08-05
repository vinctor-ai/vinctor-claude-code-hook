# Configuration Reference

Operator policy for the Vinctor Claude Code Hook lives in a single JSON file. This
document is the full reference: file location, schema, matching semantics, and
worked examples. For a one-paragraph orientation, see the "Configuration" section
of the [README](../README.md).

The config file defines **mapping** behavior — how a Claude Code tool call is
translated into an `(action, resource)` pair. It does not make the final
permit/deny decision; the Vinctor authorization service does. A rule that matches
routes the call through `/v1/enforce`; a call that matches nothing falls to `ask`.

---

## File location

- Default path: `.vinctor/claude-code-hook.json` (relative to the hook's working
  directory, which Claude Code sets to the project root).
- Override: set `VINCTOR_CLAUDE_CODE_HOOK_CONFIG` to an absolute path.
- The file is **optional**. If it is absent, the hook uses only its built-in
  mappings. An absent file is not an error.
- If the file is present but its JSON or schema is invalid, the hook fails closed:
  every call denies with `invalid_config` until you fix it.

---

## Top-level shape

```json
{
  "version": 1,
  "rules": [
    { "tool": "...", "matchType": "...", "pattern": "...", "action": "...", "resource": "..." }
  ]
}
```

| Field | Required | Notes |
|---|---|---|
| `version` | yes | Must be exactly the number `1`. Any other value is rejected. |
| `rules` | yes | An array. May be empty (`[]`) — that just means "built-in mappings only." |

---

## Rule fields

Each entry in `rules` is an object with these fields:

| Field | Required | Allowed values | Notes |
|---|---|---|---|
| `tool` | yes | `Bash`, `Read`, `Write`, `Edit`, `MultiEdit`, `WebFetch`, `WebSearch`, or an MCP tool name `mcp__<server>__<tool>` | The MCP form must have a non-empty server segment and a non-empty tool segment. See [MCP tool names](#mcp-tool-names) for the exact constraint. |
| `matchType` | yes | `exact`, `prefix`, `glob` | See [Match types](#match-types). |
| `pattern` | yes | non-empty string | What it is matched against depends on the tool — see [What `pattern` matches against](#what-pattern-matches-against). |
| `action` | yes | `read`, `write`, `execute`, `deploy`, `delete`, `send` | The v1 authorization verbs. No other verb is accepted. |
| `resource` | yes | non-empty string, **no `*`** | The resource identifier sent to the authorization service. Wildcards are rejected here — the resource must be explicit. |
| `inputField` | no | string of `[A-Za-z0-9_]` only | Only meaningful for MCP tools. See [MCP `inputField`](#mcp-inputfield). Ignored for non-MCP tools. |

Any rule that violates these constraints causes the whole config to be rejected
with `invalid_config`.

---

## Match types

| `matchType` | Matches when… | Example |
|---|---|---|
| `exact` | the input string equals `pattern` exactly | `pattern: "npm test"` matches only `npm test`, not `npm test --watch` |
| `prefix` | the input equals `pattern`, **or** begins with `pattern` followed by a space | `pattern: "npm publish"` matches `npm publish` and `npm publish --tag beta`, but not `npm publish-extra` |
| `glob` | the input matches `pattern` as a glob (dotfiles included) | `pattern: "**/.env*"` matches `.env`, `repo/.env.production` |

Glob semantics (the hook uses [micromatch](https://github.com/micromatch/micromatch)
with `dot: true`):

- `*` matches within a single path segment (does not cross `/`).
- `**` matches across path segments.
- Leading-dot files (`.env`, `.ssh`) are matched (no need to special-case them).

`prefix` is the right choice for command families where trailing flags should not
change the decision (`npm publish`, `docker push`). `glob` is the right choice for
file paths. `exact` is the strictest and most predictable.

---

## What `pattern` matches against

The hook does not match your `pattern` against the raw tool input. It first
normalizes the input to a single string, and that string depends on the tool:

| Tool | `pattern` is matched against |
|---|---|
| `Bash` | the normalized command (trimmed, internal whitespace collapsed to single spaces) — e.g. `npm   publish` → `npm publish` |
| `Read` / `Write` / `Edit` / `MultiEdit` | the normalized file path (leading `./` stripped, `~/` expanded, leading `/` stripped) |
| `WebFetch` | the host only — no scheme, no port, no path, no query, no fragment, no credentials — e.g. `https://user:pass@api.example.com/v1?x=1` → `api.example.com` |
| `WebSearch` | the search query string |
| `mcp__<server>__<tool>` without `inputField` | the full tool name, e.g. `mcp__notion__create_page` |
| `mcp__<server>__<tool>` with `inputField` | the value of that top-level `tool_input` field (see below) |

This is why, for example, a `WebFetch` rule's `pattern` is a host glob like
`docs.*.internal.com`, not a full URL.

### Bash matching and shell safety

Operator patterns still match the normalized command string literally. Before
any pattern is considered, however, the hook scans the raw command. Unsupported
control flow, substitutions, grouping, and redirections fail closed. The one
supported compound form is a single pipe into a recognized shell, which maps to
`execute:shell/<producer>`. Dynamic shell words are also left unmapped because
their effective argv cannot be known before execution.

Static quotes and escapes are resolved for Git classification. Destructive
`git push` forms keep `delete` precedence for anchored `git` commands, the
explicit `!`/`env`/`command` wrappers, and trusted executable paths.
Assignment prefixes, nested shell reinterpreters, arbitrary executable paths,
value-taking Git global options, external helpers, and unresolved Git
subcommands fail closed before operator rules. Non-destructive Git fetch, pull,
and push commands require an explicit standard URL or filesystem path; default
and named remotes are config-derived and fail closed. Ref deletion, mirror, and prune
pushes retain `delete`. Bash paths inside ordinary operator patterns remain literal;
file tools perform their separate path normalization.

---

## Resolution order and specificity

For a given tool call, the hook resolves a mapping in this order:

1. **Mandatory Bash safety classification.** Unsupported or dynamic shell syntax
   fails closed; pipe-to-shell maps to `execute`; destructive force push maps to
   `delete`. Operator rules cannot downgrade these results.
2. **Operator config rules** (this file). All rules whose `tool` matches and whose
   `matchType`/`pattern` matches are collected; the most specific one wins (see
   below).
3. **Built-in mappings** — Bash classifiers, MCP server classifiers, and pattern
   defaults shipped with the hook.
4. If nothing matches, the result is `Unmapped` → `ask`.

### The precedence runs both ways

Steps 1 and 3 are both "built-ins", and operator config sits between them. That
is deliberate, and it means the answer to "does my rule win?" is **it depends on
which built-in**:

- **Config beats a step-3 built-in.** A rule matching `npm publish` replaces the
  built-in `deploy:pkg/npm/<name>` mapping. This is the direction most operators
  expect.
- **A step-1 built-in beats config.** The mandatory Bash gate runs *before* the
  config layer, so when it resolves the call, your rule is never consulted.

Step 1 does not only produce *mappings*. It can also produce **unmapped**, and
that is the case that surprises people: the call falls through to `ask` and the
matching config rule had no effect at all.

```
# A rule written with deny intent:
{ "tool": "Bash", "matchType": "prefix", "pattern": "git push",
  "action": "delete", "resource": "shell/git-push-denied" }

$ vinctor-claude-hook explain <(echo '{"hook_event_name":"PreToolUse","tool_name":"Bash",
    "tool_input":{"command":"git push origin main"}}')
Decision: UNMAPPED (recognized_unclassified) → the hook would return "ask"
  shadowed: 1 config rule matched this input but did NOT decide it —
            a built-in resolved the call before the operator-config layer ran.
            Bash prefix "git push" -> delete:shell/git-push-denied
```

`git push origin main` names a remote whose repository the hook cannot resolve
(it lives in git config the hook does not read), so the step-1 gate declines to
guess and returns unmapped — before the config layer runs.

**Why it is this way.** Operator config may *add* a charge; it may never
*subtract* an effect. If a config rule could override the step-1 gate, a rule
matching a command would turn a refusal into a single-pair permit — the
fail-open that gate exists to close. So a shadowed rule is working as designed;
what was missing was any way to see it.

**How to check.** `explain` reports it. Any config rule that matched the input
but did not produce the decision is listed under `shadowedRules` (JSON) or
`shadowed:` (text), and when a config rule *does* win, `builtinOutcome` /
`beat:` names the built-in it displaced. If your rule is shadowed, a different
rule will not help — change the call so the built-in can classify it (an
explicit push URL instead of a named remote), or accept the `ask`.

### Why a call is unmapped

`explain` reports one of two reasons, and they call for different actions:

| `reason` | Meaning | What to do |
| --- | --- | --- |
| `recognized_unclassified` | The hook recognized the operation and declined to name its target. A decision, not a gap. | A config rule may be shadowed (above). Make the target explicit instead. |
| `unrecognized` | Nothing matched — no rule, classifier or default. | Write a config rule; that is what they are for. |

The hook's `ask` reason carries the same distinction, so the difference is
visible in the permission prompt as well as in `explain`.

When more than one config rule matches the same call, the **most specific** rule
wins, decided in this order:

1. `matchType`: `exact` beats `prefix` beats `glob`.
2. More literal (non-wildcard) tokens in the pattern wins.
3. Fewer `*` wildcards wins.
4. Longer pattern string wins.

So a specific `exact` rule will always override a broad `glob` rule for the same
input, regardless of declaration order.

---

## MCP tool names

An MCP `tool` value must match the shape `mcp__<server>__<tool>` where both the
server and tool segments are non-empty. The server segment is everything between
the `mcp__` prefix and the first `__`; the tool segment is the remainder. Both
segments may contain single underscores — e.g. `mcp__notion_internal__create_page`
parses as server `notion_internal`, tool `create_page` — and the tool segment may
contain further `__`. Only an empty server segment (`mcp____tool`) or an empty tool
segment (`mcp__server__`) is rejected.

---

## MCP `inputField`

By default, an MCP rule matches on the **tool name**. That is often too coarse —
you usually want to match on something inside the call, like the file path an MCP
filesystem server is reading.

`inputField` names a single **top-level** field of the MCP call's `tool_input`.
When set, `pattern` is matched against that field's string value instead of the
tool name.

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

Behavior when `inputField` is set:

- If the field is present and a non-empty string with no null byte: `pattern` is
  matched against its value.
- If the field is **missing**, not a string, empty, or contains a null byte: the
  rule simply **does not match** (it is skipped). This is *not* a deny — the call
  continues to other rules, then built-ins, then `ask`.

> **Note on built-in MCP classifiers.** Some MCP servers ship a built-in
> classifier (currently `filesystem`, `github`, `slack`). For those servers, a
> call that does *not* match your config rule still falls through to the built-in,
> which may map it anyway. Example: a narrow `mcp__filesystem__read_file` rule for
> `**/etc/**` does not stop other filesystem reads from being mapped — the
> `filesystem` built-in maps them too. To see the pure "non-match → `ask`"
> behavior, test with a server that has *no* built-in (e.g. `mcp__notion__...`).
> Your config rule always takes precedence when it *does* match; the built-in only
> handles what your rule leaves unmatched.

Only top-level fields are supported in the preview. Nested access (JSONPath like
`$.params.path`) is a future consideration tracked in [ROADMAP.md](../ROADMAP.md).

---

## Examples

### Block reads and writes of a custom secret file

The built-ins already cover `.env`, SSH keys, and cloud-credential files. To add
your own, e.g. a `secrets.yaml`:

```json
{
  "version": 1,
  "rules": [
    { "tool": "Read",      "matchType": "glob", "pattern": "**/secrets.yaml", "action": "read",  "resource": "secret/app" },
    { "tool": "Write",     "matchType": "glob", "pattern": "**/secrets.yaml", "action": "write", "resource": "secret/app" },
    { "tool": "Edit",      "matchType": "glob", "pattern": "**/secrets.yaml", "action": "write", "resource": "secret/app" },
    { "tool": "MultiEdit", "matchType": "glob", "pattern": "**/secrets.yaml", "action": "write", "resource": "secret/app" }
  ]
}
```

### Route an MCP tool with no built-in classifier

```json
{
  "version": 1,
  "rules": [
    { "tool": "mcp__notion__create_page", "matchType": "exact", "pattern": "mcp__notion__create_page", "action": "write", "resource": "notion/page" }
  ]
}
```

(Without `inputField`, the `pattern` matches the tool name. The `exact` pattern
here is redundant with the `tool` field but harmless — it documents intent.)

### Route MCP calls by an input field

```json
{
  "version": 1,
  "rules": [
    { "tool": "mcp__filesystem__read_file", "matchType": "glob", "pattern": "**/etc/**", "inputField": "path", "action": "read", "resource": "secret/etc" }
  ]
}
```

### Override a WebFetch host

By default every WebFetch maps to `send:net/<scope>/<host>`. To model an internal
docs host as a `read` instead:

```json
{
  "version": 1,
  "rules": [
    { "tool": "WebFetch", "matchType": "glob", "pattern": "docs.*.internal.com", "action": "read", "resource": "docs/internal" }
  ]
}
```

### Route WebSearch queries containing a sensitive term

```json
{
  "version": 1,
  "rules": [
    { "tool": "WebSearch", "matchType": "prefix", "pattern": "salary", "action": "send", "resource": "web/search/sensitive" }
  ]
}
```

---

## Checking your config

Use the `validate` subcommand to lint a config offline (it reports every error at
once, with rule index and field), and `explain` to see how a specific event would
map without calling the service:

```bash
node dist/src/cli.js validate .vinctor/claude-code-hook.json
node dist/src/cli.js explain /tmp/event.json
```

Add `--json` to either for a structured object. `validate` exits 0 when valid, 1
when invalid; `explain` exits 0 for mapped/unmapped, 1 for a broken config, 2 for
an unreadable or malformed event.

You can also verify a rule by piping a representative `PreToolUse` event through the
CLI and reading the decision. Run without auth env set, so a successfully-mapped call
returns `deny: missing_auth_env` (meaning "mapped, reached for the service") and an
unmapped call returns `ask`:

```bash
printf '%s' '{"hook_event_name":"PreToolUse","tool_name":"Write","tool_input":{"file_path":"config/secrets.yaml"}}' \
  | VINCTOR_CLAUDE_CODE_HOOK_CONFIG="$PWD/.vinctor/claude-code-hook.json" node dist/src/cli.js | jq
```

- `deny: missing_auth_env` → your rule (or a built-in) mapped the call. With a live
  service it would become a real permit/deny.
- `ask` → nothing matched. Check the tool name, the `matchType`, and what the
  `pattern` is actually matched against ([table above](#what-pattern-matches-against)).
- `deny: invalid_config` → the file has a JSON or schema error. The model-facing
  reason is intentionally generic; re-read this reference and check each rule's
  fields.

See [troubleshooting.md](troubleshooting.md) for the full decision/deny-code
reference.
