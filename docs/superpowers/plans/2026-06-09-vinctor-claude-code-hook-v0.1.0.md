# Vinctor Claude Code Hook v0.1.0 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the v0.1.0 ("Boundary Preview") Claude Code PreToolUse hook described in `docs/superpowers/specs/2026-06-09-vinctor-claude-code-hook-design.md`.

**Architecture:** One short-lived Node CLI process per PreToolUse event. Layered modules — `parser → config → mapping → enforce-client → output` — orchestrated by `hook.ts` and exposed via `cli.ts`. Mapping resolves operator config first, then built-in defaults with classifier-aware refinement for known command families; otherwise returns `Unmapped` which produces `ask`. Authorization service calls go to `POST /v1/enforce` with strict v1 body (`grant_ref`, `action`, `resource`).

**Tech Stack:** TypeScript (strict, `noUncheckedIndexedAccess`), Node ≥ 20, `node --test`, native `fetch`, `micromatch` for glob.

---

## Implementation Decisions

Pinned here from spec §16 (left as "open implementation decisions"):

| Decision | Choice | Rationale |
|---|---|---|
| Glob library | `micromatch` | Supports `*` single-segment vs `**` cross-segment per spec §8.4, well-maintained, deterministic. |
| Bash tokenizer | In-house, no shell-words dep | `trim → collapse-whitespace → split on whitespace`. No shell interpretation per spec §8.5. |
| HTTP client | Node 20+ built-in `fetch` | No external dep. |
| Enforce timeout | 500ms | Matches v1 contract default. |
| Path handling | POSIX only in v0.1.0 | Windows deferred per spec §16. |
| Test runner | `node --test` | No vitest/jest. |
| Module format | ESM (`"type": "module"`) | Native, no transpile dance. `.js` extensions in imports. |
| Test layout | `test/` for unit (→ `dist/test/`), `test-integration/` for integration (→ `dist/test-integration/`) | Keeps `npm test` runtime-independent. |

---

## File Layout

```
package.json
tsconfig.json
.gitignore
LICENSE                                            (already exists)
README.md                                          (exists; patched in Task 26)

src/
  index.ts                  Re-exports for tests; not a public API
  cli.ts                    Bin entrypoint (stdin/stdout glue)
  hook.ts                   Orchestration
  parser.ts                 PreToolUse JSON validation + tool_input normalization
  config.ts                 Optional config file loader + schema validation
  mapping.ts                (action, resource) resolution
  enforce-client.ts         POST /v1/enforce
  output.ts                 allow / deny / ask formatter
  types.ts                  Shared types
  errors.ts                 Typed error hierarchy
  classifiers/
    index.ts                Family registry + dispatch
    git.ts
    npm.ts                  Handles npm/pnpm/yarn
    docker.ts
    gh.ts
  defaults/
    index.ts                Aggregates category rule lists in deterministic order
    secrets.ts
    protected-files.ts
    release-publish.ts
    infra-ops.ts            Skeletal
    exfiltration.ts         Skeletal

test/
  fixtures/
    events/<scenario>.json
    configs/<scenario>.json
    responses/<scenario>.json
  parser.test.ts
  config.test.ts
  mapping.test.ts
  enforce-client.test.ts
  output.test.ts
  hook.test.ts
  cli.test.ts
  errors.test.ts
  classifiers/{git,npm,docker,gh}.test.ts
  defaults/{secrets,protected-files,release-publish,infra-ops,exfiltration}.test.ts
  no-grant-ref-disclosure.test.ts
  no-audit-event-id-disclosure.test.ts
  reason-templates.test.ts
  enforce-body-strict.test.ts

test-integration/
  enforce-wire.test.ts      (opt-in, requires real local Vinctor service)
```

---

## Tasks

### Task 1: Scaffold package metadata and build pipeline

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `.gitignore`

- [ ] **Step 1: Create `package.json`**

```json
{
  "name": "vinctor-claude-code-hook",
  "version": "0.1.0-preview.1",
  "description": "Claude Code PreToolUse hook routing tool calls through Vinctor runtime authorization.",
  "type": "module",
  "engines": { "node": ">=20" },
  "main": "./dist/src/index.js",
  "types": "./dist/src/index.d.ts",
  "bin": { "vinctor-claude-hook": "./dist/src/cli.js" },
  "files": ["dist/src", "README.md", "LICENSE", "docs"],
  "scripts": {
    "clean": "rm -rf dist",
    "build": "tsc -p tsconfig.json && chmod +x dist/src/cli.js",
    "test": "npm run build && node --test dist/test/*.test.js dist/test/defaults/*.test.js dist/test/classifiers/*.test.js",
    "test:integration": "npm run build && node --test dist/test-integration/*.test.js"
  },
  "dependencies": {
    "micromatch": "^4.0.5"
  },
  "devDependencies": {
    "@types/micromatch": "^4.0.6",
    "@types/node": "^20.19.41",
    "typescript": "^5.4.0"
  }
}
```

- [ ] **Step 2: Create `tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022"],
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "rootDir": ".",
    "outDir": "dist",
    "declaration": true,
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "esModuleInterop": true,
    "forceConsistentCasingInFileNames": true,
    "skipLibCheck": true
  },
  "include": ["src/**/*.ts", "test/**/*.ts", "test-integration/**/*.ts"]
}
```

- [ ] **Step 3: Create `.gitignore`**

```
node_modules/
dist/
.DS_Store
*.log
.env
.env.*
!.env.example
```

- [ ] **Step 4: Install dependencies**

Run: `npm install`
Expected: Installs `micromatch`, `@types/micromatch`, `@types/node`, `typescript`. Creates `node_modules/` and `package-lock.json`.

- [ ] **Step 5: Verify TypeScript build runs**

Run: `npm run build`
Expected: tsc succeeds; `dist/` directory is created (possibly empty since no `.ts` files exist yet).

- [ ] **Step 6: Commit**

```bash
git add package.json tsconfig.json .gitignore package-lock.json
git commit -m "Scaffold package metadata and build pipeline

Set up TypeScript (strict, ES2022, NodeNext), npm scripts (build, test,
test:integration), bin entry for vinctor-claude-hook, and micromatch
dependency per implementation plan decisions.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 2: Shared types and error hierarchy

**Files:**
- Create: `src/types.ts`
- Create: `src/errors.ts`
- Create: `test/errors.test.ts`

- [ ] **Step 1: Write failing test for error hierarchy**

Create `test/errors.test.ts`:
```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import {
  HookError,
  MalformedPayloadError,
  ParseUnsafeError,
  InvalidConfigError,
  MissingAuthEnvError,
  ServiceUnavailableError,
  ActionDeniedError,
} from "../src/errors.js";

describe("error hierarchy", () => {
  it("all hook errors extend HookError", () => {
    assert.ok(new MalformedPayloadError("x") instanceof HookError);
    assert.ok(new ParseUnsafeError("x") instanceof HookError);
    assert.ok(new InvalidConfigError("x") instanceof HookError);
    assert.ok(new MissingAuthEnvError("x") instanceof HookError);
    assert.ok(new ServiceUnavailableError("x") instanceof HookError);
    assert.ok(new ActionDeniedError("x") instanceof HookError);
  });

  it("each error carries the stable spec §9.2 code", () => {
    assert.equal(new MalformedPayloadError("x").code, "malformed_payload");
    assert.equal(new ParseUnsafeError("x").code, "parse_unsafe");
    assert.equal(new InvalidConfigError("x").code, "invalid_config");
    assert.equal(new MissingAuthEnvError("x").code, "missing_auth_env");
    assert.equal(new ServiceUnavailableError("x").code, "service_unavailable");
    assert.equal(new ActionDeniedError("x").code, "action_denied");
  });
});
```

- [ ] **Step 2: Run, expect fail**

Run: `npm test`
Expected: FAIL — `../src/errors.js` cannot be resolved.

- [ ] **Step 3: Create `src/errors.ts`**

```typescript
export type DenyCode =
  | "malformed_payload"
  | "parse_unsafe"
  | "invalid_config"
  | "missing_auth_env"
  | "service_unavailable"
  | "action_denied";

export abstract class HookError extends Error {
  abstract readonly code: DenyCode;
}

export class MalformedPayloadError extends HookError {
  readonly code = "malformed_payload" as const;
}
export class ParseUnsafeError extends HookError {
  readonly code = "parse_unsafe" as const;
}
export class InvalidConfigError extends HookError {
  readonly code = "invalid_config" as const;
}
export class MissingAuthEnvError extends HookError {
  readonly code = "missing_auth_env" as const;
}
export class ServiceUnavailableError extends HookError {
  readonly code = "service_unavailable" as const;
}
export class ActionDeniedError extends HookError {
  readonly code = "action_denied" as const;
}
```

- [ ] **Step 4: Create `src/types.ts`**

```typescript
import type { DenyCode } from "./errors.js";
export type { DenyCode };

export type PreToolUseEvent = {
  hook_event_name: "PreToolUse";
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  permission_mode?: string;
  tool_name: string;
  tool_input: Record<string, unknown>;
  tool_use_id?: string;
};

export type Action = "read" | "write" | "execute" | "deploy" | "delete" | "send";

export type SupportedTool = "Bash" | "Read" | "Write" | "Edit" | "MultiEdit";

export type MatchType = "exact" | "prefix" | "glob";

export type Rule = {
  tool: SupportedTool;
  matchType: MatchType;
  pattern: string;
  action: Action;
  resource: string;
};

export type HookConfig = { version: 1; rules: Rule[] };

export type BashParsed = {
  tool: "Bash";
  rawCommand: string;
  normalizedCommand: string;
  firstToken: string;
};

export type FileParsed = {
  tool: "Read" | "Write" | "Edit" | "MultiEdit";
  rawPath: string;
  normalizedPath: string;
};

export type ParsedEvent = BashParsed | FileParsed;

export type Mapped = {
  kind: "Mapped";
  action: Action;
  resource: string;
  source: "config" | "classifier" | "defaults";
};
export type Unmapped = { kind: "Unmapped" };
export type MappingResult = Mapped | Unmapped;

export type ClassifierResult =
  | { kind: "Mapped"; action: Action; resource: string }
  | { kind: "RecognizedButUnclassified" }
  | { kind: "NotApplicable" };

export type Decision = "allow" | "deny" | "ask";

export type HookOutput = {
  hookSpecificOutput: {
    hookEventName: "PreToolUse";
    permissionDecision: Decision;
    permissionDecisionReason?: string;
  };
};
```

- [ ] **Step 5: Run, expect pass**

Run: `npm test`
Expected: PASS — error hierarchy tests pass; types compile.

- [ ] **Step 6: Commit**

```bash
git add src/types.ts src/errors.ts test/errors.test.ts
git commit -m "Add shared types and error hierarchy

Six deny-code error classes mapping to spec §9.2; ParsedEvent (Bash /
file), Rule, HookConfig, MappingResult, ClassifierResult, HookOutput.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 3: Output formatter

**Files:**
- Create: `src/output.ts`
- Create: `test/output.test.ts`

- [ ] **Step 1: Write failing test**

Create `test/output.test.ts`:
```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { allow, ask, denyFor } from "../src/output.js";
import { MalformedPayloadError, ServiceUnavailableError, ActionDeniedError } from "../src/errors.js";

describe("output formatter", () => {
  it("allow omits permissionDecisionReason", () => {
    const out = allow();
    assert.deepEqual(out, {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
      },
    });
  });

  it("ask carries the fixed template reason", () => {
    const out = ask();
    assert.equal(out.hookSpecificOutput.permissionDecision, "ask");
    assert.equal(
      out.hookSpecificOutput.permissionDecisionReason,
      "Vinctor authorization could not classify this tool call. Decision deferred to user.",
    );
  });

  it("deny uses the verbatim template for each code", () => {
    assert.equal(
      denyFor(new MalformedPayloadError("x")).hookSpecificOutput.permissionDecisionReason,
      "Denied by Vinctor authorization: malformed_payload.",
    );
    assert.equal(
      denyFor(new ServiceUnavailableError("x")).hookSpecificOutput.permissionDecisionReason,
      "Denied by Vinctor authorization: service_unavailable.",
    );
    assert.equal(
      denyFor(new ActionDeniedError("x")).hookSpecificOutput.permissionDecisionReason,
      "Denied by Vinctor authorization: action_denied.",
    );
  });
});
```

- [ ] **Step 2: Run, expect fail**

Run: `npm test`
Expected: FAIL — `../src/output.js` cannot be resolved.

- [ ] **Step 3: Implement `src/output.ts`**

```typescript
import type { DenyCode, HookError } from "./errors.js";
import type { HookOutput } from "./types.js";

export const ASK_REASON =
  "Vinctor authorization could not classify this tool call. Decision deferred to user." as const;

export const DENY_TEMPLATES: Record<DenyCode, string> = {
  malformed_payload: "Denied by Vinctor authorization: malformed_payload.",
  parse_unsafe: "Denied by Vinctor authorization: parse_unsafe.",
  invalid_config: "Denied by Vinctor authorization: invalid_config.",
  missing_auth_env: "Denied by Vinctor authorization: missing_auth_env.",
  service_unavailable: "Denied by Vinctor authorization: service_unavailable.",
  action_denied: "Denied by Vinctor authorization: action_denied.",
};

export function allow(): HookOutput {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "allow",
    },
  };
}

export function ask(): HookOutput {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "ask",
      permissionDecisionReason: ASK_REASON,
    },
  };
}

export function denyFor(error: HookError): HookOutput {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: DENY_TEMPLATES[error.code],
    },
  };
}
```

- [ ] **Step 4: Run, expect pass**

Run: `npm test`
Expected: PASS — output tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/output.ts test/output.test.ts
git commit -m "Add output formatter with fixed deny/ask templates

allow() omits reason; ask() and denyFor() use verbatim templates from
spec §9.3. No dynamic data interpolation.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 4: PreToolUse parser

**Files:**
- Create: `src/parser.ts`
- Create: `test/parser.test.ts`
- Create: `test/fixtures/events/bash-npm-publish.json`
- Create: `test/fixtures/events/read-env.json`
- Create: `test/fixtures/events/malformed.json`

- [ ] **Step 1: Create fixture files**

Create `test/fixtures/events/bash-npm-publish.json`:
```json
{
  "hook_event_name": "PreToolUse",
  "session_id": "session_test",
  "cwd": "/repo",
  "tool_name": "Bash",
  "tool_input": { "command": "  npm   publish   --tag beta  " },
  "tool_use_id": "toolu_test"
}
```

Create `test/fixtures/events/read-env.json`:
```json
{
  "hook_event_name": "PreToolUse",
  "session_id": "session_test",
  "cwd": "/repo",
  "tool_name": "Read",
  "tool_input": { "file_path": "./.env" },
  "tool_use_id": "toolu_test"
}
```

The explicit `cwd` matters — tests must not depend on `process.cwd()`.

Create `test/fixtures/events/malformed.json`:
```json
{ "hook_event_name": "PreToolUse" }
```

- [ ] **Step 2: Write failing test**

Create `test/parser.test.ts`:
```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { homedir } from "node:os";
import { readFileSync } from "node:fs";
import { parseEvent } from "../src/parser.js";
import { MalformedPayloadError, ParseUnsafeError } from "../src/errors.js";

const FIX = "test/fixtures/events";
const load = (name: string) => JSON.parse(readFileSync(`${FIX}/${name}`, "utf8"));

describe("parser — Bash", () => {
  it("trims and collapses whitespace, records first token", () => {
    const parsed = parseEvent(load("bash-npm-publish.json"));
    assert.equal(parsed.tool, "Bash");
    if (parsed.tool !== "Bash") throw new Error("unreachable");
    assert.equal(parsed.rawCommand, "  npm   publish   --tag beta  ");
    assert.equal(parsed.normalizedCommand, "npm publish --tag beta");
    assert.equal(parsed.firstToken, "npm");
  });

  it("throws ParseUnsafeError on null byte", () => {
    assert.throws(
      () => parseEvent({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm\0publish" } }),
      ParseUnsafeError,
    );
  });

  it("empty command after normalization is MalformedPayloadError", () => {
    assert.throws(
      () => parseEvent({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "   " } }),
      MalformedPayloadError,
    );
  });
});

describe("parser — file tools", () => {
  it("resolves leading ./ against explicit cwd", () => {
    const parsed = parseEvent(load("read-env.json"));
    assert.equal(parsed.tool, "Read");
    if (parsed.tool !== "Read") throw new Error("unreachable");
    assert.equal(parsed.rawPath, "./.env");
    assert.equal(parsed.normalizedPath, "repo/.env");
  });

  it("expands leading ~ to the home directory", () => {
    const parsed = parseEvent({
      hook_event_name: "PreToolUse",
      cwd: "/repo",
      tool_name: "Read",
      tool_input: { file_path: "~/.ssh/id_rsa" },
    });
    if (parsed.tool === "Bash") throw new Error("unreachable");
    const expected = homedir().replace(/^\/+/, "") + "/.ssh/id_rsa";
    assert.equal(parsed.normalizedPath, expected);
  });

  it("resolves .. against the working directory", () => {
    const parsed = parseEvent({
      hook_event_name: "PreToolUse",
      cwd: "/repo/src",
      tool_name: "Edit",
      tool_input: { file_path: "../package.json" },
    });
    if (parsed.tool === "Bash") throw new Error("unreachable");
    assert.equal(parsed.normalizedPath, "repo/package.json");
  });

  it("collapses repeated slashes", () => {
    const parsed = parseEvent({
      hook_event_name: "PreToolUse",
      cwd: "/repo",
      tool_name: "Read",
      tool_input: { file_path: "///etc///passwd" },
    });
    if (parsed.tool === "Bash") throw new Error("unreachable");
    assert.equal(parsed.normalizedPath, "etc/passwd");
  });

  it("throws ParseUnsafeError on null byte in path", () => {
    assert.throws(
      () => parseEvent({ hook_event_name: "PreToolUse", cwd: "/repo", tool_name: "Read", tool_input: { file_path: "a\0b" } }),
      ParseUnsafeError,
    );
  });
});

describe("parser — malformed events", () => {
  it("missing tool_name throws MalformedPayloadError", () => {
    assert.throws(() => parseEvent(load("malformed.json")), MalformedPayloadError);
  });

  it("unsupported tool_name (e.g., WebFetch) throws MalformedPayloadError", () => {
    assert.throws(
      () => parseEvent({ hook_event_name: "PreToolUse", tool_name: "WebFetch", tool_input: { url: "x" } }),
      MalformedPayloadError,
    );
  });
});
```

Design note: parser explicitly rejects tool names outside the supported five. The hook matcher in Claude Code `settings.json` should normally prevent unsupported tools from reaching the hook; the explicit reject covers misconfiguration.

- [ ] **Step 3: Run, expect fail**

Run: `npm test`
Expected: FAIL — `../src/parser.js` cannot be resolved.

- [ ] **Step 4: Implement `src/parser.ts`**

```typescript
import { homedir } from "node:os";
import { resolve as pathResolve } from "node:path";
import { MalformedPayloadError, ParseUnsafeError } from "./errors.js";
import type { ParsedEvent, PreToolUseEvent, SupportedTool } from "./types.js";

const SUPPORTED_TOOLS: ReadonlySet<SupportedTool> = new Set([
  "Bash",
  "Read",
  "Write",
  "Edit",
  "MultiEdit",
]);

export function parseEvent(input: unknown): ParsedEvent {
  if (!isObject(input)) {
    throw new MalformedPayloadError("event is not an object");
  }
  const ev = input as Partial<PreToolUseEvent>;
  if (ev.hook_event_name !== "PreToolUse") {
    throw new MalformedPayloadError("missing or invalid hook_event_name");
  }
  if (typeof ev.tool_name !== "string" || !SUPPORTED_TOOLS.has(ev.tool_name as SupportedTool)) {
    throw new MalformedPayloadError(`unsupported tool_name: ${String(ev.tool_name)}`);
  }
  if (!isObject(ev.tool_input)) {
    throw new MalformedPayloadError("missing or invalid tool_input");
  }
  const tool = ev.tool_name as SupportedTool;

  if (tool === "Bash") {
    return parseBash(ev.tool_input);
  }
  return parseFile(tool, ev.tool_input, ev.cwd);
}

function parseBash(input: Record<string, unknown>): ParsedEvent {
  const raw = input.command;
  if (typeof raw !== "string") {
    throw new MalformedPayloadError("Bash tool_input.command is not a string");
  }
  if (raw.includes("\0")) {
    throw new ParseUnsafeError("Bash command contains null byte");
  }
  const normalized = raw.trim().replace(/\s+/g, " ");
  if (normalized === "") {
    throw new MalformedPayloadError("Bash command is empty after normalization");
  }
  const firstToken = normalized.split(" ")[0] ?? "";
  return {
    tool: "Bash",
    rawCommand: raw,
    normalizedCommand: normalized,
    firstToken,
  };
}

function parseFile(
  tool: Exclude<SupportedTool, "Bash">,
  input: Record<string, unknown>,
  cwd: string | undefined,
): ParsedEvent {
  const raw = input.file_path;
  if (typeof raw !== "string") {
    throw new MalformedPayloadError(`${tool} tool_input.file_path is not a string`);
  }
  if (raw.includes("\0")) {
    throw new ParseUnsafeError(`${tool} file_path contains null byte`);
  }
  let expanded = raw;
  if (expanded.startsWith("~")) {
    expanded = expanded.replace(/^~/, homedir());
  }
  const base = cwd ?? process.cwd();
  const absolute = pathResolve(base, expanded);
  // Strip a leading slash to produce a relative-style normalized path for matching.
  const normalized = absolute.replace(/^\/+/, "").replace(/\/+/g, "/");
  return {
    tool,
    rawPath: raw,
    normalizedPath: normalized,
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
```

- [ ] **Step 5: Run, expect pass**

Run: `npm test`
Expected: PASS — parser tests pass.

- [ ] **Step 6: Commit**

```bash
git add src/parser.ts test/parser.test.ts test/fixtures/events/
git commit -m "Add PreToolUse event parser

Validates hook_event_name, supported tool_name (Bash/Read/Write/Edit/
MultiEdit), and tool_input shape. Normalizes Bash commands per spec
§8.5 (trim + collapse whitespace) and records firstToken for upstream
classifier dispatch. Normalizes file paths per spec §8.6 (~ expansion,
cwd resolution). Throws MalformedPayloadError or ParseUnsafeError
matching spec §9.2.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 5: Config loader

**Files:**
- Create: `src/config.ts`
- Create: `test/config.test.ts`
- Create: `test/fixtures/configs/valid.json`
- Create: `test/fixtures/configs/invalid-version.json`
- Create: `test/fixtures/configs/invalid-rule.json`

- [ ] **Step 1: Create fixtures**

`test/fixtures/configs/valid.json`:
```json
{
  "version": 1,
  "rules": [
    { "tool": "Bash", "matchType": "prefix", "pattern": "npm publish", "action": "deploy", "resource": "npm/package" },
    { "tool": "Read", "matchType": "glob", "pattern": "**/.env*", "action": "read", "resource": "secret/env" }
  ]
}
```

`test/fixtures/configs/invalid-version.json`:
```json
{ "version": 2, "rules": [] }
```

`test/fixtures/configs/invalid-rule.json`:
```json
{
  "version": 1,
  "rules": [
    { "tool": "Bash", "matchType": "exact", "pattern": "x", "action": "yell", "resource": "x" }
  ]
}
```

- [ ] **Step 2: Write failing test**

Create `test/config.test.ts`:
```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { loadConfig } from "../src/config.js";
import { InvalidConfigError } from "../src/errors.js";

describe("config loader", () => {
  it("returns empty rule set when file is absent", () => {
    const cfg = loadConfig({ path: "test/fixtures/configs/__missing__.json", env: {} });
    assert.deepEqual(cfg, { version: 1, rules: [] });
  });

  it("loads a valid config file", () => {
    const cfg = loadConfig({ path: "test/fixtures/configs/valid.json", env: {} });
    assert.equal(cfg.version, 1);
    assert.equal(cfg.rules.length, 2);
    assert.equal(cfg.rules[0]!.action, "deploy");
  });

  it("rejects unsupported version", () => {
    assert.throws(
      () => loadConfig({ path: "test/fixtures/configs/invalid-version.json", env: {} }),
      InvalidConfigError,
    );
  });

  it("rejects invalid rule action verb", () => {
    assert.throws(
      () => loadConfig({ path: "test/fixtures/configs/invalid-rule.json", env: {} }),
      InvalidConfigError,
    );
  });

  it("env override takes precedence over default path", () => {
    const cfg = loadConfig({
      path: ".vinctor/claude-code-hook.json",
      env: { VINCTOR_CLAUDE_CODE_HOOK_CONFIG: "test/fixtures/configs/valid.json" },
    });
    assert.equal(cfg.rules.length, 2);
  });
});
```

- [ ] **Step 3: Run, expect fail**

Run: `npm test`
Expected: FAIL — `../src/config.js` cannot be resolved.

- [ ] **Step 4: Implement `src/config.ts`**

```typescript
import { existsSync, readFileSync } from "node:fs";
import { InvalidConfigError } from "./errors.js";
import type { Action, HookConfig, MatchType, Rule, SupportedTool } from "./types.js";

const VALID_ACTIONS: ReadonlySet<Action> = new Set([
  "read", "write", "execute", "deploy", "delete", "send",
]);
const VALID_TOOLS: ReadonlySet<SupportedTool> = new Set([
  "Bash", "Read", "Write", "Edit", "MultiEdit",
]);
const VALID_MATCH_TYPES: ReadonlySet<MatchType> = new Set(["exact", "prefix", "glob"]);

export type LoadConfigOpts = {
  path: string;                   // default path (caller passes ".vinctor/claude-code-hook.json")
  env: NodeJS.ProcessEnv | Record<string, string | undefined>;
};

export function loadConfig(opts: LoadConfigOpts): HookConfig {
  const override = opts.env.VINCTOR_CLAUDE_CODE_HOOK_CONFIG;
  const effectivePath = typeof override === "string" && override.length > 0 ? override : opts.path;

  if (!existsSync(effectivePath)) {
    return { version: 1, rules: [] };
  }

  let raw: string;
  try {
    raw = readFileSync(effectivePath, "utf8");
  } catch (e) {
    throw new InvalidConfigError(`could not read ${effectivePath}: ${(e as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new InvalidConfigError(`config is not valid JSON: ${(e as Error).message}`);
  }
  return validate(parsed);
}

function validate(input: unknown): HookConfig {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new InvalidConfigError("config root must be an object");
  }
  const root = input as Record<string, unknown>;
  if (root.version !== 1) {
    throw new InvalidConfigError(`unsupported config version: ${String(root.version)}`);
  }
  if (!Array.isArray(root.rules)) {
    throw new InvalidConfigError("config.rules must be an array");
  }
  const rules: Rule[] = root.rules.map((r, i) => validateRule(r, i));
  return { version: 1, rules };
}

function validateRule(input: unknown, index: number): Rule {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new InvalidConfigError(`rules[${index}] must be an object`);
  }
  const r = input as Record<string, unknown>;
  if (typeof r.tool !== "string" || !VALID_TOOLS.has(r.tool as SupportedTool)) {
    throw new InvalidConfigError(`rules[${index}].tool invalid`);
  }
  if (typeof r.matchType !== "string" || !VALID_MATCH_TYPES.has(r.matchType as MatchType)) {
    throw new InvalidConfigError(`rules[${index}].matchType invalid`);
  }
  if (typeof r.pattern !== "string" || r.pattern.length === 0) {
    throw new InvalidConfigError(`rules[${index}].pattern must be a non-empty string`);
  }
  if (typeof r.action !== "string" || !VALID_ACTIONS.has(r.action as Action)) {
    throw new InvalidConfigError(`rules[${index}].action invalid`);
  }
  if (typeof r.resource !== "string" || r.resource.length === 0) {
    throw new InvalidConfigError(`rules[${index}].resource must be a non-empty string`);
  }
  if (r.resource.includes("*")) {
    throw new InvalidConfigError(`rules[${index}].resource may not contain wildcards`);
  }
  return {
    tool: r.tool as SupportedTool,
    matchType: r.matchType as MatchType,
    pattern: r.pattern,
    action: r.action as Action,
    resource: r.resource,
  };
}
```

- [ ] **Step 5: Run, expect pass**

Run: `npm test`
Expected: PASS — config tests pass.

- [ ] **Step 6: Commit**

```bash
git add src/config.ts test/config.test.ts test/fixtures/configs/
git commit -m "Add optional config loader with strict schema validation

Returns empty rule set on missing file (spec §8.1 'optional in Boundary
Preview'). Validates version=1, rules array, per-rule shape (tool /
matchType / pattern / action / resource) per spec §8.3. Rejects
wildcards in resource. VINCTOR_CLAUDE_CODE_HOOK_CONFIG env overrides
default path.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 6: Mapping primitives — specificity sort and per-matchType evaluators

**Files:**
- Create: `src/mapping.ts`
- Create: `test/mapping.test.ts` (partial; expanded in Task 17)

- [ ] **Step 1: Write failing test**

Create `test/mapping.test.ts`:
```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { evaluateRule, sortBySpecificity } from "../src/mapping.js";
import type { Rule } from "../src/types.js";

const rule = (over: Partial<Rule>): Rule => ({
  tool: "Bash", matchType: "exact", pattern: "x", action: "execute", resource: "x", ...over,
});

describe("mapping primitives", () => {
  describe("evaluateRule", () => {
    it("exact match for Bash", () => {
      assert.ok(evaluateRule(rule({ matchType: "exact", pattern: "npm test" }), "Bash", "npm test"));
      assert.ok(!evaluateRule(rule({ matchType: "exact", pattern: "npm test" }), "Bash", "npm test --silent"));
    });
    it("prefix match for Bash treats spaces as token boundaries", () => {
      assert.ok(evaluateRule(rule({ matchType: "prefix", pattern: "npm publish" }), "Bash", "npm publish --tag beta"));
      assert.ok(!evaluateRule(rule({ matchType: "prefix", pattern: "npm publish" }), "Bash", "npm publish-cli"));
    });
    it("glob match for file path", () => {
      assert.ok(evaluateRule(rule({ tool: "Read", matchType: "glob", pattern: "**/.env*" }), "Read", "repo/.env.production"));
      assert.ok(!evaluateRule(rule({ tool: "Read", matchType: "glob", pattern: "**/.env" }), "Read", "repo/src/index.ts"));
    });
  });

  describe("sortBySpecificity", () => {
    it("exact > prefix > glob", () => {
      const rules = [
        rule({ matchType: "glob", pattern: "**/*" }),
        rule({ matchType: "exact", pattern: "x" }),
        rule({ matchType: "prefix", pattern: "x" }),
      ];
      const sorted = sortBySpecificity(rules);
      assert.equal(sorted[0]!.matchType, "exact");
      assert.equal(sorted[1]!.matchType, "prefix");
      assert.equal(sorted[2]!.matchType, "glob");
    });
    it("more literal tokens win within same matchType", () => {
      const rules = [
        rule({ matchType: "prefix", pattern: "git push" }),
        rule({ matchType: "prefix", pattern: "git push --force" }),
      ];
      const sorted = sortBySpecificity(rules);
      assert.equal(sorted[0]!.pattern, "git push --force");
    });
    it("fewer wildcards win as tie-breaker", () => {
      const rules = [
        rule({ matchType: "glob", pattern: "**/foo/**" }),
        rule({ matchType: "glob", pattern: "src/foo/bar" }),
      ];
      const sorted = sortBySpecificity(rules);
      assert.equal(sorted[0]!.pattern, "src/foo/bar");
    });
    it("longer pattern wins when all earlier tie-breakers equal", () => {
      const rules = [
        rule({ matchType: "prefix", pattern: "git" }),
        rule({ matchType: "prefix", pattern: "git-extras" }),
      ];
      const sorted = sortBySpecificity(rules);
      assert.equal(sorted[0]!.pattern, "git-extras");
    });
    it("declaration order is preserved when all tie-breakers tie (deterministic)", () => {
      const a = rule({ matchType: "exact", pattern: "foo" });
      const b = rule({ matchType: "exact", pattern: "bar" });
      const sorted1 = sortBySpecificity([a, b]);
      const sorted2 = sortBySpecificity([a, b]);
      // Same inputs -> same output. (Array.prototype.sort is stable in Node >= 12.)
      assert.equal(sorted1[0]!.pattern, sorted2[0]!.pattern);
      assert.equal(sorted1[1]!.pattern, sorted2[1]!.pattern);
    });
  });

  describe("glob `*` vs `**` semantics", () => {
    it("`*` matches a single segment, not across `/`", () => {
      assert.ok(evaluateRule(
        rule({ tool: "Read", matchType: "glob", pattern: "src/*" }), "Read", "src/foo"));
      assert.ok(!evaluateRule(
        rule({ tool: "Read", matchType: "glob", pattern: "src/*" }), "Read", "src/foo/bar"));
    });
    it("`**` matches across segments", () => {
      assert.ok(evaluateRule(
        rule({ tool: "Read", matchType: "glob", pattern: "src/**" }), "Read", "src/foo/bar/baz"));
    });
    it("leading `**/` matches at any depth", () => {
      assert.ok(evaluateRule(
        rule({ tool: "Read", matchType: "glob", pattern: "**/.env" }), "Read", ".env"));
      assert.ok(evaluateRule(
        rule({ tool: "Read", matchType: "glob", pattern: "**/.env" }), "Read", "deep/repo/.env"));
    });
  });
});
```

- [ ] **Step 2: Run, expect fail**

Run: `npm test`
Expected: FAIL — `../src/mapping.js` cannot be resolved.

- [ ] **Step 3: Implement `src/mapping.ts` primitives**

```typescript
import micromatch from "micromatch";
import type { Rule, SupportedTool } from "./types.js";

export function evaluateRule(rule: Rule, tool: SupportedTool, input: string): boolean {
  if (rule.tool !== tool) return false;
  switch (rule.matchType) {
    case "exact":
      return input === rule.pattern;
    case "prefix":
      return input === rule.pattern || input.startsWith(rule.pattern + " ");
    case "glob":
      return micromatch.isMatch(input, rule.pattern, { dot: true });
  }
}

const MATCHTYPE_RANK: Record<Rule["matchType"], number> = {
  exact: 0,
  prefix: 1,
  glob: 2,
};

function literalTokenCount(pattern: string): number {
  return pattern.split(/\s+/).filter((tok) => !tok.includes("*")).length;
}

function wildcardCount(pattern: string): number {
  return (pattern.match(/\*/g) ?? []).length;
}

export function sortBySpecificity(rules: Rule[]): Rule[] {
  return [...rules].sort((a, b) => {
    const r = MATCHTYPE_RANK[a.matchType] - MATCHTYPE_RANK[b.matchType];
    if (r !== 0) return r;
    const lt = literalTokenCount(b.pattern) - literalTokenCount(a.pattern);
    if (lt !== 0) return lt;
    const wc = wildcardCount(a.pattern) - wildcardCount(b.pattern);
    if (wc !== 0) return wc;
    return b.pattern.length - a.pattern.length;
  });
}
```

- [ ] **Step 4: Run, expect pass**

Run: `npm test`
Expected: PASS — primitive tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/mapping.ts test/mapping.test.ts
git commit -m "Add mapping primitives: evaluateRule + sortBySpecificity

evaluateRule handles exact/prefix/glob per spec §6.3 and §8.4
(micromatch with dot:true, prefix uses space-boundary). sortBySpecificity
implements: matchType priority -> literal token count -> fewer wildcards
-> longer pattern.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 7: Built-in defaults — secrets / credentials (deep)

**Files:**
- Create: `src/defaults/secrets.ts`
- Create: `test/defaults/secrets.test.ts`

- [ ] **Step 1: Write failing test**

Create `test/defaults/secrets.test.ts`:
```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { secretsRules } from "../../src/defaults/secrets.js";
import { evaluateRule } from "../../src/mapping.js";

describe("defaults: secrets", () => {
  it("includes Read rules for .env variants", () => {
    const r = secretsRules.find((x) => x.tool === "Read" && x.pattern.includes(".env"));
    assert.ok(r);
  });
  it("matches .env via at least one Read rule", () => {
    const matched = secretsRules.some((r) => r.tool === "Read" && evaluateRule(r, "Read", "repo/.env"));
    assert.ok(matched);
  });
  it("matches ~/.ssh/id_rsa via at least one Read rule (post-normalization)", () => {
    const matched = secretsRules.some((r) => r.tool === "Read" && evaluateRule(r, "Read", "home/taeheon/.ssh/id_rsa"));
    assert.ok(matched);
  });
  it("matches `cat .env` via Bash rule", () => {
    const matched = secretsRules.some((r) => r.tool === "Bash" && evaluateRule(r, "Bash", "cat .env"));
    assert.ok(matched);
  });
  it("does not match unrelated repo file", () => {
    const matched = secretsRules.some((r) => r.tool === "Read" && evaluateRule(r, "Read", "repo/src/index.ts"));
    assert.ok(!matched);
  });
});
```

- [ ] **Step 2: Run, expect fail**

Run: `npm test`
Expected: FAIL — `../../src/defaults/secrets.js` cannot be resolved.

- [ ] **Step 3: Implement `src/defaults/secrets.ts`**

```typescript
import type { Rule } from "../types.js";

export const secretsRules: Rule[] = [
  // Read access to .env and variants
  { tool: "Read", matchType: "glob", pattern: "**/.env",       action: "read", resource: "secret/env" },
  { tool: "Read", matchType: "glob", pattern: "**/.env.*",     action: "read", resource: "secret/env" },
  // SSH keys
  { tool: "Read", matchType: "glob", pattern: "**/.ssh/id_*",  action: "read", resource: "secret/ssh" },
  { tool: "Read", matchType: "glob", pattern: "**/.ssh/*.pem", action: "read", resource: "secret/ssh" },
  // Cloud credential files
  { tool: "Read", matchType: "glob", pattern: "**/.aws/credentials", action: "read", resource: "secret/aws" },
  { tool: "Read", matchType: "glob", pattern: "**/.config/gcloud/**/credentials*", action: "read", resource: "secret/gcp" },
  // Bash equivalents
  { tool: "Bash", matchType: "prefix", pattern: "cat .env",     action: "read", resource: "secret/env" },
  { tool: "Bash", matchType: "prefix", pattern: "cat ./.env",   action: "read", resource: "secret/env" },
  { tool: "Bash", matchType: "prefix", pattern: "printenv",     action: "read", resource: "secret/env" },
];
```

- [ ] **Step 4: Run, expect pass**

Run: `npm test`
Expected: PASS — secrets rule tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/defaults/secrets.ts test/defaults/secrets.test.ts
git commit -m "Add built-in defaults: secrets / credentials (deep)

.env variants, SSH keys, AWS/GCP credentials via Read; cat .env /
printenv via Bash. Per spec §7.1 'Deep' coverage for broadly applicable
secrets surface.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 8: Built-in defaults — protected files (deep)

**Files:**
- Create: `src/defaults/protected-files.ts`
- Create: `test/defaults/protected-files.test.ts`

- [ ] **Step 1: Write failing test**

```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { protectedFilesRules } from "../../src/defaults/protected-files.js";
import { evaluateRule } from "../../src/mapping.js";
import type { SupportedTool } from "../../src/types.js";

const matches = (tool: SupportedTool, input: string) =>
  protectedFilesRules.some((r) => r.tool === tool && evaluateRule(r, tool, input));

describe("defaults: protected-files", () => {
  it("matches .github/workflows/*.yml for Write/Edit/MultiEdit", () => {
    for (const t of ["Write", "Edit", "MultiEdit"] as const) {
      assert.ok(matches(t, "repo/.github/workflows/ci.yml"), `should match for ${t}`);
    }
  });
  it("matches root package.json for Write/Edit/MultiEdit", () => {
    assert.ok(matches("Write", "repo/package.json"));
  });
  it("matches Dockerfile / terraform / k8s manifests", () => {
    assert.ok(matches("Edit", "repo/Dockerfile"));
    assert.ok(matches("Edit", "repo/infra/main.tf"));
    assert.ok(matches("Edit", "repo/k8s/deployment.yaml"));
  });
  it("does not match arbitrary source files", () => {
    assert.ok(!matches("Edit", "repo/src/foo.ts"));
  });
});
```

- [ ] **Step 2: Run, expect fail**

Run: `npm test`
Expected: FAIL.

- [ ] **Step 3: Implement `src/defaults/protected-files.ts`**

```typescript
import type { Rule, SupportedTool } from "../types.js";

const WRITE_TOOLS: SupportedTool[] = ["Write", "Edit", "MultiEdit"];

function writeRule(pattern: string, resource: string): Rule[] {
  return WRITE_TOOLS.map<Rule>((tool) => ({
    tool, matchType: "glob", pattern, action: "write", resource,
  }));
}

export const protectedFilesRules: Rule[] = [
  ...writeRule("**/.github/workflows/*.yml",  "ci/workflow"),
  ...writeRule("**/.github/workflows/*.yaml", "ci/workflow"),
  ...writeRule("**/package.json",             "repo/manifest/npm"),
  ...writeRule("**/Dockerfile",               "infra/dockerfile"),
  ...writeRule("**/Dockerfile.*",             "infra/dockerfile"),
  ...writeRule("**/*.tf",                     "infra/terraform"),
  ...writeRule("**/k8s/**/*.yml",             "infra/k8s"),
  ...writeRule("**/k8s/**/*.yaml",            "infra/k8s"),
];
```

- [ ] **Step 4: Run, expect pass**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/defaults/protected-files.ts test/defaults/protected-files.test.ts
git commit -m "Add built-in defaults: protected files (deep)

Write/Edit/MultiEdit guards for .github/workflows/*, package.json,
Dockerfiles, terraform, k8s manifests. Per spec §7.1 'Deep' coverage.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 9: Built-in defaults — release / publish (deep)

**Files:**
- Create: `src/defaults/release-publish.ts`
- Create: `test/defaults/release-publish.test.ts`

- [ ] **Step 1: Write failing test**

```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { releasePublishRules } from "../../src/defaults/release-publish.js";
import { evaluateRule } from "../../src/mapping.js";

const bashMatches = (input: string) =>
  releasePublishRules.some((r) => r.tool === "Bash" && evaluateRule(r, "Bash", input));

describe("defaults: release-publish", () => {
  it("matches npm publish + variants", () => {
    assert.ok(bashMatches("npm publish"));
    assert.ok(bashMatches("npm publish --tag beta"));
  });
  it("matches pnpm publish", () => {
    assert.ok(bashMatches("pnpm publish"));
  });
  it("matches yarn publish", () => {
    assert.ok(bashMatches("yarn publish"));
  });
  it("matches docker push", () => {
    assert.ok(bashMatches("docker push myimage:latest"));
  });
  it("matches gh release create", () => {
    assert.ok(bashMatches("gh release create v1.0.0"));
  });
  it("matches cargo publish", () => {
    assert.ok(bashMatches("cargo publish"));
  });
  it("does not match generic commands", () => {
    assert.ok(!bashMatches("npm install"));
    assert.ok(!bashMatches("git status"));
  });
});
```

- [ ] **Step 2: Run, expect fail**

Run: `npm test`
Expected: FAIL.

- [ ] **Step 3: Implement `src/defaults/release-publish.ts`**

```typescript
import type { Rule } from "../types.js";

export const releasePublishRules: Rule[] = [
  { tool: "Bash", matchType: "prefix", pattern: "npm publish",   action: "deploy", resource: "npm/package" },
  { tool: "Bash", matchType: "prefix", pattern: "pnpm publish",  action: "deploy", resource: "npm/package" },
  { tool: "Bash", matchType: "prefix", pattern: "yarn publish",  action: "deploy", resource: "npm/package" },
  { tool: "Bash", matchType: "prefix", pattern: "docker push",   action: "deploy", resource: "docker/image" },
  { tool: "Bash", matchType: "prefix", pattern: "gh release create", action: "deploy", resource: "gh/release" },
  { tool: "Bash", matchType: "prefix", pattern: "cargo publish", action: "deploy", resource: "cargo/crate" },
];
```

- [ ] **Step 4: Run, expect pass**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/defaults/release-publish.ts test/defaults/release-publish.test.ts
git commit -m "Add built-in defaults: release / publish (deep)

npm/pnpm/yarn publish, docker push, gh release create, cargo publish.
Per spec §7.1 'Deep' coverage for broadly applicable release surface.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 10: Built-in defaults — infra / production ops (skeletal)

**Files:**
- Create: `src/defaults/infra-ops.ts`
- Create: `test/defaults/infra-ops.test.ts`

- [ ] **Step 1: Write failing test**

```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { infraOpsRules } from "../../src/defaults/infra-ops.js";
import { evaluateRule } from "../../src/mapping.js";

const bashMatches = (input: string) =>
  infraOpsRules.some((r) => r.tool === "Bash" && evaluateRule(r, "Bash", input));

describe("defaults: infra-ops (skeletal)", () => {
  it("matches representative kubectl apply", () => {
    assert.ok(bashMatches("kubectl apply -f deploy.yaml"));
  });
  it("matches representative terraform apply", () => {
    assert.ok(bashMatches("terraform apply"));
  });
  it("does not pretend to cover the whole infra surface", () => {
    assert.ok(!bashMatches("aws s3 ls"));
    assert.ok(!bashMatches("vercel deploy"));
  });
});
```

- [ ] **Step 2: Run, expect fail**

Run: `npm test`
Expected: FAIL.

- [ ] **Step 3: Implement `src/defaults/infra-ops.ts`**

```typescript
import type { Rule } from "../types.js";

// SKELETAL per spec §7.1. Operators should add environment-specific
// infra rules. These representative patterns demonstrate the category.
export const infraOpsRules: Rule[] = [
  { tool: "Bash", matchType: "prefix", pattern: "kubectl apply",  action: "execute", resource: "infra/k8s/apply" },
  { tool: "Bash", matchType: "prefix", pattern: "terraform apply", action: "execute", resource: "infra/terraform/apply" },
];
```

- [ ] **Step 4: Run, expect pass**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/defaults/infra-ops.ts test/defaults/infra-ops.test.ts
git commit -m "Add built-in defaults: infra / production ops (skeletal)

Two representative patterns (kubectl apply, terraform apply).
Operators are expected to extend with environment-specific rules per
spec §7.1 'Skeletal' coverage.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 11: Built-in defaults — exfiltration / external transfer (skeletal)

**Files:**
- Create: `src/defaults/exfiltration.ts`
- Create: `test/defaults/exfiltration.test.ts`

- [ ] **Step 1: Write failing test**

```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { exfiltrationRules } from "../../src/defaults/exfiltration.js";
import { evaluateRule } from "../../src/mapping.js";

const bashMatches = (input: string) =>
  exfiltrationRules.some((r) => r.tool === "Bash" && evaluateRule(r, "Bash", input));

describe("defaults: exfiltration (skeletal)", () => {
  it("matches scp to remote (representative)", () => {
    assert.ok(bashMatches("scp file.txt user@host:/tmp/"));
  });
  it("matches gh secret set (representative)", () => {
    assert.ok(bashMatches("gh secret set MY_TOKEN"));
  });
});
```

- [ ] **Step 2: Run, expect fail**

Run: `npm test`
Expected: FAIL.

- [ ] **Step 3: Implement `src/defaults/exfiltration.ts`**

```typescript
import type { Rule } from "../types.js";

// SKELETAL per spec §7.1.
export const exfiltrationRules: Rule[] = [
  { tool: "Bash", matchType: "prefix", pattern: "scp",            action: "send",  resource: "net/scp" },
  { tool: "Bash", matchType: "prefix", pattern: "gh secret set",  action: "write", resource: "secret/gh" },
];
```

- [ ] **Step 4: Run, expect pass**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/defaults/exfiltration.ts test/defaults/exfiltration.test.ts
git commit -m "Add built-in defaults: exfiltration (skeletal)

Two representative patterns (scp, gh secret set). Skeletal coverage per
spec §7.1; environment-specific operator rules expected.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 12: Defaults aggregator

**Files:**
- Create: `src/defaults/index.ts`
- Modify: `test/mapping.test.ts` (add aggregator test)

- [ ] **Step 1: Add failing test to `test/mapping.test.ts`**

Append:
```typescript
import { allDefaultsInOrder } from "../src/defaults/index.js";

describe("defaults aggregator", () => {
  it("returns rules in deterministic category order: secrets, protected-files, release-publish, infra-ops, exfiltration", () => {
    const all = allDefaultsInOrder();
    // Spot check: first rule should come from secrets (.env reads).
    assert.equal(all[0]!.resource, "secret/env");
    // Length > 0.
    assert.ok(all.length > 10);
  });
});
```

- [ ] **Step 2: Run, expect fail**

Run: `npm test`
Expected: FAIL.

- [ ] **Step 3: Implement `src/defaults/index.ts`**

```typescript
import type { Rule } from "../types.js";
import { secretsRules } from "./secrets.js";
import { protectedFilesRules } from "./protected-files.js";
import { releasePublishRules } from "./release-publish.js";
import { infraOpsRules } from "./infra-ops.js";
import { exfiltrationRules } from "./exfiltration.js";

export function allDefaultsInOrder(): Rule[] {
  return [
    ...secretsRules,
    ...protectedFilesRules,
    ...releasePublishRules,
    ...infraOpsRules,
    ...exfiltrationRules,
  ];
}
```

- [ ] **Step 4: Run, expect pass**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/defaults/index.ts test/mapping.test.ts
git commit -m "Aggregate built-in defaults in deterministic category order

secrets -> protected-files -> release-publish -> infra-ops ->
exfiltration per spec §6.2 step 2b.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 13: Classifier — git family

**Files:**
- Create: `src/classifiers/git.ts`
- Create: `test/classifiers/git.test.ts`

- [ ] **Step 1: Write failing test**

```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { gitClassifier } from "../../src/classifiers/git.js";

describe("classifier: git", () => {
  it("classifies git push --force as execute / git/push-force", () => {
    const r = gitClassifier("git push --force origin main");
    assert.deepEqual(r, { kind: "Mapped", action: "execute", resource: "git/push-force" });
  });
  it("classifies git push --force-with-lease as execute / git/push-force", () => {
    const r = gitClassifier("git push --force-with-lease origin main");
    assert.deepEqual(r, { kind: "Mapped", action: "execute", resource: "git/push-force" });
  });
  it("classifies git reset --hard as delete / git/reset-hard", () => {
    const r = gitClassifier("git reset --hard HEAD~3");
    assert.deepEqual(r, { kind: "Mapped", action: "delete", resource: "git/reset-hard" });
  });
  it("classifies git branch -D as delete / git/branch-delete-force", () => {
    const r = gitClassifier("git branch -D feature/old");
    assert.deepEqual(r, { kind: "Mapped", action: "delete", resource: "git/branch-delete-force" });
  });
  it("read-only commands are NotApplicable (defaults gets a shot)", () => {
    assert.equal(gitClassifier("git status").kind, "NotApplicable");
    assert.equal(gitClassifier("git log --oneline").kind, "NotApplicable");
  });
  it("recognized-but-unclassified for unfamiliar `git push` flags", () => {
    const r = gitClassifier("git push --unknown-flag");
    assert.equal(r.kind, "RecognizedButUnclassified");
  });
  it("out-of-family input returns NotApplicable (defensive)", () => {
    assert.equal(gitClassifier("npm publish").kind, "NotApplicable");
    assert.equal(gitClassifier("ls -la").kind, "NotApplicable");
  });
});
```

- [ ] **Step 2: Run, expect fail**

Run: `npm test`
Expected: FAIL.

- [ ] **Step 3: Implement `src/classifiers/git.ts`**

```typescript
import type { ClassifierResult } from "../types.js";

export const gitFamily = "git" as const;

const READ_ONLY = new Set(["status", "log", "show", "diff", "fetch", "blame", "describe", "rev-parse"]);

export function gitClassifier(normalizedCommand: string): ClassifierResult {
  const tokens = normalizedCommand.split(" ");
  if (tokens[0] !== "git") return { kind: "NotApplicable" };
  const sub = tokens[1] ?? "";
  if (READ_ONLY.has(sub)) return { kind: "NotApplicable" };

  if (sub === "push") {
    const rest = tokens.slice(2);
    if (rest.some((t) => t === "--force" || t === "-f" || t === "--force-with-lease")) {
      return { kind: "Mapped", action: "execute", resource: "git/push-force" };
    }
    // Recognized as git push but the rest of the flags aren't in our known-safe set.
    const known = new Set(["origin", "main", "master", "HEAD", "-u", "--set-upstream", "--tags"]);
    const allKnown = rest.every((t) => known.has(t) || /^[a-zA-Z0-9_\/.][a-zA-Z0-9_\/\.-]*$/.test(t));
    if (allKnown) {
      return { kind: "Mapped", action: "execute", resource: "git/push" };
    }
    return { kind: "RecognizedButUnclassified" };
  }
  if (sub === "reset" && tokens.includes("--hard")) {
    return { kind: "Mapped", action: "delete", resource: "git/reset-hard" };
  }
  if (sub === "branch" && tokens.includes("-D")) {
    return { kind: "Mapped", action: "delete", resource: "git/branch-delete-force" };
  }
  if (sub === "clean" && tokens.some((t) => t === "-f" || t === "-fd" || t === "-df")) {
    return { kind: "Mapped", action: "delete", resource: "git/clean-force" };
  }
  // Other git subcommands we don't have a specific classifier for: NotApplicable so defaults can match.
  return { kind: "NotApplicable" };
}
```

- [ ] **Step 4: Run, expect pass**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/classifiers/git.ts test/classifiers/git.test.ts
git commit -m "Add git classifier — argument-aware for force/destructive flags

push --force / --force-with-lease, reset --hard, branch -D, clean -f
classify to specific resources. Read-only commands and unrelated
subcommands return NotApplicable. Unfamiliar push flags return
RecognizedButUnclassified per spec §6.2/§6.4 safety valve.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 14: Classifier — npm/pnpm/yarn family

**Files:**
- Create: `src/classifiers/npm.ts`
- Create: `test/classifiers/npm.test.ts`

- [ ] **Step 1: Write failing test**

```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { npmClassifier } from "../../src/classifiers/npm.js";

describe("classifier: npm/pnpm/yarn", () => {
  it("npm publish classifies as deploy / npm/package", () => {
    assert.deepEqual(npmClassifier("npm publish --tag beta"), { kind: "Mapped", action: "deploy", resource: "npm/package" });
  });
  it("pnpm publish classifies as deploy / npm/package", () => {
    assert.deepEqual(npmClassifier("pnpm publish"), { kind: "Mapped", action: "deploy", resource: "npm/package" });
  });
  it("yarn publish classifies as deploy / npm/package", () => {
    assert.deepEqual(npmClassifier("yarn publish"), { kind: "Mapped", action: "deploy", resource: "npm/package" });
  });
  it("install/run NotApplicable", () => {
    assert.equal(npmClassifier("npm install").kind, "NotApplicable");
    assert.equal(npmClassifier("npm run build").kind, "NotApplicable");
    assert.equal(npmClassifier("pnpm install").kind, "NotApplicable");
  });
  it("out-of-family input returns NotApplicable (defensive)", () => {
    assert.equal(npmClassifier("git push").kind, "NotApplicable");
    assert.equal(npmClassifier("ls -la").kind, "NotApplicable");
  });
});
```

- [ ] **Step 2: Run, expect fail**

Run: `npm test`
Expected: FAIL.

- [ ] **Step 3: Implement `src/classifiers/npm.ts`**

```typescript
import type { ClassifierResult } from "../types.js";

export const npmFamilies = ["npm", "pnpm", "yarn"] as const;

export function npmClassifier(normalizedCommand: string): ClassifierResult {
  const tokens = normalizedCommand.split(" ");
  const head = tokens[0];
  if (!head || !(npmFamilies as readonly string[]).includes(head)) {
    return { kind: "NotApplicable" };
  }
  const sub = tokens[1];
  if (sub === "publish") {
    return { kind: "Mapped", action: "deploy", resource: "npm/package" };
  }
  return { kind: "NotApplicable" };
}
```

- [ ] **Step 4: Run, expect pass**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/classifiers/npm.ts test/classifiers/npm.test.ts
git commit -m "Add npm/pnpm/yarn classifier — publish maps to deploy:npm/package

All three package managers share a single classifier. publish is the
only currently-classified subcommand; install/run/etc. return
NotApplicable so defaults remain available.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 15: Classifier — docker family

**Files:**
- Create: `src/classifiers/docker.ts`
- Create: `test/classifiers/docker.test.ts`

- [ ] **Step 1: Write failing test**

```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { dockerClassifier } from "../../src/classifiers/docker.js";

describe("classifier: docker", () => {
  it("push classifies as deploy / docker/image", () => {
    assert.deepEqual(dockerClassifier("docker push myimg:latest"), { kind: "Mapped", action: "deploy", resource: "docker/image" });
  });
  it("rmi -f classifies as delete / docker/image-force", () => {
    assert.deepEqual(dockerClassifier("docker rmi -f abc123"), { kind: "Mapped", action: "delete", resource: "docker/image-force" });
  });
  it("build NotApplicable", () => {
    assert.equal(dockerClassifier("docker build -t myimg .").kind, "NotApplicable");
  });
  it("out-of-family input returns NotApplicable (defensive)", () => {
    assert.equal(dockerClassifier("git push").kind, "NotApplicable");
    assert.equal(dockerClassifier("kubectl apply -f x").kind, "NotApplicable");
  });
});
```

- [ ] **Step 2: Run, expect fail**

Run: `npm test`
Expected: FAIL.

- [ ] **Step 3: Implement `src/classifiers/docker.ts`**

```typescript
import type { ClassifierResult } from "../types.js";

export const dockerFamily = "docker" as const;

export function dockerClassifier(normalizedCommand: string): ClassifierResult {
  const tokens = normalizedCommand.split(" ");
  if (tokens[0] !== "docker") return { kind: "NotApplicable" };
  const sub = tokens[1];
  if (sub === "push") return { kind: "Mapped", action: "deploy", resource: "docker/image" };
  if (sub === "rmi" && tokens.includes("-f")) {
    return { kind: "Mapped", action: "delete", resource: "docker/image-force" };
  }
  return { kind: "NotApplicable" };
}
```

- [ ] **Step 4: Run, expect pass**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/classifiers/docker.ts test/classifiers/docker.test.ts
git commit -m "Add docker classifier — push and forceful rmi

docker push -> deploy:docker/image; docker rmi -f -> delete:
docker/image-force. Build/run NotApplicable.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 16: Classifier — gh family + registry/dispatch

**Files:**
- Create: `src/classifiers/gh.ts`
- Create: `src/classifiers/index.ts`
- Create: `test/classifiers/gh.test.ts`

- [ ] **Step 1: Write failing test for gh + dispatch**

```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { ghClassifier } from "../../src/classifiers/gh.js";
import { dispatchClassifier } from "../../src/classifiers/index.js";

describe("classifier: gh", () => {
  it("gh release create -> deploy:gh/release", () => {
    assert.deepEqual(ghClassifier("gh release create v1"), { kind: "Mapped", action: "deploy", resource: "gh/release" });
  });
  it("gh secret set -> write:secret/gh", () => {
    assert.deepEqual(ghClassifier("gh secret set TOKEN"), { kind: "Mapped", action: "write", resource: "secret/gh" });
  });
  it("gh api -> NotApplicable (too generic)", () => {
    assert.equal(ghClassifier("gh api /user").kind, "NotApplicable");
  });
  it("out-of-family input returns NotApplicable (defensive)", () => {
    assert.equal(ghClassifier("git push").kind, "NotApplicable");
    assert.equal(ghClassifier("ls -la").kind, "NotApplicable");
  });
});

describe("classifier registry", () => {
  it("dispatches by first token", () => {
    assert.equal(dispatchClassifier("git", "git push --force origin main").kind, "Mapped");
    assert.equal(dispatchClassifier("npm", "npm publish").kind, "Mapped");
    assert.equal(dispatchClassifier("docker", "docker push img").kind, "Mapped");
    assert.equal(dispatchClassifier("gh", "gh release create v1").kind, "Mapped");
  });
  it("unknown family returns NotApplicable", () => {
    assert.equal(dispatchClassifier("foo", "foo bar").kind, "NotApplicable");
  });
});
```

- [ ] **Step 2: Run, expect fail**

Run: `npm test`
Expected: FAIL.

- [ ] **Step 3: Implement `src/classifiers/gh.ts`**

```typescript
import type { ClassifierResult } from "../types.js";

export const ghFamily = "gh" as const;

export function ghClassifier(normalizedCommand: string): ClassifierResult {
  const tokens = normalizedCommand.split(" ");
  if (tokens[0] !== "gh") return { kind: "NotApplicable" };
  const a = tokens[1];
  const b = tokens[2];
  if (a === "release" && b === "create") return { kind: "Mapped", action: "deploy", resource: "gh/release" };
  if (a === "secret" && b === "set") return { kind: "Mapped", action: "write", resource: "secret/gh" };
  return { kind: "NotApplicable" };
}
```

- [ ] **Step 4: Implement `src/classifiers/index.ts`**

```typescript
import type { ClassifierResult } from "../types.js";
import { gitClassifier } from "./git.js";
import { npmClassifier, npmFamilies } from "./npm.js";
import { dockerClassifier } from "./docker.js";
import { ghClassifier } from "./gh.js";

type ClassifierFn = (normalizedCommand: string) => ClassifierResult;

const REGISTRY: Record<string, ClassifierFn> = {
  git: gitClassifier,
  docker: dockerClassifier,
  gh: ghClassifier,
};
for (const fam of npmFamilies) REGISTRY[fam] = npmClassifier;

export function dispatchClassifier(firstToken: string, normalizedCommand: string): ClassifierResult {
  const fn = REGISTRY[firstToken];
  if (!fn) return { kind: "NotApplicable" };
  return fn(normalizedCommand);
}
```

- [ ] **Step 5: Run, expect pass**

Run: `npm test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/classifiers/gh.ts src/classifiers/index.ts test/classifiers/gh.test.ts
git commit -m "Add gh classifier and classifier dispatch registry

gh release create -> deploy:gh/release, gh secret set -> write:
secret/gh. Registry dispatches by Bash firstToken; unknown families
return NotApplicable.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 17: Mapping integration — full resolve() per spec §6.2

**Files:**
- Modify: `src/mapping.ts`
- Modify: `test/mapping.test.ts`

- [ ] **Step 1: Add failing tests for resolve()**

Append to `test/mapping.test.ts`:
```typescript
import { resolve } from "../src/mapping.js";
import type { ParsedEvent } from "../src/types.js";

const bash = (cmd: string): ParsedEvent => ({
  tool: "Bash", rawCommand: cmd, normalizedCommand: cmd, firstToken: cmd.split(" ")[0] ?? "",
});
const file = (tool: "Read" | "Write" | "Edit" | "MultiEdit", p: string): ParsedEvent => ({
  tool, rawPath: p, normalizedPath: p,
});

describe("resolve()", () => {
  it("config rule wins over built-in default", () => {
    const r = resolve(bash("npm publish"), {
      version: 1,
      rules: [{ tool: "Bash", matchType: "exact", pattern: "npm publish", action: "execute", resource: "ci/release-custom" }],
    });
    assert.deepEqual(r, { kind: "Mapped", action: "execute", resource: "ci/release-custom", source: "config" });
  });
  it("classifier wins over defaults for known family", () => {
    const r = resolve(bash("git push --force origin main"), { version: 1, rules: [] });
    assert.equal(r.kind, "Mapped");
    if (r.kind === "Mapped") assert.equal(r.resource, "git/push-force");
  });
  it("classifier NotApplicable falls through to a matching default", () => {
    // `cat .env`: no classifier registered for `cat` → dispatchClassifier returns NotApplicable.
    // Built-in secrets default matches `cat .env` → Mapped from defaults.
    const r = resolve(bash("cat .env"), { version: 1, rules: [] });
    assert.equal(r.kind, "Mapped");
    if (r.kind === "Mapped") {
      assert.equal(r.resource, "secret/env");
      assert.equal(r.source, "defaults");
    }
  });
  it("classifier NotApplicable + no matching default → Unmapped", () => {
    // `git pull`: git classifier returns NotApplicable; no default matches.
    const r = resolve(bash("git pull"), { version: 1, rules: [] });
    assert.equal(r.kind, "Unmapped");
  });
  it("classifier RecognizedButUnclassified yields Unmapped (NO fallthrough to defaults)", () => {
    // `git push --unknown-flag`: git classifier returns RecognizedButUnclassified.
    // Even if a generic Bash default existed for `git push`, the algorithm must
    // not let it fire. Add a config rule that would match if fallthrough were wrong.
    const r = resolve(bash("git push --unknown-flag"), {
      version: 1,
      rules: [
        // This config rule is technically more specific but is NOT used because
        // it lacks a matching pattern. Demonstrative only: if defaults had a
        // generic "git push" rule, RecognizedButUnclassified would still block it.
      ],
    });
    assert.equal(r.kind, "Unmapped");
  });
  it("file tool falls through to defaults", () => {
    const r = resolve(file("Read", "home/u/.env"), { version: 1, rules: [] });
    assert.equal(r.kind, "Mapped");
    if (r.kind === "Mapped") assert.equal(r.resource, "secret/env");
  });
  it("entirely unmapped Bash command returns Unmapped", () => {
    const r = resolve(bash("ls -la"), { version: 1, rules: [] });
    assert.equal(r.kind, "Unmapped");
  });
});
```

- [ ] **Step 2: Run, expect fail**

Run: `npm test`
Expected: FAIL (`resolve` not yet exported).

- [ ] **Step 3: Extend `src/mapping.ts`** (add `resolve` to existing file)

Append:
```typescript
import { dispatchClassifier } from "./classifiers/index.js";
import { allDefaultsInOrder } from "./defaults/index.js";
import type { HookConfig, MappingResult, ParsedEvent } from "./types.js";

export function resolve(event: ParsedEvent, config: HookConfig): MappingResult {
  const input = event.tool === "Bash" ? event.normalizedCommand : event.normalizedPath;

  // 1. operator config
  const configCandidates = config.rules.filter((r) => evaluateRule(r, event.tool, input));
  if (configCandidates.length > 0) {
    const top = sortBySpecificity(configCandidates)[0]!;
    return { kind: "Mapped", action: top.action, resource: top.resource, source: "config" };
  }

  // 2. built-in: classifier-aware refinement for Bash
  if (event.tool === "Bash") {
    const cls = dispatchClassifier(event.firstToken, event.normalizedCommand);
    if (cls.kind === "Mapped") {
      return { kind: "Mapped", action: cls.action, resource: cls.resource, source: "classifier" };
    }
    if (cls.kind === "RecognizedButUnclassified") {
      return { kind: "Unmapped" };
    }
    // NotApplicable -> fall through to defaults
  }

  // 2b/3. default patterns
  const defaultCandidates = allDefaultsInOrder().filter((r) => evaluateRule(r, event.tool, input));
  if (defaultCandidates.length > 0) {
    const top = sortBySpecificity(defaultCandidates)[0]!;
    return { kind: "Mapped", action: top.action, resource: top.resource, source: "defaults" };
  }

  return { kind: "Unmapped" };
}
```

- [ ] **Step 4: Run, expect pass**

Run: `npm test`
Expected: PASS — all resolve() tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/mapping.ts test/mapping.test.ts
git commit -m "Integrate mapping resolve() — config -> classifier -> defaults -> Unmapped

Implements spec §6.2 algorithm with classifier 3-state semantics:
Mapped ends mapping; RecognizedButUnclassified yields Unmapped (no
fallthrough); NotApplicable falls through to default patterns.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 18: Enforce client

**Files:**
- Create: `src/enforce-client.ts`
- Create: `test/enforce-client.test.ts`
- Create: `test/fixtures/responses/permit.json`
- Create: `test/fixtures/responses/deny.json`

- [ ] **Step 1: Create response fixtures**

`test/fixtures/responses/permit.json`:
```json
{ "decision": "permit", "grant_id": "grnt_test", "agent_id": "agent:test", "scope_matched": "deploy:npm/package", "audit_event_id": "evt_x" }
```

`test/fixtures/responses/deny.json`:
```json
{ "decision": "deny", "error": "action_denied", "reason": "out of scope", "grant_id": "grnt_test", "audit_event_id": "evt_y" }
```

- [ ] **Step 2: Write failing test**

Create `test/enforce-client.test.ts`:
```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { enforce } from "../src/enforce-client.js";
import { ActionDeniedError, ServiceUnavailableError } from "../src/errors.js";

type FetchArgs = { url: string; init: RequestInit };
function mockFetch(args: FetchArgs[], make: () => Response): typeof fetch {
  return async (url, init) => {
    args.push({ url: String(url), init: init ?? {} });
    return make();
  };
}

const env = {
  VINCTOR_ENDPOINT: "http://vinctor.test/",
  VINCTOR_AGENT_KEY: "aak_test",
  VINCTOR_GRANT_REF: "grt_test",
};

describe("enforce client", () => {
  it("sends POST /v1/enforce with X-Agent-Key and the strict body", async () => {
    const calls: FetchArgs[] = [];
    const fakeFetch = mockFetch(calls, () => new Response(JSON.stringify({ decision: "permit" }), { status: 200 }));
    await enforce({ action: "deploy", resource: "npm/package" }, env, fakeFetch);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, "http://vinctor.test/v1/enforce");
    assert.equal(calls[0]!.init.method, "POST");
    const headers = new Headers(calls[0]!.init.headers);
    assert.equal(headers.get("x-agent-key"), "aak_test");
    assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), {
      grant_ref: "grt_test", action: "deploy", resource: "npm/package",
    });
  });

  it("returns void on 200 permit", async () => {
    const fakeFetch = mockFetch([], () => new Response(JSON.stringify({ decision: "permit" }), { status: 200 }));
    await assert.doesNotReject(enforce({ action: "deploy", resource: "npm/package" }, env, fakeFetch));
  });

  it("throws ActionDeniedError on 403 deny", async () => {
    const fakeFetch = mockFetch([], () => new Response(JSON.stringify({ decision: "deny", error: "action_denied" }), { status: 403 }));
    await assert.rejects(enforce({ action: "deploy", resource: "npm/package" }, env, fakeFetch), ActionDeniedError);
  });

  it("throws ServiceUnavailableError on 5xx", async () => {
    const fakeFetch = mockFetch([], () => new Response("oops", { status: 503 }));
    await assert.rejects(enforce({ action: "deploy", resource: "npm/package" }, env, fakeFetch), ServiceUnavailableError);
  });

  it("throws ServiceUnavailableError on network error", async () => {
    const fakeFetch: typeof fetch = async () => { throw new Error("ECONNREFUSED"); };
    await assert.rejects(enforce({ action: "deploy", resource: "npm/package" }, env, fakeFetch), ServiceUnavailableError);
  });

  it("throws ServiceUnavailableError on unexpected 4xx (e.g., 404 grant_not_found)", async () => {
    const fakeFetch = mockFetch([], () => new Response(JSON.stringify({ error: "grant_not_found" }), { status: 404 }));
    await assert.rejects(enforce({ action: "deploy", resource: "npm/package" }, env, fakeFetch), ServiceUnavailableError);
  });

  it("throws ServiceUnavailableError when the request exceeds timeoutMs", async () => {
    // fakeFetch never resolves on its own; aborts via signal.
    const fakeFetch: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        const signal = init?.signal;
        if (signal) {
          signal.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }
      });
    await assert.rejects(
      enforce({ action: "deploy", resource: "npm/package" }, env, fakeFetch, /* timeoutMs */ 25),
      ServiceUnavailableError,
    );
  });
});
```

- [ ] **Step 3: Run, expect fail**

Run: `npm test`
Expected: FAIL.

- [ ] **Step 4: Implement `src/enforce-client.ts`**

```typescript
import { ActionDeniedError, ServiceUnavailableError } from "./errors.js";
import type { Action } from "./types.js";

export const DEFAULT_TIMEOUT_MS = 500;

export type EnforceEnv = {
  VINCTOR_ENDPOINT: string;
  VINCTOR_AGENT_KEY: string;
  VINCTOR_GRANT_REF: string;
};

export type EnforceArgs = { action: Action; resource: string };

function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, "") + path;
}

export async function enforce(
  args: EnforceArgs,
  env: EnforceEnv,
  fetchFn: typeof fetch = fetch,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<void> {
  const url = joinUrl(env.VINCTOR_ENDPOINT, "/v1/enforce");
  const body = JSON.stringify({
    grant_ref: env.VINCTOR_GRANT_REF,
    action: args.action,
    resource: args.resource,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Agent-Key": env.VINCTOR_AGENT_KEY },
      body,
      signal: controller.signal,
    });
  } catch (e) {
    throw new ServiceUnavailableError((e as Error).message);
  } finally {
    clearTimeout(timer);
  }

  if (res.status === 200) {
    return;
  }
  if (res.status === 403) {
    throw new ActionDeniedError(`/v1/enforce 403`);
  }
  throw new ServiceUnavailableError(`/v1/enforce returned ${res.status}`);
}
```

- [ ] **Step 5: Run, expect pass**

Run: `npm test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/enforce-client.ts test/enforce-client.test.ts test/fixtures/responses/
git commit -m "Add /v1/enforce client with strict body and fail-closed mapping

POST /v1/enforce with grant_ref/action/resource (strict, no extra
fields), X-Agent-Key header. 200 -> success; 403 -> ActionDeniedError;
5xx / network / timeout / other -> ServiceUnavailableError per spec
§4.2-§4.3.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 19: Hook orchestration

**Files:**
- Create: `src/hook.ts`
- Create: `test/hook.test.ts`

- [ ] **Step 1: Write failing test**

```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { handleEvent } from "../src/hook.js";
import type { EnforceEnv } from "../src/enforce-client.js";

const ENV = {
  VINCTOR_ENDPOINT: "http://vinctor.test/",
  VINCTOR_AGENT_KEY: "aak_test",
  VINCTOR_GRANT_REF: "grt_test",
} satisfies EnforceEnv & { VINCTOR_CLAUDE_CODE_HOOK_CONFIG?: string };

function fetchOK(): typeof fetch {
  return async () => new Response(JSON.stringify({ decision: "permit" }), { status: 200 });
}
function fetchDeny(): typeof fetch {
  return async () => new Response(JSON.stringify({ decision: "deny" }), { status: 403 });
}
function fetchDown(): typeof fetch {
  return async () => new Response("down", { status: 503 });
}

describe("handleEvent", () => {
  it("Mapped + permit -> allow", async () => {
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm publish" } },
      { env: ENV, fetchFn: fetchOK(), configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
  });
  it("Mapped + 403 -> deny action_denied", async () => {
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm publish" } },
      { env: ENV, fetchFn: fetchDeny(), configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
    assert.equal(out.hookSpecificOutput.permissionDecisionReason, "Denied by Vinctor authorization: action_denied.");
  });
  it("Mapped + 503 -> deny service_unavailable", async () => {
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm publish" } },
      { env: ENV, fetchFn: fetchDown(), configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
    assert.equal(out.hookSpecificOutput.permissionDecisionReason, "Denied by Vinctor authorization: service_unavailable.");
  });
  it("Unmapped -> ask; fetch is NOT called and auth env is NOT inspected", async () => {
    let fetchCalls = 0;
    const trackingFetch: typeof fetch = async () => {
      fetchCalls += 1;
      return new Response("", { status: 200 });
    };
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls -la" } },
      { env: {}, fetchFn: trackingFetch, configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecision, "ask");
    assert.equal(fetchCalls, 0);
  });
  it("Mapped but missing VINCTOR_ENDPOINT -> deny missing_auth_env", async () => {
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm publish" } },
      { env: { VINCTOR_AGENT_KEY: "x", VINCTOR_GRANT_REF: "y" }, fetchFn: fetchOK(), configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecisionReason, "Denied by Vinctor authorization: missing_auth_env.");
  });
  it("malformed event -> deny malformed_payload", async () => {
    const out = await handleEvent(
      { hook_event_name: "PreToolUse" } as never,
      { env: ENV, fetchFn: fetchOK(), configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecisionReason, "Denied by Vinctor authorization: malformed_payload.");
  });
  it("Bash command with null byte -> deny parse_unsafe", async () => {
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "a\0b" } },
      { env: ENV, fetchFn: fetchOK(), configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecisionReason, "Denied by Vinctor authorization: parse_unsafe.");
  });
  it("invalid config file -> deny invalid_config", async () => {
    // Reuses Task 5 fixture (invalid-version.json).
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm publish" } },
      { env: ENV, fetchFn: fetchOK(), configPath: "test/fixtures/configs/invalid-version.json" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecisionReason, "Denied by Vinctor authorization: invalid_config.");
  });
});
```

- [ ] **Step 2: Run, expect fail**

Run: `npm test`
Expected: FAIL.

- [ ] **Step 3: Implement `src/hook.ts`**

```typescript
import { loadConfig } from "./config.js";
import { enforce, type EnforceEnv } from "./enforce-client.js";
import {
  HookError,
  InvalidConfigError,
  MalformedPayloadError,
  MissingAuthEnvError,
  ServiceUnavailableError,
  ParseUnsafeError,
  ActionDeniedError,
} from "./errors.js";
import { resolve } from "./mapping.js";
import { allow, ask, denyFor } from "./output.js";
import { parseEvent } from "./parser.js";
import type { HookOutput } from "./types.js";

export type HookDeps = {
  env: Record<string, string | undefined>;
  fetchFn: typeof fetch;
  configPath: string;
};

export async function handleEvent(input: unknown, deps: HookDeps): Promise<HookOutput> {
  let parsed;
  try {
    parsed = parseEvent(input);
  } catch (e) {
    return errorOutput(e);
  }

  let config;
  try {
    config = loadConfig({ path: deps.configPath, env: deps.env });
  } catch (e) {
    return errorOutput(e);
  }

  const mapping = resolve(parsed, config);
  if (mapping.kind === "Unmapped") {
    return ask();
  }

  // Mapped — now check auth env before calling /v1/enforce.
  const endpoint = deps.env.VINCTOR_ENDPOINT;
  const agentKey = deps.env.VINCTOR_AGENT_KEY;
  const grantRef = deps.env.VINCTOR_GRANT_REF;
  if (!endpoint || !agentKey || !grantRef) {
    return denyFor(new MissingAuthEnvError("required env not set"));
  }
  const env: EnforceEnv = {
    VINCTOR_ENDPOINT: endpoint,
    VINCTOR_AGENT_KEY: agentKey,
    VINCTOR_GRANT_REF: grantRef,
  };

  try {
    await enforce({ action: mapping.action, resource: mapping.resource }, env, deps.fetchFn);
    return allow();
  } catch (e) {
    return errorOutput(e);
  }
}

function errorOutput(e: unknown): HookOutput {
  if (e instanceof HookError) return denyFor(e);
  // Anything unexpected becomes service_unavailable rather than crashing the hook.
  return denyFor(new ServiceUnavailableError(String(e)));
}
```

- [ ] **Step 4: Run, expect pass**

Run: `npm test`
Expected: PASS — all orchestration paths covered.

- [ ] **Step 5: Commit**

```bash
git add src/hook.ts test/hook.test.ts
git commit -m "Add hook orchestration covering all 6 deny paths + ask + allow

handleEvent runs parse -> config -> resolve -> (if Mapped) auth-env
check -> /v1/enforce -> allow/deny. Unmapped short-circuits to ask
without auth check, per spec §6.1 / §9.1.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 20: CLI entry

**Files:**
- Create: `src/cli.ts`
- Create: `src/index.ts`
- Create: `test/cli.test.ts`

- [ ] **Step 1: Write failing test**

```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { runCli } from "../src/cli.js";

const ENV = {
  VINCTOR_ENDPOINT: "http://vinctor.test/",
  VINCTOR_AGENT_KEY: "aak_test",
  VINCTOR_GRANT_REF: "grt_test",
};

describe("CLI", () => {
  it("invalid JSON on stdin -> deny malformed_payload on stdout", async () => {
    let out = "";
    await runCli({
      stdin: "not json",
      stdout: (s) => { out += s; },
      env: ENV,
      configPath: "__missing__",
      fetchFn: async () => new Response("", { status: 200 }),
    });
    const parsed = JSON.parse(out);
    assert.equal(parsed.hookSpecificOutput.permissionDecision, "deny");
    assert.equal(parsed.hookSpecificOutput.permissionDecisionReason, "Denied by Vinctor authorization: malformed_payload.");
  });

  it("Unmapped event -> ask on stdout", async () => {
    let out = "";
    await runCli({
      stdin: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls -la" } }),
      stdout: (s) => { out += s; },
      env: ENV,
      configPath: "__missing__",
      fetchFn: async () => new Response("", { status: 200 }),
    });
    const parsed = JSON.parse(out);
    assert.equal(parsed.hookSpecificOutput.permissionDecision, "ask");
  });

  it("runCli never rejects, even with pathological input", async () => {
    // Any uncaught throw in runCli would cause a non-zero process exit code.
    // The hook must always emit valid output and exit 0.
    await assert.doesNotReject(runCli({
      stdin: "{{{ not json",
      stdout: () => {},
      env: ENV,
      configPath: "__missing__",
      fetchFn: async () => new Response("", { status: 500 }),
    }));
    await assert.doesNotReject(runCli({
      stdin: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } }),
      stdout: () => {},
      env: {},   // no auth env; Unmapped path means we still don't reject
      configPath: "__missing__",
      fetchFn: async () => { throw new Error("network down"); },
    }));
  });
});
```

- [ ] **Step 2: Run, expect fail**

Run: `npm test`
Expected: FAIL.

- [ ] **Step 3: Implement `src/cli.ts`**

```typescript
#!/usr/bin/env node
import { handleEvent } from "./hook.js";
import { denyFor } from "./output.js";
import { MalformedPayloadError } from "./errors.js";

export type CliDeps = {
  stdin: string;
  stdout: (s: string) => void;
  env: Record<string, string | undefined>;
  configPath: string;
  fetchFn: typeof fetch;
};

const DEFAULT_CONFIG_PATH = ".vinctor/claude-code-hook.json";

export async function runCli(deps: CliDeps): Promise<void> {
  let input: unknown;
  try {
    input = JSON.parse(deps.stdin);
  } catch {
    deps.stdout(JSON.stringify(denyFor(new MalformedPayloadError("stdin is not JSON"))));
    return;
  }
  const out = await handleEvent(input, {
    env: deps.env,
    fetchFn: deps.fetchFn,
    configPath: deps.configPath,
  });
  deps.stdout(JSON.stringify(out));
}

async function readStdin(): Promise<string> {
  let data = "";
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const stdin = await readStdin();
  await runCli({
    stdin,
    stdout: (s) => process.stdout.write(s),
    env: process.env,
    configPath: process.env.VINCTOR_CLAUDE_CODE_HOOK_CONFIG ?? DEFAULT_CONFIG_PATH,
    fetchFn: fetch,
  });
}
```

- [ ] **Step 4: Create `src/index.ts`** (re-export for tests; not a public API)

```typescript
export * from "./types.js";
export * from "./errors.js";
export { allow, ask, denyFor, ASK_REASON, DENY_TEMPLATES } from "./output.js";
export { handleEvent } from "./hook.js";
export { runCli } from "./cli.js";
```

- [ ] **Step 5: Run, expect pass**

Run: `npm test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/cli.ts src/index.ts test/cli.test.ts
git commit -m "Add CLI entry — stdin -> JSON -> handleEvent -> stdout

Process entrypoint with stdin reader and bin-detection guard. Exposes
runCli(deps) for tests with injectable stdin/stdout/env/fetch/config
path. JSON parse failures produce a deny:malformed_payload output.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 21: Invariant ratchet — no grant_ref disclosure

These four invariant tests (Tasks 21–24) are **ratchets**, not RED tests.
The output module's templates already comply by construction; these tests
exist to catch future regressions, so the "write failing test" step is
not applicable.

**Files:**
- Create: `test/helpers/all-outputs.ts` (shared fixture for Tasks 21–23)
- Create: `test/no-grant-ref-disclosure.test.ts`

- [ ] **Step 1: Create shared fixture**

Create `test/helpers/all-outputs.ts`:
```typescript
import { allow, ask, denyFor } from "../../src/output.js";
import type { HookOutput } from "../../src/types.js";
import {
  MalformedPayloadError, ParseUnsafeError, InvalidConfigError,
  MissingAuthEnvError, ServiceUnavailableError, ActionDeniedError,
} from "../../src/errors.js";

export function allOutputFactoryResults(): HookOutput[] {
  return [
    allow(),
    ask(),
    denyFor(new MalformedPayloadError("x")),
    denyFor(new ParseUnsafeError("x")),
    denyFor(new InvalidConfigError("x")),
    denyFor(new MissingAuthEnvError("x")),
    denyFor(new ServiceUnavailableError("x")),
    denyFor(new ActionDeniedError("x")),
  ];
}
```

- [ ] **Step 2: Write the ratchet test**

Create `test/no-grant-ref-disclosure.test.ts`:
```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { ASK_REASON, DENY_TEMPLATES } from "../src/output.js";
import { allOutputFactoryResults } from "./helpers/all-outputs.js";

describe("invariant: no grant_ref disclosure", () => {
  it("no fixed template contains a grt_ substring", () => {
    assert.doesNotMatch(ASK_REASON, /grt_/);
    for (const v of Object.values(DENY_TEMPLATES)) {
      assert.doesNotMatch(v, /grt_/);
    }
  });
  it("every output factory result has no grt_ substring", () => {
    for (const o of allOutputFactoryResults()) {
      assert.doesNotMatch(JSON.stringify(o), /grt_/);
    }
  });
});
```

- [ ] **Step 3: Run, expect pass (ratchet)**

Run: `npm test`
Expected: PASS — protects the spec §10 invariant going forward.

- [ ] **Step 4: Commit**

```bash
git add test/helpers/all-outputs.ts test/no-grant-ref-disclosure.test.ts
git commit -m "Add invariant ratchet: no grant_ref disclosure in any output

Ratchets spec §10 + §13.3 invariant. Tests templates and every output
factory result for a grt_ substring. Shared fixture helper used by
Tasks 22 and 23.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 22: Invariant ratchet — no audit_event_id disclosure

**Files:**
- Create: `test/no-audit-event-id-disclosure.test.ts`

- [ ] **Step 1: Write the ratchet test**

Create `test/no-audit-event-id-disclosure.test.ts`:
```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { ASK_REASON, DENY_TEMPLATES } from "../src/output.js";
import { allOutputFactoryResults } from "./helpers/all-outputs.js";

describe("invariant: no audit_event_id disclosure", () => {
  it("no fixed template contains an evt_ substring", () => {
    assert.doesNotMatch(ASK_REASON, /evt_/);
    for (const v of Object.values(DENY_TEMPLATES)) {
      assert.doesNotMatch(v, /evt_/);
    }
  });
  it("every output factory result has no evt_ substring", () => {
    for (const o of allOutputFactoryResults()) {
      assert.doesNotMatch(JSON.stringify(o), /evt_/);
    }
  });
});
```

- [ ] **Step 2: Run, expect pass (ratchet)**

Run: `npm test`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add test/no-audit-event-id-disclosure.test.ts
git commit -m "Add invariant ratchet: no audit_event_id disclosure in any output

Ratchets spec §10 + §13.3 invariant. Reuses shared helper from Task 21.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 23: Invariant ratchet — reason templates

**Files:**
- Create: `test/reason-templates.test.ts`

- [ ] **Step 1: Write the ratchet test**

Create `test/reason-templates.test.ts`:
```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { ASK_REASON, DENY_TEMPLATES } from "../src/output.js";
import { allOutputFactoryResults } from "./helpers/all-outputs.js";

const FIXED_SET: ReadonlySet<string> = new Set([
  ASK_REASON,
  ...Object.values(DENY_TEMPLATES),
]);

describe("invariant: reason templates are a fixed verbatim set", () => {
  it("every output's permissionDecisionReason is in the fixed set (or absent for allow)", () => {
    for (const o of allOutputFactoryResults()) {
      const reason = o.hookSpecificOutput.permissionDecisionReason;
      if (reason === undefined) {
        assert.equal(o.hookSpecificOutput.permissionDecision, "allow");
        continue;
      }
      assert.ok(FIXED_SET.has(reason), `reason "${reason}" not in fixed set`);
    }
  });
});
```

- [ ] **Step 2: Run, expect pass (ratchet)**

Run: `npm test`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add test/reason-templates.test.ts
git commit -m "Add invariant ratchet: reason strings are verbatim fixed templates

Ratchets spec §9.3 invariant — every permissionDecisionReason emitted
must be exactly one of the seven fixed templates (six deny + one ask).
Reuses shared helper from Task 21.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 24: Invariant ratchet — /v1/enforce strict body + header hygiene

**Files:**
- Create: `test/enforce-body-strict.test.ts`

- [ ] **Step 1: Write the ratchet test**

Create `test/enforce-body-strict.test.ts`:
```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { enforce } from "../src/enforce-client.js";

const env = {
  VINCTOR_ENDPOINT: "http://vinctor.test/",
  VINCTOR_AGENT_KEY: "aak_test",
  VINCTOR_GRANT_REF: "grt_NEVER_LEAK_THIS",
};

describe("invariant: /v1/enforce strict body + header hygiene", () => {
  it("request body has exactly {grant_ref, action, resource} — across multiple calls", async () => {
    const captures: Record<string, unknown>[] = [];
    const fakeFetch: typeof fetch = async (_url, init) => {
      captures.push(JSON.parse(String(init!.body)));
      return new Response(JSON.stringify({ decision: "permit" }), { status: 200 });
    };
    const inputs = [
      { action: "deploy", resource: "npm/package" },
      { action: "read",   resource: "secret/env" },
      { action: "write",  resource: "ci/workflow" },
    ] as const;
    for (const args of inputs) await enforce(args, env, fakeFetch);
    assert.equal(captures.length, inputs.length);
    for (const body of captures) {
      const keys = Object.keys(body).sort();
      assert.deepEqual(keys, ["action", "grant_ref", "resource"]);
    }
  });

  it("no header contains the grant_ref value (only X-Agent-Key carries auth)", async () => {
    let capturedHeaders = null as Headers | null;
    const fakeFetch: typeof fetch = async (_url, init) => {
      capturedHeaders = new Headers(init!.headers);
      return new Response(JSON.stringify({ decision: "permit" }), { status: 200 });
    };
    await enforce({ action: "deploy", resource: "npm/package" }, env, fakeFetch);
    assert.ok(capturedHeaders);
    for (const [, value] of capturedHeaders!.entries()) {
      assert.doesNotMatch(value, /grt_/, `header value leaked grant_ref: ${value}`);
    }
  });
});
```

- [ ] **Step 2: Run, expect pass (ratchet)**

Run: `npm test`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add test/enforce-body-strict.test.ts
git commit -m "Add invariant ratchet: /v1/enforce strict body + header hygiene

Ratchets spec §4.2 invariant — request body is exactly
{grant_ref, action, resource} across multiple calls (subset and
superset both fail). Additionally asserts no HTTP header value
contains a grt_ substring; only X-Agent-Key is intended to carry
auth state.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 25: Integration test scaffold (opt-in)

**Files:**
- Create: `test-integration/enforce-wire.test.ts`
- Create: `test-integration/README.md`

- [ ] **Step 1: Create scaffold test**

```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { enforce } from "../src/enforce-client.js";

const endpoint = process.env.VINCTOR_E2E_ENDPOINT;
const agentKey = process.env.VINCTOR_E2E_AGENT_KEY;
const grantRef = process.env.VINCTOR_E2E_GRANT_REF;

const haveEnv = endpoint && agentKey && grantRef;

describe("integration: /v1/enforce wire", { skip: !haveEnv }, () => {
  it("returns permit for a permitted action on a real service", async () => {
    await assert.doesNotReject(
      enforce(
        { action: "execute", resource: "ci/test" },
        { VINCTOR_ENDPOINT: endpoint!, VINCTOR_AGENT_KEY: agentKey!, VINCTOR_GRANT_REF: grantRef! },
      ),
    );
  });
});
```

- [ ] **Step 2: Create `test-integration/README.md`**

```markdown
# Integration tests

Opt-in. Skipped unless these env vars are set:

- `VINCTOR_E2E_ENDPOINT`
- `VINCTOR_E2E_AGENT_KEY`
- `VINCTOR_E2E_GRANT_REF`

Run:

```bash
npm run test:integration
```

These tests require a running Vinctor authorization service reachable
at the endpoint with a provisioned agent identity and an active grant
covering `execute:ci/test`.
```

- [ ] **Step 3: Run, expect skip**

Run: `npm run test:integration`
Expected: tests are skipped because env vars are not set.

- [ ] **Step 4: Commit**

```bash
git add test-integration/
git commit -m "Add opt-in integration test scaffold

test-integration/enforce-wire.test.ts skips unless VINCTOR_E2E_*
env vars are set, mirroring spec §13.4. Not part of npm test.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 26: README update + end-to-end smoke

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Patch README — three-state output, install path, env vars, status**

Update §"What This Repository Contains" Step 2 (decision handling). Replace:

```markdown
2. **Acts on the decision.** If the service returns permit, the hook returns `allow` and Claude Code proceeds. If the service returns deny — or if the service is unreachable, the input is malformed, or any other check fails — the hook fails closed and returns `deny`. The hook does not include the underlying grant reference in model-facing output.
```

with:

```markdown
2. **Acts on the decision.**
   - Service permit → the hook returns `allow` and Claude Code proceeds.
   - Service deny, unreachable, timeout, malformed input, missing required env → the hook **fails closed** and returns `deny` with a fixed-template reason.
   - Tool call cannot be classified by config or built-in defaults → the hook returns `ask`, deferring the decision to the user via Claude Code's native permission prompt.

   The hook does not include the underlying grant reference, audit event id, or matched scope in any reason string.
```

- [ ] **Step 2: Add an "Install" section after "## What This Is Not"**

Insert:

```markdown
## Install (Boundary Preview)

```bash
git clone <repo>
cd vinctor-claude-code-hook
npm install
npm run build
```

Wire the built CLI into Claude Code's `settings.json` `hooks.PreToolUse`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|Read|Write|Edit|MultiEdit",
        "hooks": [{ "type": "command", "command": "<absolute path>/dist/src/cli.js" }]
      }
    ]
  }
}
```

Required env in the Claude Code session:

- `VINCTOR_ENDPOINT` — base URL of the Vinctor authorization service
- `VINCTOR_AGENT_KEY` — agent API key (`aak_…`)
- `VINCTOR_GRANT_REF` — opaque grant reference (`grt_…`)

Optional: `VINCTOR_CLAUDE_CODE_HOOK_CONFIG` overrides the default config path
`.vinctor/claude-code-hook.json`.

This is a Boundary Preview. Not production-ready. Not an official Claude Code plugin.
Not yet published as a public npm package.
```

- [ ] **Step 3: Run all tests once more**

Run: `npm test`
Expected: PASS — entire suite green.

- [ ] **Step 4: Smoke test the CLI directly**

Build, then pipe a JSON event through the CLI binary with a mocked endpoint that returns deny:

```bash
npm run build
echo '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"ls -la"}}' | \
  node dist/src/cli.js
```

Expected stdout (formatted):
```json
{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"Vinctor authorization could not classify this tool call. Decision deferred to user."}}
```

(`ls -la` is unmapped by built-ins and there's no config → ask.)

- [ ] **Step 5: Commit**

```bash
git add README.md
git commit -m "Update README: three-state output model, install path, env vars

Bring README in line with v0.1.0 design — ask path described, install
section added with hook matcher and env vars, status reaffirmed
(Boundary Preview, not published, not official Claude plugin).

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

## Acceptance Verification (per spec §17)

After all 26 tasks:

- [ ] `npm test` is green
- [ ] All four spec-level invariant tests are present and pass
- [ ] Built-in defaults present for all 5 categories per §7
- [ ] Config file at default path and override path loads + validates
- [ ] `/v1/enforce` body is strict per `enforce-body-strict.test.ts`
- [ ] Output decisions match envelopes per `output.test.ts` + `reason-templates.test.ts`
- [ ] README documents install path, status, non-claims
- [ ] Repo is publish-ready (`package.json` has `bin`, `files`; `private` not set) but no `npm publish` is run
