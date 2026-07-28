# `validate` / `explain` Subcommands — Design Spec

> **Status:** Boundary Preview (continued)
> **Date:** 2026-06-10
> **Builds on:** v0.1.0 / v0.2.0 / v0.3.0 hook
> **Authoritative for:** the `validate` and `explain` operator/agent subcommands

---

## 1. Purpose

Two A1 dogfood passes both flagged the highest-value onboarding gap: there is no
way to check a config or see how a tool call would be mapped **without a live
authorization service**. `invalid_config` is a single opaque bucket, and the only
way to confirm a rule applies is to send a real event and watch the decision.

This spec adds two CLI subcommands that close that gap entirely offline:

- `validate` — lint a config file; report every schema error with field-level
  detail.
- `explain` — show how a given `PreToolUse` event would be mapped to an
  `(action, resource)` pair, and which rule or built-in produced it — without
  calling `/v1/enforce`.

### 1.1 Primary consumer

The primary consumer is **an agent calling these commands during a task**, not a
human at a prompt. That shapes the design:

- Structured JSON output (`--json`) is a first-class path, not an afterthought.
- Output is deterministic and easy to parse.
- The CLI surface is minimal — no flag soup, no aliases.
- Exit codes are clear branch signals.

A human reading the default text output is the secondary case.

---

## 2. Scope

### 2.1 In scope
- `vinctor-claude-hook validate [config-path] [--json]`
- `vinctor-claude-hook explain <event-path> [--json]`
- A shared config-validation core that collects all errors (used by `validate`)
  without changing the existing first-error-throw `loadConfig` (used by hook mode).
- Text and JSON renderers driven by one structured result object per command.

### 2.2 Out of scope
- Semantic "this rule looks suspicious" warnings (e.g. action/resource mismatch,
  unreachable patterns, redundant-with-built-in). Deferred to ROADMAP; `explain`
  with a sample event is the decisive way to confirm a rule works.
- Any change to hook-mode behavior, the `/v1/enforce` contract, output templates,
  or fail-closed semantics.
- A live-service mode for these subcommands. `explain` never calls the service.
- `validate --help` / per-subcommand help. The top-level `--help` gains a mention.

### 2.3 Preserved invariants
- Hook mode (`stdin → stdout`) is unchanged, including its 5 non-disclosure
  ratchets and exit-code-0 contract.
- `loadConfig`'s observable contract is unchanged: it still reads the file,
  parses JSON, and throws `InvalidConfigError` on the **first** problem (never
  collect-all), accepting/rejecting exactly the same configs. The human-readable
  error *message strings* may improve as a side effect of sharing the validation
  core; the error *type* and the first-error-throw behavior do not change. No
  existing test asserts message text, so all pass.
- All existing tests pass.

---

## 3. Command Surface

```
vinctor-claude-hook                          # hook mode (stdin → stdout) — unchanged
vinctor-claude-hook --version | -v           # unchanged
vinctor-claude-hook --help | -h              # unchanged + a line mentioning validate/explain
vinctor-claude-hook validate [config-path] [--json]
vinctor-claude-hook explain <event-path> [--json]
```

### 3.1 Dispatch rules (`cli.ts`)

1. If `argv[2]` is `validate` → run the validate subcommand.
2. Else if `argv[2]` is `explain` → run the explain subcommand.
3. Else if `--version`/`-v` or `--help`/`-h` present → existing flag handling.
4. Else → hook mode (read stdin).

A subcommand token in `argv[2]` takes precedence; `--version`/`--help` are only
checked when no subcommand is present. (`validate --help` is not a v1 concern.)

### 3.2 Config path resolution (validate + explain)

Same precedence as hook mode:
1. Explicit `config-path` argument (validate only; explain takes its config from
   the env/default path, since its positional arg is the event path).
2. `VINCTOR_CLAUDE_CODE_HOOK_CONFIG` env var.
3. Default `.vinctor/claude-code-hook.json`.

For `validate`, the positional argument is the config path. For `explain`, the
positional argument is the **event** path, and the config is resolved from
env/default only.

### 3.3 `--json` flag

Both subcommands accept `--json` anywhere in argv. Without it, the command renders
human-readable text. With it, the command prints a single JSON object (the result
object of §5) and nothing else.

### 3.4 Exit codes

These are operator/agent CLIs, so exit codes carry signal (unlike hook mode, which
always exits 0):

| Command | Outcome | Exit |
|---|---|---|
| `validate` | config valid (or absent) | 0 |
| `validate` | config invalid | 1 |
| `validate` | could not read a present file / usage error | 2 |
| `explain` | event mapped or unmapped (both are valid results) | 0 |
| `explain` | event file missing/unreadable, or event malformed/parse-unsafe | 2 |
| `explain` | config present but invalid (`config_error`) | 1 |
| hook mode | (unchanged) | 0 |

---

## 4. Behavior

### 4.1 `validate`

1. Resolve the config path (§3.2).
2. If the file is **absent**: result is `ok: true`, `ruleCount: 0`, with a note
   "no config file; built-in defaults only". Exit 0. (Mirrors hook mode, where an
   absent file is valid.)
3. If the file is present but unreadable: exit 2 with a read error.
4. If the file is present but not valid JSON: one error
   (`ruleIndex: null, field: null`) describing the JSON parse failure; `ok: false`;
   exit 1.
5. Otherwise run the collect-all validator (§6) over the parsed object: gather
   **every** schema error across all rules and the top level. `ok` is
   `errors.length === 0`. Exit 0 if ok, 1 if not.

`validate` reports errors; it does not stop at the first one.

### 4.2 `explain`

1. Read and JSON-parse the event file. If missing/unreadable/not JSON: exit 2 with
   a usage/read error (this is the caller's mistake, distinct from a malformed
   event).
2. Resolve and load the config:
   - If config is **absent**: proceed with built-in mappings only.
   - If config is **present but invalid**: result is `decision: "config_error"`
     with the same `ConfigError[]` shape as validate; exit 1. (Per design decision
     A — mapping against a broken config is meaningless; fix the config first.)
3. Run `parseEvent` on the event:
   - If it throws (`malformed_payload` / `parse_unsafe`): result is
     `decision: "parse_error"` with the error code and message; exit 2.
4. Run `resolve(parsed, config)`:
   - `Mapped` → `decision: "mapped"` with `action`, `resource`, `source`
     (`config` | `classifier` | `defaults`), and `rule` (the winning config rule
     object when `source === "config"`, else `null`).
   - `Unmapped` → `decision: "unmapped"` with `action`/`resource`/`source`/`rule`
     all `null`.
   - Exit 0 for both `mapped` and `unmapped`.

`explain` never calls `/v1/enforce`. It reports the mapping the hook *would* send,
and notes that the live permit/deny then depends on the service.

---

## 5. Result Objects

Each subcommand produces one structured result object. `--json` prints it
verbatim; the text renderer is a view of the same object.

### 5.1 `ValidateResult`

```ts
type ConfigError = {
  ruleIndex: number | null;   // null for top-level errors (version, rules array, JSON parse)
  field: string | null;       // e.g. "action", "inputField", "resource"; null for top-level
  message: string;            // human-readable, specific
};

type ValidateResult = {
  command: "validate";
  configPath: string;
  ok: boolean;
  ruleCount: number;          // number of rules seen (0 if absent/parse-failed)
  errors: ConfigError[];      // empty when ok
  note?: string;              // e.g. "no config file; built-in defaults only"
};
```

Examples:

Valid:
```json
{ "command": "validate", "configPath": ".vinctor/claude-code-hook.json", "ok": true, "ruleCount": 3, "errors": [] }
```

Invalid (all errors collected):
```json
{
  "command": "validate",
  "configPath": ".vinctor/claude-code-hook.json",
  "ok": false,
  "ruleCount": 4,
  "errors": [
    { "ruleIndex": 1, "field": "action", "message": "\"yell\" is not a v1 verb (read|write|execute|deploy|delete|send)" },
    { "ruleIndex": 3, "field": "inputField", "message": "\"bad field\" must match [A-Za-z0-9_]+" }
  ]
}
```

Absent:
```json
{ "command": "validate", "configPath": ".vinctor/claude-code-hook.json", "ok": true, "ruleCount": 0, "errors": [], "note": "no config file; built-in defaults only" }
```

### 5.2 `ExplainResult`

```ts
type ExplainRule = {
  tool: string;
  matchType: "exact" | "prefix" | "glob";
  pattern: string;
  inputField?: string;
  action: string;
  resource: string;
};

type ExplainResult =
  | {
      command: "explain";
      tool: string;
      matchInput: string;                 // the normalized string the pattern is matched against
      decision: "mapped";
      action: string;
      resource: string;
      source: "config" | "classifier" | "defaults";
      rule: ExplainRule | null;           // the winning config rule when source==="config", else null
    }
  | {
      command: "explain";
      tool: string;
      matchInput: string;
      decision: "unmapped";
      action: null; resource: null; source: null; rule: null;
    }
  | {
      command: "explain";
      decision: "parse_error";
      errorCode: "malformed_payload" | "parse_unsafe";
      message: string;
    }
  | {
      command: "explain";
      decision: "config_error";
      configPath: string;
      errors: ConfigError[];
    };
```

Mapped example:
```json
{ "command": "explain", "tool": "Bash", "matchInput": "npm publish --tag beta", "decision": "mapped", "action": "deploy", "resource": "npm/package", "source": "classifier", "rule": null }
```

Unmapped example:
```json
{ "command": "explain", "tool": "WebSearch", "matchInput": "weather", "decision": "unmapped", "action": null, "resource": null, "source": null, "rule": null }
```

### 5.3 `matchInput` disclosure

`matchInput` is the normalized string the pattern matches against (per
`getInputForRule`): the Bash command, the file path, the WebFetch host, the
WebSearch query, or the MCP tool name / input-field value.

This is intentionally shown. These subcommands are an **operator/agent debug
channel run locally**, not the model-facing hook output. The 5 hook-mode
non-disclosure ratchets apply to hook mode only. `explain` never calls the
service, so `grant_ref` and `audit_event_id` do not exist in its result by
construction — there is no field for them. A regression ratchet (§8) asserts no
`grt_`/`evt_` substring ever appears in subcommand output.

---

## 6. Shared Validation Core (`config.ts`)

The validation rules live in one place. `loadConfig` (hook mode) keeps
throwing on the first error; `validate` collects them all. They share a core so
they cannot drift — the same pattern used for `splitMcpToolName`.

```
collectRuleErrors(rule: unknown, index: number): ConfigError[]
  // pure: returns every violation for one rule; never throws.

validateRule(rule: unknown, index: number): Rule
  // existing signature preserved for loadConfig. Internally:
  //   const errs = collectRuleErrors(rule, index);
  //   if (errs.length) throw new InvalidConfigError(errs[0].message);
  //   return <typed rule>;

collectConfigErrors(parsed: unknown): ConfigError[]
  // top-level checks (object, version===1, rules is array) +
  // flatMap(collectRuleErrors) over every rule. Used by validate.

loadConfig(opts): HookConfig
  // UNCHANGED externally: still reads file, parses JSON, throws InvalidConfigError
  //   on the first problem. Internally may call validateRule as today.
```

`loadConfig`'s observable behavior does not change. Its existing tests are the
guard.

---

## 7. Module Layout

```
src/
  cli.ts                 # MODIFY: argv[2] dispatch (validate/explain/hook), --json parse
  commands/
    validate.ts          # NEW: runValidate({ configPath, readFile }) → ValidateResult
    explain.ts           # NEW: runExplain({ eventPath, configPath, env, readFile }) → ExplainResult
    render.ts            # NEW: renderValidateText / renderExplainText (json = JSON.stringify(result))
  config.ts              # MODIFY: collectRuleErrors + collectConfigErrors; loadConfig unchanged
  (parser.ts, mapping.ts reused unchanged)
```

### 7.1 Dependency injection for testability
- `runValidate` / `runExplain` take a `readFile` (and env) so tests run without
  touching the real filesystem beyond fixtures.
- They return result objects; they do not print or call `process.exit`. The CLI
  layer renders and maps result → exit code. This keeps the commands pure and unit
  testable, mirroring `runCli`'s injectable deps.

---

## 8. Test Strategy

| Test file | Covers |
|---|---|
| `test/commands/validate.test.ts` | valid; invalid with multiple collected errors; absent file (ok + note); unreadable; JSON parse failure; env override; ruleCount |
| `test/commands/explain.test.ts` | mapped via config / classifier / defaults; unmapped; parse_error (malformed + unsafe); config_error; matchInput correctness per tool |
| `test/commands/render.test.ts` | text and json renderers produce correct output from the same result object; json is exactly `JSON.stringify(result)` |
| `test/config.test.ts` (extend) | `collectConfigErrors` returns all errors; `loadConfig` still throws on first (unchanged) |
| `test/cli-flags.test.ts` (extend) | dispatch for `validate`/`explain`; `--json`; exit-code mapping |
| `test/no-subcommand-disclosure.test.ts` (NEW ratchet) | no `grt_`/`evt_` substring in any validate/explain output, JSON or text |

Discipline: TDD per task; all 297 existing tests stay green; the 5 hook-mode
ratchets are untouched and still pass.

---

## 9. Documentation Updates

- README: a short note under (or near) the Configuration / Inspecting-output
  section showing `validate` and `explain` usage, framed for agent use.
- `docs/configuration.md`: replace the "no offline validator yet" note in
  "Checking your config" with the real `validate` / `explain` usage.
- `docs/troubleshooting.md`: point `invalid_config` at `validate` for field-level
  detail.
- ROADMAP: mark the `validate`/`explain` and granular-`invalid_config` items done
  (granular detail is delivered through `validate`, not the model-facing reason);
  register the deferred semantic-warnings idea.

---

## 10. Acceptance Criteria

- `validate` reports every schema error in one run, with `ruleIndex`/`field`
  detail, in both text and `--json`. Exit 0 valid, 1 invalid, 2 unreadable.
- `validate` on an absent config exits 0 with the built-ins-only note.
- `explain` shows the mapped `(action, resource)` + `source` for config/classifier/
  defaults wins, `unmapped` where nothing matches, `parse_error` for bad events,
  and `config_error` for a broken config. Exit codes per §3.4.
- `explain` never calls `/v1/enforce`.
- `loadConfig` behavior is unchanged; its tests pass untouched.
- No `grt_`/`evt_` substring appears in any subcommand output (new ratchet).
- Hook mode and its 5 ratchets are untouched. Full suite green.
- README / configuration.md / troubleshooting.md / ROADMAP updated.
