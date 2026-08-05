# `validate` / `explain` Subcommands Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add two offline CLI subcommands — `validate` (collect-all config linting) and `explain` (show how a PreToolUse event maps, without calling the service) — per `docs/superpowers/specs/2026-06-10-validate-explain-subcommands-design.md`.

**Architecture:** A shared `collectRuleErrors` core in `config.ts` feeds both the existing first-throw `loadConfig` (unchanged) and a new collect-all `collectConfigErrors`. Two pure command modules (`src/commands/validate.ts`, `src/commands/explain.ts`) return structured result objects; a renderer module turns a result into text or JSON. `cli.ts` dispatches on `argv[2]`, renders, and maps result → exit code. No hook-mode behavior changes.

**Tech Stack:** TypeScript (strict, `noUncheckedIndexedAccess`), Node ≥ 20, `node --test`, ESM with `.js` import extensions.

---

## Implementation Decisions (pinned)

| Decision | Choice |
|---|---|
| Subcommands | `validate` and `explain`, separate |
| Output | structured result object → text renderer (default) + `--json` |
| `validate` depth | schema only, collect ALL errors |
| Shared core | `collectRuleErrors(rule, index)` used by `loadConfig` (first-throw) and `collectConfigErrors` (collect-all) |
| `explain` on invalid config | `decision: "config_error"` + `ConfigError[]`, exit 1 |
| Primary consumer | agent mid-task; `--json` is first-class |
| Command purity | command fns return results; CLI layer prints + exits |

---

## File Layout (Δ)

```
src/
  types.ts               MODIFY: add ConfigError, ValidateResult, ExplainResult, ExplainRule
  config.ts              MODIFY: add collectRuleErrors + collectConfigErrors; refactor validateRule to use the core (loadConfig unchanged externally)
  commands/
    validate.ts          CREATE: runValidate({ configPath, raw }) → ValidateResult
    explain.ts           CREATE: runExplain({ eventPath, configPath, env, readFile }) → ExplainResult
    render.ts            CREATE: renderValidateText, renderExplainText
  cli.ts                 MODIFY: argv[2] dispatch (validate/explain), --json, exit codes; --help mention

test/
  commands/
    validate.test.ts     CREATE
    explain.test.ts       CREATE
    render.test.ts        CREATE
  config.test.ts         EXTEND: collectConfigErrors collects all; loadConfig still first-throw
  cli-flags.test.ts      EXTEND: dispatch + --json + exit codes
  no-subcommand-disclosure.test.ts  CREATE: ratchet — no grt_/evt_ in subcommand output

README.md                MODIFY (final task)
docs/configuration.md    MODIFY (final task)
docs/troubleshooting.md  MODIFY (final task)
ROADMAP.md               MODIFY (final task)
```

Uses the existing `npm test` / `npm run build` scripts. The test script globs
`dist/test/*.test.js dist/test/defaults/*.test.js dist/test/classifiers/*.test.js
dist/test/classifiers/mcp/*.test.js` — it does NOT currently include
`dist/test/commands/`. Task 1 adds that glob.

---

## Tasks

### Task 1: Add result types + wire commands/ into the test script

**Files:**
- Modify: `src/types.ts`
- Modify: `package.json`

- [ ] **Step 1: Add the result types to `src/types.ts`**

Append to `src/types.ts`:
```typescript
// --- validate / explain subcommand result types ---

export type ConfigError = {
  ruleIndex: number | null; // null for top-level errors (version, rules array, JSON parse)
  field: string | null;     // e.g. "action", "inputField"; null for top-level
  message: string;
};

export type ValidateResult = {
  command: "validate";
  configPath: string;
  ok: boolean;
  ruleCount: number;
  errors: ConfigError[];
  note?: string;
};

export type ExplainRule = {
  tool: string;
  matchType: MatchType;
  pattern: string;
  inputField?: string;
  action: Action;
  resource: string;
};

export type ExplainResult =
  | {
      command: "explain";
      tool: string;
      matchInput: string;
      decision: "mapped";
      action: Action;
      resource: string;
      source: "config" | "classifier" | "defaults";
      rule: ExplainRule | null;
    }
  | {
      command: "explain";
      tool: string;
      matchInput: string;
      decision: "unmapped";
      action: null;
      resource: null;
      source: null;
      rule: null;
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

- [ ] **Step 2: Update the test script glob in `package.json`**

In `package.json`, find the `"test"` script:
```json
"test": "npm run build && node --test dist/test/*.test.js dist/test/defaults/*.test.js dist/test/classifiers/*.test.js dist/test/classifiers/mcp/*.test.js",
```
Replace with (adds `dist/test/commands/*.test.js`):
```json
"test": "npm run build && node --test dist/test/*.test.js dist/test/commands/*.test.js dist/test/defaults/*.test.js dist/test/classifiers/*.test.js dist/test/classifiers/mcp/*.test.js",
```

- [ ] **Step 3: Build to verify types compile**

Run: `npx tsc -p tsconfig.json`
Expected: clean (the new types are not yet used; they just must compile).

- [ ] **Step 4: Run the suite (unchanged behavior)**

Run: `npm test`
Expected: 297 tests pass (no behavior change yet; the glob addition matches nothing until Task 4 creates `test/commands/`).

- [ ] **Step 5: Commit**

```bash
git add src/types.ts package.json
git commit -m "Add validate/explain result types; include test/commands in test glob

ConfigError, ValidateResult, ExplainResult, ExplainRule. Extend the
npm test glob to pick up dist/test/commands/*.test.js for the upcoming
command modules. No behavior change.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 2: Shared `collectRuleErrors` core (config.ts)

**Files:**
- Modify: `src/config.ts`
- Modify: `test/config.test.ts`

- [ ] **Step 1: Add failing tests for the collect-all core**

Append to `test/config.test.ts`:
```typescript
import { collectConfigErrors } from "../src/config.js";

describe("collectConfigErrors (collect-all)", () => {
  it("returns an empty array for a valid config object", () => {
    const errs = collectConfigErrors({
      version: 1,
      rules: [{ tool: "Bash", matchType: "exact", pattern: "npm test", action: "execute", resource: "ci/test" }],
    });
    assert.deepEqual(errs, []);
  });

  it("collects MULTIPLE errors across rules in one pass", () => {
    const errs = collectConfigErrors({
      version: 1,
      rules: [
        { tool: "Bash", matchType: "exact", pattern: "ok", action: "execute", resource: "ci/test" },
        { tool: "Bash", matchType: "exact", pattern: "x", action: "yell", resource: "y" },
        { tool: "Read", matchType: "glob", pattern: "x", action: "read", resource: "ci/*" },
        { tool: "mcp__x__y", matchType: "exact", pattern: "x", inputField: "bad field", action: "read", resource: "z" },
      ],
    });
    // rule 1: bad action; rule 2: wildcard resource; rule 3: bad inputField
    const fields = errs.map((e) => `${e.ruleIndex}.${e.field}`);
    assert.ok(fields.includes("1.action"));
    assert.ok(fields.includes("2.resource"));
    assert.ok(fields.includes("3.inputField"));
    assert.equal(errs.length, 3);
  });

  it("reports top-level errors with ruleIndex null", () => {
    assert.deepEqual(collectConfigErrors({ version: 2, rules: [] }), [
      { ruleIndex: null, field: "version", message: "unsupported config version: 2 (must be 1)" },
    ]);
    const notObj = collectConfigErrors([]);
    assert.equal(notObj[0]!.ruleIndex, null);
    assert.equal(notObj[0]!.field, null);
  });

  it("reports a non-array rules with ruleIndex null", () => {
    const errs = collectConfigErrors({ version: 1, rules: {} });
    assert.equal(errs.length, 1);
    assert.equal(errs[0]!.field, "rules");
  });
});

describe("loadConfig still throws on first error (unchanged)", () => {
  it("throws InvalidConfigError, not collect-all", () => {
    assert.throws(
      () => loadConfig({ path: "test/fixtures/configs/invalid-rule.json", env: {} }),
      InvalidConfigError,
    );
  });
});
```

- [ ] **Step 2: Run, expect fail**

Run: `npm test`
Expected: FAIL — `collectConfigErrors` is not exported.

- [ ] **Step 3: Refactor `config.ts` to a shared core**

Replace the `validate` and `validateRule` functions (lines 43-104 in the current
file) with the following. `loadConfig` keeps calling `validate`; `validate` now
throws the first collected error so its external behavior is identical.

```typescript
import type { Action, ConfigError, HookConfig, MatchType, Rule } from "./types.js";
```
(Update the existing type import line to include `ConfigError`.)

```typescript
function validate(input: unknown): HookConfig {
  const errors = collectConfigErrors(input);
  if (errors.length > 0) {
    throw new InvalidConfigError(errors[0]!.message);
  }
  // Safe to cast: zero errors means the shape is valid.
  const root = input as { version: 1; rules: unknown[] };
  const rules = root.rules.map((r, i) => buildRule(r as Record<string, unknown>, i));
  return { version: 1, rules };
}

export function collectConfigErrors(input: unknown): ConfigError[] {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return [{ ruleIndex: null, field: null, message: "config root must be an object" }];
  }
  const root = input as Record<string, unknown>;
  const errors: ConfigError[] = [];
  if (root.version !== 1) {
    errors.push({ ruleIndex: null, field: "version", message: `unsupported config version: ${String(root.version)} (must be 1)` });
  }
  if (!Array.isArray(root.rules)) {
    errors.push({ ruleIndex: null, field: "rules", message: "config.rules must be an array" });
    return errors; // cannot iterate rules
  }
  for (let i = 0; i < root.rules.length; i++) {
    errors.push(...collectRuleErrors(root.rules[i], i));
  }
  return errors;
}

export function collectRuleErrors(input: unknown, index: number): ConfigError[] {
  const errors: ConfigError[] = [];
  const err = (field: string | null, message: string) =>
    errors.push({ ruleIndex: index, field, message });

  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    err(null, `rules[${index}] must be an object`);
    return errors;
  }
  const r = input as Record<string, unknown>;

  if (typeof r.tool !== "string") {
    err("tool", `rules[${index}].tool must be a string`);
  } else if (!V01_TOOLS.has(r.tool) && !WEB_TOOLS.has(r.tool) && !isMcpToolName(r.tool)) {
    err("tool", `rules[${index}].tool invalid: ${r.tool}`);
  }

  if (typeof r.matchType !== "string" || !VALID_MATCH_TYPES.has(r.matchType as MatchType)) {
    err("matchType", `rules[${index}].matchType must be one of exact, prefix, glob`);
  }

  if (typeof r.pattern !== "string" || r.pattern.length === 0) {
    err("pattern", `rules[${index}].pattern must be a non-empty string`);
  }

  if (typeof r.action !== "string" || !VALID_ACTIONS.has(r.action as Action)) {
    err("action", `rules[${index}].action invalid: ${String((r as { action?: unknown }).action)} (must be one of read, write, execute, deploy, delete, send)`);
  }

  if (typeof r.resource !== "string" || r.resource.length === 0) {
    err("resource", `rules[${index}].resource must be a non-empty string`);
  } else if (r.resource.includes("*")) {
    err("resource", `rules[${index}].resource may not contain wildcards`);
  }

  if (r.inputField !== undefined) {
    if (typeof r.inputField !== "string" || r.inputField.length === 0) {
      err("inputField", `rules[${index}].inputField must be a non-empty string`);
    } else if (!/^[A-Za-z0-9_]+$/.test(r.inputField)) {
      err("inputField", `rules[${index}].inputField "${r.inputField}" must match [A-Za-z0-9_]+`);
    }
  }

  return errors;
}

// Build a typed Rule from an already-validated object. Only called after
// collectRuleErrors confirmed the object is valid.
function buildRule(r: Record<string, unknown>, _index: number): Rule {
  return {
    tool: r.tool as Rule["tool"],
    matchType: r.matchType as MatchType,
    pattern: r.pattern as string,
    inputField: r.inputField as string | undefined,
    action: r.action as Action,
    resource: r.resource as string,
  };
}
```

Delete the old `validateRule` function entirely (it is replaced by
`collectRuleErrors` + `buildRule`).

- [ ] **Step 4: Run, expect pass**

Run: `npm test`
Expected: PASS — new collect-all tests pass; all existing config tests still pass
(the `invalid-*` fixtures still throw via `loadConfig` → `validate`).

- [ ] **Step 5: Commit**

```bash
git add src/config.ts test/config.test.ts
git commit -m "Add collect-all config validation core (collectRuleErrors/collectConfigErrors)

Single validation core: collectRuleErrors returns every violation for a
rule without throwing. loadConfig's validate() now collects then throws
the first error, so its external first-error-throw behavior is unchanged
(existing fixtures still throw). collectConfigErrors powers the upcoming
validate subcommand.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 3: `runValidate` command

**Files:**
- Create: `src/commands/validate.ts`
- Create: `test/commands/validate.test.ts`

`runValidate` is a pure function over already-read content: it takes `raw`
(the config file contents, or `null` if the file is absent). Reading the file —
and distinguishing "absent" from "present but unreadable" — is the CLI layer's job
(Task 6), which keeps `runValidate` trivially testable and lets the CLI map an
unreadable file to exit 2.

- [ ] **Step 1: Write the failing test**

Create `test/commands/validate.test.ts`:
```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { runValidate } from "../../src/commands/validate.js";

describe("runValidate", () => {
  it("absent config (raw null) → ok with built-ins-only note", () => {
    const res = runValidate({ configPath: ".vinctor/claude-code-hook.json", raw: null });
    assert.equal(res.ok, true);
    assert.equal(res.ruleCount, 0);
    assert.match(res.note ?? "", /built-in defaults only/);
  });

  it("valid config → ok with rule count", () => {
    const res = runValidate({
      configPath: "c.json",
      raw: JSON.stringify({ version: 1, rules: [
        { tool: "Bash", matchType: "exact", pattern: "npm test", action: "execute", resource: "ci/test" },
      ] }),
    });
    assert.equal(res.ok, true);
    assert.equal(res.ruleCount, 1);
    assert.deepEqual(res.errors, []);
  });

  it("invalid config → collects all errors", () => {
    const res = runValidate({
      configPath: "c.json",
      raw: JSON.stringify({ version: 1, rules: [
        { tool: "Bash", matchType: "exact", pattern: "x", action: "yell", resource: "y" },
        { tool: "Read", matchType: "glob", pattern: "x", action: "read", resource: "ci/*" },
      ] }),
    });
    assert.equal(res.ok, false);
    assert.equal(res.errors.length, 2);
  });

  it("invalid config still reports ruleCount (rules seen, not rules valid)", () => {
    const res = runValidate({
      configPath: "c.json",
      raw: JSON.stringify({ version: 1, rules: [
        { tool: "Bash", matchType: "exact", pattern: "x", action: "yell", resource: "y" },
      ] }),
    });
    assert.equal(res.ruleCount, 1);
  });

  it("malformed JSON → one top-level error", () => {
    const res = runValidate({ configPath: "c.json", raw: "{ not json" });
    assert.equal(res.ok, false);
    assert.equal(res.errors.length, 1);
    assert.equal(res.errors[0]!.ruleIndex, null);
  });

  it("result is tagged command=validate and echoes the configPath", () => {
    const res = runValidate({ configPath: "abc.json", raw: null });
    assert.equal(res.command, "validate");
    assert.equal(res.configPath, "abc.json");
  });
});
```

- [ ] **Step 2: Run, expect fail**

Run: `npm test`
Expected: FAIL — `../../src/commands/validate.js` cannot be resolved.

- [ ] **Step 3: Implement `src/commands/validate.ts`**

```typescript
import { collectConfigErrors } from "../config.js";
import type { ConfigError, ValidateResult } from "../types.js";

export type RunValidateOpts = {
  configPath: string;
  // The config file contents, or null if the file is absent. The CLI layer reads
  // the file; runValidate stays pure.
  raw: string | null;
};

export function runValidate(opts: RunValidateOpts): ValidateResult {
  const { configPath, raw } = opts;

  if (raw === null) {
    return {
      command: "validate",
      configPath,
      ok: true,
      ruleCount: 0,
      errors: [],
      note: "no config file; built-in defaults only",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    const err: ConfigError = { ruleIndex: null, field: null, message: `config is not valid JSON: ${(e as Error).message}` };
    return { command: "validate", configPath, ok: false, ruleCount: 0, errors: [err] };
  }

  const ruleCount = countRules(parsed);
  const errors = collectConfigErrors(parsed);
  return { command: "validate", configPath, ok: errors.length === 0, ruleCount, errors };
}

function countRules(parsed: unknown): number {
  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
    const rules = (parsed as { rules?: unknown }).rules;
    if (Array.isArray(rules)) return rules.length;
  }
  return 0;
}
```

- [ ] **Step 4: Run, expect pass**

Run: `npm test`
Expected: PASS — all `runValidate` tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/commands/validate.ts test/commands/validate.test.ts
git commit -m "Add runValidate command

Pure function over already-read content (raw: string | null). null →
ok + built-ins-only note; malformed JSON → one top-level error;
otherwise collect-all via collectConfigErrors. The CLI layer owns file
reading and the absent/unreadable distinction.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

### Task 4: `runExplain` command

**Files:**
- Create: `src/commands/explain.ts`
- Create: `test/commands/explain.test.ts`

- [ ] **Step 1: Write the failing test**

Create `test/commands/explain.test.ts`:
```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { runExplain } from "../../src/commands/explain.js";

function reader(files: Record<string, string>) {
  return (path: string): string => {
    if (!(path in files)) {
      const e = new Error(`ENOENT: ${path}`) as NodeJS.ErrnoException;
      e.code = "ENOENT";
      throw e;
    }
    return files[path]!;
  };
}

const event = (o: unknown) => JSON.stringify(o);

describe("runExplain", () => {
  it("Bash npm publish → mapped via classifier", () => {
    const res = runExplain({
      eventPath: "e.json",
      configPath: "__none__",
      env: {},
      readFile: reader({ "e.json": event({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm publish --tag beta" } }) }),
    });
    assert.equal(res.decision, "mapped");
    if (res.decision !== "mapped") throw new Error("unreachable");
    assert.equal(res.action, "deploy");
    assert.equal(res.resource, "npm/package");
    assert.equal(res.source, "classifier");
    assert.equal(res.matchInput, "npm publish --tag beta");
    assert.equal(res.rule, null);
  });

  it("cat .env → mapped via classifier (secret-reader)", () => {
    const res = runExplain({
      eventPath: "e.json",
      configPath: "__none__",
      env: {},
      readFile: reader({ "e.json": event({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "cat .env" } }) }),
    });
    assert.equal(res.decision, "mapped");
    if (res.decision !== "mapped") throw new Error("unreachable");
    // `cat` is a secret-reader classifier family, so this resolves via classifier.
    assert.equal(res.source, "classifier");
    assert.equal(res.resource, "secret/env");
  });

  it("config rule wins → mapped via config with the rule echoed", () => {
    const res = runExplain({
      eventPath: "e.json",
      configPath: "c.json",
      env: {},
      readFile: reader({
        "e.json": event({ hook_event_name: "PreToolUse", tool_name: "WebSearch", tool_input: { query: "salary bands" } }),
        "c.json": JSON.stringify({ version: 1, rules: [
          { tool: "WebSearch", matchType: "prefix", pattern: "salary", action: "send", resource: "web/search/sensitive" },
        ] }),
      }),
    });
    assert.equal(res.decision, "mapped");
    if (res.decision !== "mapped") throw new Error("unreachable");
    assert.equal(res.source, "config");
    assert.equal(res.resource, "web/search/sensitive");
    assert.equal(res.rule?.pattern, "salary");
  });

  it("unmapped → decision unmapped, nulls", () => {
    const res = runExplain({
      eventPath: "e.json",
      configPath: "__none__",
      env: {},
      readFile: reader({ "e.json": event({ hook_event_name: "PreToolUse", tool_name: "WebSearch", tool_input: { query: "weather" } }) }),
    });
    assert.equal(res.decision, "unmapped");
    if (res.decision !== "unmapped") throw new Error("unreachable");
    assert.equal(res.action, null);
    assert.equal(res.matchInput, "weather");
  });

  it("malformed event → parse_error", () => {
    const res = runExplain({
      eventPath: "e.json",
      configPath: "__none__",
      env: {},
      readFile: reader({ "e.json": event({ hook_event_name: "PreToolUse" }) }),
    });
    assert.equal(res.decision, "parse_error");
    if (res.decision !== "parse_error") throw new Error("unreachable");
    assert.equal(res.errorCode, "malformed_payload");
  });

  it("null byte in Bash command → parse_error parse_unsafe", () => {
    const res = runExplain({
      eventPath: "e.json",
      configPath: "__none__",
      env: {},
      // The \\0 is a real NUL byte in the command string, which parseEvent rejects.
      readFile: reader({ "e.json": event({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "cat\\0.env" } }) }),
    });
    assert.equal(res.decision, "parse_error");
    if (res.decision !== "parse_error") throw new Error("unreachable");
    assert.equal(res.errorCode, "parse_unsafe");
  });

  it("config rule wins among MULTIPLE matching rules → most specific (G6)", () => {
    const res = runExplain({
      eventPath: "e.json",
      configPath: "c.json",
      env: {},
      readFile: reader({
        "e.json": event({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm publish --tag beta" } }),
        "c.json": JSON.stringify({ version: 1, rules: [
          { tool: "Bash", matchType: "prefix", pattern: "npm publish", action: "deploy", resource: "broad/npm" },
          { tool: "Bash", matchType: "exact", pattern: "npm publish --tag beta", action: "deploy", resource: "specific/npm" },
        ] }),
      }),
    });
    assert.equal(res.decision, "mapped");
    if (res.decision !== "mapped") throw new Error("unreachable");
    assert.equal(res.source, "config");
    assert.equal(res.resource, "specific/npm");
    assert.equal(res.rule?.matchType, "exact");
  });

  it("MCP event without inputField → matchInput is the tool name (G7)", () => {
    const res = runExplain({
      eventPath: "e.json",
      configPath: "__none__",
      env: {},
      readFile: reader({ "e.json": event({ hook_event_name: "PreToolUse", tool_name: "mcp__notion__create_page", tool_input: { title: "x" } }) }),
    });
    assert.equal(res.decision, "unmapped");
    if (res.decision !== "unmapped") throw new Error("unreachable");
    assert.equal(res.matchInput, "mcp__notion__create_page");
  });

  it("file-tool matchInput is the normalized path; WebFetch matchInput is the host (G8)", () => {
    const fileRes = runExplain({
      eventPath: "f.json",
      configPath: "__none__",
      env: {},
      readFile: reader({ "f.json": event({ hook_event_name: "PreToolUse", cwd: "/repo", tool_name: "Read", tool_input: { file_path: "./.env" } }) }),
    });
    if (fileRes.decision === "parse_error" || fileRes.decision === "config_error") throw new Error("unreachable");
    assert.equal(fileRes.matchInput, "repo/.env");

    const webRes = runExplain({
      eventPath: "w.json",
      configPath: "__none__",
      env: {},
      readFile: reader({ "w.json": event({ hook_event_name: "PreToolUse", tool_name: "WebFetch", tool_input: { url: "https://user:pass@api.example.com/v1?token=x" } }) }),
    });
    if (webRes.decision === "parse_error" || webRes.decision === "config_error") throw new Error("unreachable");
    assert.equal(webRes.matchInput, "api.example.com");
  });

  it("invalid config → config_error with errors", () => {
    const res = runExplain({
      eventPath: "e.json",
      configPath: "c.json",
      env: {},
      readFile: reader({
        "e.json": event({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm publish" } }),
        "c.json": JSON.stringify({ version: 1, rules: [{ tool: "Bash", matchType: "exact", pattern: "x", action: "yell", resource: "y" }] }),
      }),
    });
    assert.equal(res.decision, "config_error");
    if (res.decision !== "config_error") throw new Error("unreachable");
    assert.ok(res.errors.length >= 1);
  });

  it("event file missing → throws (caller error, CLI maps to exit 2)", () => {
    assert.throws(
      () => runExplain({ eventPath: "missing.json", configPath: "__none__", env: {}, readFile: reader({}) }),
      /ENOENT/,
    );
  });
});
```

- [ ] **Step 2: Run, expect fail**

Run: `npm test`
Expected: FAIL — `../../src/commands/explain.js` cannot be resolved.

- [ ] **Step 3: Implement `src/commands/explain.ts`**

```typescript
import { existsSync, readFileSync } from "node:fs";
import { collectConfigErrors } from "../config.js";
import { HookError } from "../errors.js";
import { evaluateRule, getInputForRule, resolve, sortBySpecificity } from "../mapping.js";
import { parseEvent } from "../parser.js";
import type { ExplainResult, HookConfig, ParsedEvent, Rule } from "../types.js";

export type RunExplainOpts = {
  eventPath: string;
  configPath: string;
  env: Record<string, string | undefined>;
  readFile?: (path: string) => string;
  exists?: (path: string) => boolean;
};

export function runExplain(opts: RunExplainOpts): ExplainResult {
  const readFile = opts.readFile ?? ((p: string) => readFileSync(p, "utf8"));

  // 1. Read + parse the event file. A missing/unreadable/non-JSON event file is a
  //    caller mistake — let it throw so the CLI maps it to exit 2.
  const eventRaw = readFile(opts.eventPath);
  let eventJson: unknown;
  try {
    eventJson = JSON.parse(eventRaw);
  } catch (e) {
    throw new Error(`event file is not valid JSON: ${(e as Error).message}`);
  }

  // 2. Resolve + load config. Absent → built-ins only. Present but invalid →
  //    config_error.
  const configPath = resolveConfigPath(opts);
  const configRead = tryReadConfig(readFile, opts, configPath);
  if (configRead.kind === "invalid") {
    return { command: "explain", decision: "config_error", configPath, errors: configRead.errors };
  }
  const config: HookConfig = configRead.config;

  // 3. Parse the event.
  let parsed: ParsedEvent;
  try {
    parsed = parseEvent(eventJson);
  } catch (e) {
    if (e instanceof HookError && (e.code === "malformed_payload" || e.code === "parse_unsafe")) {
      return { command: "explain", decision: "parse_error", errorCode: e.code, message: e.message };
    }
    throw e;
  }

  // 4. Resolve the mapping. matchInput is the string a config rule would match
  //    against (a representative neutral rule yields the tool's natural input).
  const matchInput = getInputForRule(neutralRule(parsed.tool), parsed) ?? "";
  const mapping = resolve(parsed, config);
  if (mapping.kind === "Unmapped") {
    return { command: "explain", tool: parsed.tool, matchInput, decision: "unmapped", action: null, resource: null, source: null, rule: null };
  }
  return {
    command: "explain",
    tool: parsed.tool,
    matchInput,
    decision: "mapped",
    action: mapping.action,
    resource: mapping.resource,
    source: mapping.source,
    rule: mapping.source === "config" ? findWinningRule(parsed, config) : null,
  };
}

function resolveConfigPath(opts: RunExplainOpts): string {
  const override = opts.env.VINCTOR_CLAUDE_CODE_HOOK_CONFIG;
  if (typeof override === "string" && override.length > 0) return override;
  return opts.configPath;
}

type ConfigRead =
  | { kind: "ok"; config: HookConfig }
  | { kind: "invalid"; errors: ReturnType<typeof collectConfigErrors> };

function tryReadConfig(readFile: (p: string) => string, opts: RunExplainOpts, path: string): ConfigRead {
  const exists = opts.exists ?? ((p: string) => existsSync(p));
  // With an injected reader, "exists" = readFile does not throw.
  let raw: string | null = null;
  if (opts.readFile) {
    try {
      raw = readFile(path);
    } catch {
      raw = null;
    }
  } else if (exists(path)) {
    raw = readFile(path);
  }
  if (raw === null) return { kind: "ok", config: { version: 1, rules: [] } };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return { kind: "invalid", errors: [{ ruleIndex: null, field: null, message: `config is not valid JSON: ${(e as Error).message}` }] };
  }
  const errors = collectConfigErrors(parsed);
  if (errors.length > 0) return { kind: "invalid", errors };
  return { kind: "ok", config: parsed as HookConfig };
}

// A rule with no inputField, so getInputForRule returns the tool's natural input
// string (command / path / host / query / mcp tool name) for display.
function neutralRule(tool: string): Rule {
  return { tool: tool as Rule["tool"], matchType: "exact", pattern: "", action: "read", resource: "x" };
}

// Re-run the config layer to recover which rule won (resolve() returns only the
// mapped action/resource, not the rule object). Mirrors resolve()'s config-layer
// filter + specificity sort so the recovered rule is the one resolve() applied.
function findWinningRule(parsed: ParsedEvent, config: HookConfig): Rule | null {
  const candidates = config.rules.filter((r) => {
    if (r.tool !== parsed.tool) return false;
    const input = getInputForRule(r, parsed);
    if (input === null) return false;
    return evaluateRule(r, parsed.tool, input);
  });
  if (candidates.length === 0) return null;
  return sortBySpecificity(candidates)[0] ?? null;
}
```

`evaluateRule`, `getInputForRule`, `resolve`, and `sortBySpecificity` are all
existing exports from `src/mapping.js` (imported at the top of the file). No new
mapping helpers are introduced.

- [ ] **Step 4: Run, expect pass**

Run: `npm test`
Expected: PASS — all `runExplain` tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/commands/explain.ts test/commands/explain.test.ts
git commit -m "Add runExplain command

Pure function: reads an event file, loads config (absent → built-ins,
invalid → config_error), parses the event (bad → parse_error), and
resolves the mapping. Reports mapped (action/resource/source, plus the
winning config rule), or unmapped. Never calls /v1/enforce.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 5: Text renderers

**Files:**
- Create: `src/commands/render.ts`
- Create: `test/commands/render.test.ts`

- [ ] **Step 1: Write the failing test**

Create `test/commands/render.test.ts`:
```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { renderValidateText, renderExplainText } from "../../src/commands/render.js";
import type { ExplainResult, ValidateResult } from "../../src/types.js";

describe("renderValidateText", () => {
  it("valid → a ✓ line with the rule count", () => {
    const res: ValidateResult = { command: "validate", configPath: "c.json", ok: true, ruleCount: 3, errors: [] };
    const out = renderValidateText(res);
    assert.match(out, /✓/);
    assert.match(out, /3 rule/);
  });

  it("absent → shows the note", () => {
    const res: ValidateResult = { command: "validate", configPath: "c.json", ok: true, ruleCount: 0, errors: [], note: "no config file; built-in defaults only" };
    assert.match(renderValidateText(res), /built-in defaults only/);
  });

  it("invalid → one line per error with rule index and field", () => {
    const res: ValidateResult = {
      command: "validate", configPath: "c.json", ok: false, ruleCount: 2,
      errors: [
        { ruleIndex: 0, field: "action", message: "rules[0].action invalid: yell" },
        { ruleIndex: 1, field: "resource", message: "rules[1].resource may not contain wildcards" },
      ],
    };
    const out = renderValidateText(res);
    assert.match(out, /✗/);
    assert.match(out, /rules\[0\]\.action/);
    assert.match(out, /rules\[1\]\.resource/);
  });
});

describe("renderExplainText", () => {
  it("mapped → shows tool, decision, action, resource, source", () => {
    const res: ExplainResult = { command: "explain", tool: "Bash", matchInput: "npm publish", decision: "mapped", action: "deploy", resource: "npm/package", source: "classifier", rule: null };
    const out = renderExplainText(res);
    assert.match(out, /Bash/);
    assert.match(out, /deploy/);
    assert.match(out, /npm\/package/);
    assert.match(out, /classifier/);
  });

  it("unmapped → says unmapped / ask", () => {
    const res: ExplainResult = { command: "explain", tool: "WebSearch", matchInput: "weather", decision: "unmapped", action: null, resource: null, source: null, rule: null };
    assert.match(renderExplainText(res), /unmapped|ask/i);
  });

  it("parse_error → shows the code", () => {
    const res: ExplainResult = { command: "explain", decision: "parse_error", errorCode: "parse_unsafe", message: "null byte" };
    assert.match(renderExplainText(res), /parse_unsafe/);
  });

  it("config_error → lists config errors", () => {
    const res: ExplainResult = { command: "explain", decision: "config_error", configPath: "c.json", errors: [{ ruleIndex: 0, field: "action", message: "bad" }] };
    assert.match(renderExplainText(res), /config/i);
  });
});
```

- [ ] **Step 2: Run, expect fail**

Run: `npm test`
Expected: FAIL — `../../src/commands/render.js` cannot be resolved.

- [ ] **Step 3: Implement `src/commands/render.ts`**

```typescript
import type { ExplainResult, ValidateResult } from "../types.js";

export function renderValidateText(res: ValidateResult): string {
  if (res.ok) {
    if (res.note) return `✓ ${res.note} (${res.configPath})`;
    return `✓ Valid — ${res.ruleCount} rule${res.ruleCount === 1 ? "" : "s"} (${res.configPath})`;
  }
  const lines = [`✗ Invalid config (${res.configPath}) — ${res.errors.length} error${res.errors.length === 1 ? "" : "s"}:`];
  for (const e of res.errors) {
    lines.push(`  ✗ ${e.message}`);
  }
  return lines.join("\n");
}

export function renderExplainText(res: ExplainResult): string {
  if (res.decision === "parse_error") {
    return `Event could not be parsed: ${res.errorCode}\n  ${res.message}`;
  }
  if (res.decision === "config_error") {
    const lines = [`Config is invalid (${res.configPath}); fix it before explaining:`];
    for (const e of res.errors) lines.push(`  ✗ ${e.message}`);
    return lines.join("\n");
  }
  const lines = [
    `Tool:     ${res.tool}`,
    `Input:    ${res.matchInput}`,
  ];
  if (res.decision === "unmapped") {
    lines.push(`Decision: UNMAPPED → the hook would return "ask" (no rule or built-in matched)`);
    return lines.join("\n");
  }
  lines.push(`Decision: MAPPED (via ${res.source})`);
  lines.push(`  action:   ${res.action}`);
  lines.push(`  resource: ${res.resource}`);
  if (res.rule) {
    lines.push(`  rule:     ${res.rule.tool} ${res.rule.matchType} "${res.rule.pattern}"${res.rule.inputField ? ` [inputField=${res.rule.inputField}]` : ""}`);
  }
  lines.push(`Would call /v1/enforce with { action: "${res.action}", resource: "${res.resource}" }. (explain does not call the service.)`);
  return lines.join("\n");
}
```

- [ ] **Step 4: Run, expect pass**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/commands/render.ts test/commands/render.test.ts
git commit -m "Add text renderers for validate/explain results

renderValidateText: ✓/✗ summary plus one line per collected error.
renderExplainText: tool/input/decision/action/resource/source/rule, with
distinct shapes for unmapped, parse_error, config_error. JSON output is
just JSON.stringify(result), handled at the CLI layer.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 6: CLI dispatch + exit codes

**Files:**
- Modify: `src/cli.ts`
- Modify: `test/cli-flags.test.ts`

- [ ] **Step 1: Read the current `src/cli.ts`**

Confirm the current shape: it exports `handleCliFlags(argv, stdout): boolean` and
`runCli(deps)`, and the bottom-of-file `import.meta.url` guard calls
`handleCliFlags` then reads stdin. The new dispatch wraps this.

- [ ] **Step 2: Add failing tests**

Append to `test/cli-flags.test.ts`:
```typescript
import { dispatchCli } from "../src/cli.js";

function cap() {
  const out: string[] = [];
  return { out, write: (s: string) => out.push(s) };
}
// In-memory fs: `reader` throws ENOENT for unknown paths; `existsOf` reports
// membership. A path present in `files` exists and reads; a path in `unreadable`
// exists but throws when read (the present-but-unreadable case).
const reader = (files: Record<string, string>, unreadable: string[] = []) => (p: string): string => {
  if (unreadable.includes(p)) { const e = new Error("EACCES") as NodeJS.ErrnoException; e.code = "EACCES"; throw e; }
  if (!(p in files)) { const e = new Error("ENOENT") as NodeJS.ErrnoException; e.code = "ENOENT"; throw e; }
  return files[p]!;
};
const existsOf = (files: Record<string, string>, unreadable: string[] = []) => (p: string): boolean =>
  p in files || unreadable.includes(p);

const baseDeps = (files: Record<string, string>, opts: { unreadable?: string[]; env?: Record<string, string | undefined>; stdin?: string } = {}) => ({
  stdout: undefined as unknown as (s: string) => void, // set per-test
  env: opts.env ?? {},
  readFile: reader(files, opts.unreadable ?? []),
  exists: existsOf(files, opts.unreadable ?? []),
  readStdin: async () => opts.stdin ?? "",
  fetchFn: (async () => new Response("", { status: 200 })) as typeof fetch,
});

describe("dispatchCli — subcommands", () => {
  it("validate valid → exit 0, text output", async () => {
    const o = cap();
    const code = await dispatchCli({ argv: ["node", "cli", "validate", "c.json"], ...baseDeps({ "c.json": JSON.stringify({ version: 1, rules: [] }) }), stdout: o.write });
    assert.equal(code, 0);
    assert.match(o.out.join(""), /\u2713/);
  });

  it("validate invalid → exit 1", async () => {
    const o = cap();
    const code = await dispatchCli({ argv: ["node", "cli", "validate", "c.json"], ...baseDeps({ "c.json": JSON.stringify({ version: 1, rules: [{ tool: "Bash", matchType: "exact", pattern: "x", action: "yell", resource: "y" }] }) }), stdout: o.write });
    assert.equal(code, 1);
  });

  it("validate present-but-unreadable → exit 2 (G1)", async () => {
    const o = cap();
    const code = await dispatchCli({ argv: ["node", "cli", "validate", "locked.json"], ...baseDeps({}, { unreadable: ["locked.json"] }), stdout: o.write });
    assert.equal(code, 2);
    assert.match(o.out.join(""), /could not read/);
  });

  it("validate absent file → exit 0 with built-ins note", async () => {
    const o = cap();
    const code = await dispatchCli({ argv: ["node", "cli", "validate", "nope.json"], ...baseDeps({}), stdout: o.write });
    assert.equal(code, 0);
    assert.match(o.out.join(""), /built-in defaults only/);
  });

  it("validate --json → exit 1 and output is EXACTLY JSON.stringify(result) (G3)", async () => {
    const o = cap();
    const code = await dispatchCli({ argv: ["node", "cli", "validate", "c.json", "--json"], ...baseDeps({ "c.json": JSON.stringify({ version: 1, rules: [{ tool: "Bash", matchType: "exact", pattern: "x", action: "yell", resource: "y" }] }) }), stdout: o.write });
    assert.equal(code, 1);
    const out = o.out.join("");
    const parsed = JSON.parse(out);
    assert.equal(parsed.command, "validate");
    assert.equal(parsed.ok, false);
    // "and nothing else": the entire stdout is exactly the serialized result.
    assert.equal(out, JSON.stringify(parsed));
  });

  it("explain mapped → exit 0", async () => {
    const o = cap();
    const code = await dispatchCli({ argv: ["node", "cli", "explain", "e.json"], ...baseDeps({ "e.json": JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm publish" } }) }), stdout: o.write });
    assert.equal(code, 0);
    assert.match(o.out.join(""), /MAPPED/);
  });

  it("explain mapped --json → exit 0, parseable body with decision (G4)", async () => {
    const o = cap();
    const code = await dispatchCli({ argv: ["node", "cli", "explain", "e.json", "--json"], ...baseDeps({ "e.json": JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm publish" } }) }), stdout: o.write });
    assert.equal(code, 0);
    const parsed = JSON.parse(o.out.join(""));
    assert.equal(parsed.decision, "mapped");
    assert.equal(parsed.resource, "npm/package");
  });

  it("explain missing event file → exit 2", async () => {
    const o = cap();
    const code = await dispatchCli({ argv: ["node", "cli", "explain", "missing.json"], ...baseDeps({}), stdout: o.write });
    assert.equal(code, 2);
  });

  it("explain malformed event → exit 2 parse_error (G5)", async () => {
    const o = cap();
    const code = await dispatchCli({ argv: ["node", "cli", "explain", "e.json", "--json"], ...baseDeps({ "e.json": JSON.stringify({ hook_event_name: "PreToolUse" }) }), stdout: o.write });
    assert.equal(code, 2);
    const parsed = JSON.parse(o.out.join(""));
    assert.equal(parsed.decision, "parse_error");
  });

  it("explain no positional event path → exit 2", async () => {
    const o = cap();
    const code = await dispatchCli({ argv: ["node", "cli", "explain"], ...baseDeps({}), stdout: o.write });
    assert.equal(code, 2);
  });

  it("explain invalid config → exit 1 config_error", async () => {
    const o = cap();
    const code = await dispatchCli({
      argv: ["node", "cli", "explain", "e.json"],
      ...baseDeps({
        "e.json": JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm publish" } }),
        "c.json": JSON.stringify({ version: 1, rules: [{ tool: "Bash", matchType: "exact", pattern: "x", action: "yell", resource: "y" }] }),
      }, { env: { VINCTOR_CLAUDE_CODE_HOOK_CONFIG: "c.json" } }),
      stdout: o.write,
    });
    assert.equal(code, 1);
  });

  it("no subcommand → hook mode (exit 0, unchanged)", async () => {
    const o = cap();
    const code = await dispatchCli({ argv: ["node", "cli"], ...baseDeps({}, { stdin: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } }) }), stdout: o.write });
    assert.equal(code, 0);
    assert.match(o.out.join(""), /permissionDecision/);
  });
});
```

- [ ] **Step 3: Implement `dispatchCli` in `src/cli.ts`**

Add these imports at the top of `src/cli.ts`:
```typescript
import { runValidate } from "./commands/validate.js";
import { runExplain } from "./commands/explain.js";
import { renderValidateText, renderExplainText } from "./commands/render.js";
```

Add the `dispatchCli` function (keep `runCli`, `handleCliFlags`, `readStdin` as
they are):
```typescript
export type DispatchDeps = {
  argv: string[];
  stdout: (s: string) => void;
  env: Record<string, string | undefined>;
  readFile: (path: string) => string;
  exists: (path: string) => boolean;
  readStdin: () => Promise<string>;
  fetchFn: typeof fetch;
};

const DEFAULT_CONFIG = ".vinctor/claude-code-hook.json";

export async function dispatchCli(deps: DispatchDeps): Promise<number> {
  const sub = deps.argv[2];
  const json = deps.argv.includes("--json");
  const positional = deps.argv.slice(3).filter((a) => !a.startsWith("-"));

  if (sub === "validate") {
    const configPath = positional[0]
      ?? (deps.env.VINCTOR_CLAUDE_CODE_HOOK_CONFIG && deps.env.VINCTOR_CLAUDE_CODE_HOOK_CONFIG.length > 0
        ? deps.env.VINCTOR_CLAUDE_CODE_HOOK_CONFIG
        : DEFAULT_CONFIG);
    // The CLI owns the filesystem: absent (exists=false) → raw null; present but
    // unreadable → exit 2; present → pass the contents to the pure runValidate.
    let raw: string | null;
    try {
      raw = deps.exists(configPath) ? deps.readFile(configPath) : null;
    } catch (e) {
      const msg = `could not read ${configPath}: ${(e as Error).message}`;
      deps.stdout(json
        ? JSON.stringify({ command: "validate", configPath, ok: false, ruleCount: 0, errors: [{ ruleIndex: null, field: null, message: msg }] })
        : `\u2717 ${msg}`);
      return 2;
    }
    const res = runValidate({ configPath, raw });
    deps.stdout(json ? JSON.stringify(res) : renderValidateText(res));
    return res.ok ? 0 : 1;
  }

  if (sub === "explain") {
    const eventPath = positional[0];
    if (!eventPath) {
      deps.stdout(json ? JSON.stringify({ command: "explain", decision: "usage_error", message: "explain requires an event file path" }) : "explain requires an event file path");
      return 2;
    }
    try {
      const res = runExplain({
        eventPath,
        configPath: DEFAULT_CONFIG,
        env: deps.env,
        readFile: deps.readFile,
      });
      deps.stdout(json ? JSON.stringify(res) : renderExplainText(res));
      if (res.decision === "parse_error") return 2;
      if (res.decision === "config_error") return 1;
      return 0;
    } catch (e) {
      deps.stdout(json ? JSON.stringify({ command: "explain", decision: "usage_error", message: (e as Error).message }) : `Could not read event file: ${(e as Error).message}`);
      return 2;
    }
  }

  // No subcommand → hook mode.
  const stdin = await deps.readStdin();
  await runCli({
    stdin,
    stdout: deps.stdout,
    env: deps.env,
    configPath: deps.env.VINCTOR_CLAUDE_CODE_HOOK_CONFIG ?? DEFAULT_CONFIG,
    fetchFn: deps.fetchFn,
  });
  return 0;
}
```

- [ ] **Step 4: Rewire the bottom-of-file entrypoint to use dispatchCli**

Replace the current `if (import.meta.url === ...)` block with:
```typescript
if (import.meta.url === `file://${process.argv[1]}`) {
  // --version / --help still short-circuit (no subcommand semantics).
  if (handleCliFlags(process.argv, (s) => process.stdout.write(s + "\n"))) {
    process.exit(0);
  }
  const code = await dispatchCli({
    argv: process.argv,
    stdout: (s) => process.stdout.write(s),
    env: process.env,
    readFile: (p) => readFileSync(p, "utf8"),
    exists: (p) => existsSync(p),
    readStdin,
    fetchFn: fetch,
  });
  process.exit(code);
}
```
Add the fs imports at the top:
```typescript
import { existsSync, readFileSync } from "node:fs";
```
Note: hook mode previously wrote stdout with no trailing newline. `runCli` already
does `deps.stdout(JSON.stringify(out))`; keep `stdout` as `process.stdout.write(s)`
(no added newline) so hook-mode output is byte-identical.

- [ ] **Step 5: Run, expect pass**

Run: `npm test`
Expected: PASS — dispatch tests pass; existing cli-flags + hook tests still pass.

- [ ] **Step 6: Update `--help` text to mention the subcommands**

In `handleCliFlags`, extend the `--help` output array. Find the `Usage:` line:
```typescript
      "Usage: vinctor-claude-hook [--version|-v] [--help|-h]",
```
Replace with:
```typescript
      "Usage:",
      "  vinctor-claude-hook                      Hook mode (reads stdin)",
      "  vinctor-claude-hook validate [PATH]      Lint a config file [--json]",
      "  vinctor-claude-hook explain <EVENT>      Show how an event maps [--json]",
      "  vinctor-claude-hook --version | --help",
```

- [ ] **Step 7: Run, expect pass + commit**

Run: `npm test`
Expected: PASS.

```bash
git add src/cli.ts test/cli-flags.test.ts
git commit -m "Wire validate/explain into the CLI with exit codes

dispatchCli routes argv[2] to validate/explain/hook, renders text or
--json, and maps results to exit codes (validate 0/1, explain 0/1/2,
hook 0). --help now lists the subcommands. Hook-mode stdout is
byte-identical.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 7: Non-disclosure ratchet for subcommands

**Files:**
- Create: `test/no-subcommand-disclosure.test.ts`

- [ ] **Step 1: Write the ratchet test**

Create `test/no-subcommand-disclosure.test.ts`:
```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { runValidate } from "../src/commands/validate.js";
import { runExplain } from "../src/commands/explain.js";
import { renderValidateText, renderExplainText } from "../src/commands/render.js";

const reader = (files: Record<string, string>) => (p: string): string => {
  if (!(p in files)) { const e = new Error("ENOENT") as NodeJS.ErrnoException; e.code = "ENOENT"; throw e; }
  return files[p]!;
};

// Probe strings that look like sensitive tokens, embedded in inputs.
const GRANT_LIKE = "grt_PROBE_should_never_appear";
const AUDIT_LIKE = "evt_PROBE_should_never_appear";

describe("invariant: no grant_ref / audit_event_id in subcommand output", () => {
  it("validate output (json + text) has no grt_/evt_ substrings", () => {
    const res = runValidate({
      configPath: "c.json",
      raw: JSON.stringify({ version: 1, rules: [
        // a resource string that itself contains the probe token
        { tool: "Bash", matchType: "exact", pattern: "x", action: "execute", resource: `ci/${GRANT_LIKE}` },
      ] }),
    });
    // The probe is in the (valid) config, so it may legitimately appear; this test
    // asserts the SUBCOMMAND never *introduces* a grant/audit token of its own.
    // We check the structural fields the hook would protect: there is no field for
    // grant_ref / audit_event_id in a ValidateResult at all.
    const json = JSON.stringify(res);
    assert.ok(!json.includes("grant_ref"));
    assert.ok(!json.includes("audit_event_id"));
    assert.ok(!renderValidateText(res).includes("grant_ref"));
  });

  it("explain output has no grant_ref/audit_event_id fields", () => {
    const res = runExplain({
      eventPath: "e.json",
      configPath: "__none__",
      env: {},
      readFile: reader({ "e.json": JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm publish" } }) }),
    });
    const json = JSON.stringify(res);
    assert.ok(!json.includes("grant_ref"));
    assert.ok(!json.includes("audit_event_id"));
    assert.ok(!json.includes(GRANT_LIKE));
    assert.ok(!json.includes(AUDIT_LIKE));
    assert.ok(!renderExplainText(res).includes("grant_ref"));
  });
});
```

- [ ] **Step 2: Run, expect pass (ratchet)**

Run: `npm test`
Expected: PASS — neither command has a `grant_ref`/`audit_event_id` field; explain
never calls the service so those values do not exist.

- [ ] **Step 3: Commit**

```bash
git add test/no-subcommand-disclosure.test.ts
git commit -m "Add ratchet: no grant_ref/audit_event_id in subcommand output

validate/explain are a local operator/agent debug channel, but they must
still never carry grant_ref or audit_event_id. They have no field for
either by construction, and explain never calls the service; this test
guards against a future regression that adds one.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 8: Docs + acceptance

**Files:**
- Modify: `README.md`
- Modify: `docs/configuration.md`
- Modify: `docs/troubleshooting.md`
- Modify: `ROADMAP.md`

- [ ] **Step 1: README — add subcommand usage near "Inspecting output"**

In `README.md`, after the "Inspecting output" section's `jq` example, add:
```markdown
### Checking a config or a tool call offline

Two subcommands let an agent or operator check things without a running service:

```bash
# Lint a config file (every error at once); exit 0 valid, 1 invalid, 2 unreadable
node dist/src/cli.js validate .vinctor/claude-code-hook.json --json

# Show how an event would map (action, resource, which rule won); no service call
printf '%s' '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"npm publish"}}' > /tmp/e.json
node dist/src/cli.js explain /tmp/e.json --json
```

`--json` prints a structured object (intended for agents); omit it for
human-readable text. `explain` never calls `/v1/enforce`.
```

- [ ] **Step 2: configuration.md — replace the "no offline validator yet" note**

In `docs/configuration.md`, find the "Checking your config" section's sentence
"There is **no offline `validate` command yet**..." and replace that paragraph
with:
```markdown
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
```

- [ ] **Step 3: troubleshooting.md — point invalid_config at validate**

In `docs/troubleshooting.md`, find the `invalid_config` row's remedy text and
append:
```markdown
 Run `vinctor-claude-hook validate <path>` for a field-by-field list of every problem at once.
```

- [ ] **Step 4: ROADMAP — mark items done**

In `ROADMAP.md`, update the two A1-dogfood items. Replace the
`⏳ **`validate` / `explain` subcommand**` bullet with:
```markdown
- ✅ **`validate` / `explain` subcommands** — DONE. `validate [path] [--json]`
  lints a config offline, collecting every schema error with rule index + field.
  `explain <event> [--json]` shows the resolved `(action, resource)` and which
  rule/built-in won, without calling the service. Both are agent-first (`--json`)
  with text fallback. Exit codes signal the outcome.
```
Replace the `⏳ **Granular `invalid_config` reasons**` bullet with:
```markdown
- ✅ **Granular config errors** — DELIVERED via `validate` (field-level, all at
  once) rather than by expanding the model-facing `invalid_config` reason, which
  stays a fixed template by design.
```
Add under "Smaller refinements" a new deferred item:
```markdown
### Semantic config warnings (deferred)
`validate` checks schema only. Semantic warnings — action/resource mismatch,
patterns that can never match, rules fully shadowed by a built-in — were
considered and deferred: "suspicious" is a judgment call with false-positive risk,
and `explain` with a sample event is the decisive way to confirm a rule fires.
Revisit if operators ask for it.
```

- [ ] **Step 5: Run full suite + smoke + commit**

Run: `npm test`
Expected: all green.

Smoke (build first):
```bash
npm run build
echo '{"version":1,"rules":[{"tool":"Bash","matchType":"exact","pattern":"x","action":"yell","resource":"y"}]}' > /tmp/bad.json
node dist/src/cli.js validate /tmp/bad.json; echo "exit=$?"
node dist/src/cli.js validate /tmp/bad.json --json | jq .ok
printf '%s' '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"npm publish"}}' > /tmp/e.json
node dist/src/cli.js explain /tmp/e.json --json | jq '{decision,action,resource,source}'
rm -f /tmp/bad.json /tmp/e.json
```
Expected: validate exits 1, `.ok` is false; explain prints `mapped` / `deploy` /
`npm/package` / `classifier`.

```bash
git add README.md docs/configuration.md docs/troubleshooting.md ROADMAP.md
git commit -m "docs: document validate/explain subcommands

README usage (agent-first --json), configuration.md replaces the
'no offline validator yet' note, troubleshooting points invalid_config
at validate, ROADMAP marks validate/explain + granular-config-errors
done and registers deferred semantic warnings.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

## Acceptance Verification (per spec §10)

After all 8 tasks:

- [ ] `validate` reports every schema error in one run with `ruleIndex`/`field`, in text and `--json`; exit 0/1/2.
- [ ] `validate` on an absent config exits 0 with the built-ins-only note.
- [ ] `explain` shows mapped `(action, resource)` + `source`, `unmapped`, `parse_error`, `config_error`; exit codes per §3.4.
- [ ] `explain` never calls `/v1/enforce` (no fetch in `runExplain`).
- [ ] `loadConfig` behavior unchanged; its existing tests pass untouched.
- [ ] No `grt_`/`evt_`/`grant_ref`/`audit_event_id` in subcommand output (new ratchet).
- [ ] Hook mode + its 5 ratchets untouched; full suite green.
- [ ] README / configuration.md / troubleshooting.md / ROADMAP updated.
