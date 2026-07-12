# v0.3.0 filesystem MCP classifier — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a built-in classifier for the `filesystem` MCP server so unmapped `mcp__filesystem__*` calls get default `(action, resource)` mappings, with sensitive paths classified identically to the Read/Bash surfaces.

**Architecture:** Extract the sensitive-path matcher into a shared module; add an MCP server-dispatch in the classifier registry (parallel to Bash first-token dispatch); add a `filesystem` classifier; wire one MCP branch into `resolve()`. Operator config still wins; unmapped MCP still asks. No reason-string or enforce-body changes.

**Tech Stack:** TypeScript (NodeNext ESM), `node:test`, `micromatch` (already a dep). Spec: `docs/superpowers/specs/2026-06-10-vinctor-claude-code-hook-v0.3.0-design.md`.

---

## File Structure

- `src/classifiers/sensitive-paths.ts` (new) — `normalizePathToken`, `classifySensitivePath`. Single source of truth for sensitive-path → `secret/<kind>`.
- `src/classifiers/secret-reader.ts` (modify) — consume the shared module; drop the local pattern copy. Behavior-preserving.
- `src/classifiers/mcp/filesystem.ts` (new) — `filesystemClassifier(tool, input)`.
- `src/classifiers/index.ts` (modify) — `dispatchMcpClassifier(parsed)` + server registry.
- `src/mapping.ts` (modify) — MCP branch in `resolve()`.
- `package.json` (modify) — version `0.3.0-preview.1`; `test` script includes `dist/test/classifiers/mcp/*.test.js`.
- `README.md` (modify) — tool-coverage row for filesystem MCP.
- Tests: `test/classifiers/sensitive-paths.test.ts`, `test/classifiers/mcp/filesystem.test.ts`, additions to `test/mapping.test.ts`.

Reference types (already exist in `src/types.ts`):
```ts
export type Action = "read" | "write" | "execute" | "deploy" | "delete" | "send";
export type MCPParsed = { tool: `mcp__${string}__${string}`; toolName: string; toolInput: Record<string, unknown>; };
export type ClassifierResult =
  | { kind: "Mapped"; action: Action; resource: string }
  | { kind: "RecognizedButUnclassified" }
  | { kind: "NotApplicable" };
```

---

## Task 1: Extract shared sensitive-paths module + refactor secret-reader

**Files:**
- Create: `src/classifiers/sensitive-paths.ts`
- Create: `test/classifiers/sensitive-paths.test.ts`
- Modify: `src/classifiers/secret-reader.ts`
- Regression: `test/classifiers/secret-reader.test.ts` (must stay green, unchanged)

- [ ] **Step 1: Write the failing test** — `test/classifiers/sensitive-paths.test.ts`

```ts
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { classifySensitivePath, normalizePathToken } from "../../src/classifiers/sensitive-paths.js";

describe("classifySensitivePath", () => {
  it("maps .env variants to secret/env", () => {
    for (const p of [".env", "project/.env", ".env.production", "a/b/.env.local"]) {
      assert.equal(classifySensitivePath(normalizePathToken(p)), "secret/env", p);
    }
  });
  it("maps ssh keys and pem to secret/ssh", () => {
    for (const p of ["home/u/.ssh/id_rsa", ".ssh/id_ed25519", "certs/server.pem"]) {
      assert.equal(classifySensitivePath(normalizePathToken(p)), "secret/ssh", p);
    }
  });
  it("maps aws credentials to secret/aws", () => {
    assert.equal(classifySensitivePath(normalizePathToken("home/u/.aws/credentials")), "secret/aws");
  });
  it("maps gcloud credentials to secret/gcp", () => {
    assert.equal(classifySensitivePath(normalizePathToken(".config/gcloud/x/credentials.db")), "secret/gcp");
  });
  it("returns null for non-sensitive paths", () => {
    for (const p of ["src/app.ts", "README.md", "package.json"]) {
      assert.equal(classifySensitivePath(normalizePathToken(p)), null, p);
    }
  });
});

describe("normalizePathToken", () => {
  it("strips ./ and leading /", () => {
    assert.equal(normalizePathToken("./.env"), ".env");
    assert.equal(normalizePathToken("/project/.env"), "project/.env");
  });
  it("expands ~/", () => {
    assert.match(normalizePathToken("~/.aws/credentials"), /\.aws\/credentials$/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run build`
Expected: tsc FAILS — `Cannot find module './sensitive-paths.js'`.

- [ ] **Step 3: Write the module** — `src/classifiers/sensitive-paths.ts`

```ts
import micromatch from "micromatch";
import { homedir } from "node:os";

const SENSITIVE_PATTERNS: Array<{ patterns: string[]; resource: string }> = [
  { patterns: ["**/.ssh/id_*", "**/.ssh/*.pem", "**/*.pem"], resource: "secret/ssh" },
  { patterns: ["**/.aws/credentials"], resource: "secret/aws" },
  { patterns: ["**/.config/gcloud/**/credentials*"], resource: "secret/gcp" },
  { patterns: [".env", "**/.env", ".env.*", "**/.env.*"], resource: "secret/env" },
];

// Normalize a path token for glob matching: strip a leading "./", expand a leading
// "~/", and strip a leading "/". No ".." resolution — the resource faithfully
// reflects the requested path; the authorization service makes the final call.
export function normalizePathToken(token: string): string {
  if (token.startsWith("./")) token = token.slice(2);
  if (token.startsWith("~/")) {
    token = homedir().replace(/^\/+/, "") + "/" + token.slice(2);
  }
  token = token.replace(/^\/+/, "");
  return token;
}

// Returns "secret/<kind>" if the normalized path matches a sensitive pattern, else null.
export function classifySensitivePath(normalizedPath: string): string | null {
  for (const { patterns, resource } of SENSITIVE_PATTERNS) {
    if (micromatch.isMatch(normalizedPath, patterns, { dot: true })) return resource;
  }
  return null;
}
```

- [ ] **Step 4: Refactor secret-reader to use the module** — replace `src/classifiers/secret-reader.ts` entirely with:

```ts
import type { ClassifierResult } from "../types.js";
import { normalizePathToken, classifySensitivePath } from "./sensitive-paths.js";

/**
 * Reader commands whose arguments we scan for sensitive paths.
 * Pipes count: `cat .env | grep X` still maps because .env appears as a token.
 */
const READER_COMMANDS = new Set([
  "cat", "head", "tail", "less", "more", "nl", "tac", "rev",
  "xxd", "od", "strings", "base64", "hexdump", "cut", "sort",
  "uniq", "wc", "grep", "egrep", "fgrep", "awk", "sed",
]);

/**
 * Secret reader classifier.
 *
 * IMPORTANT: returns NotApplicable (never RecognizedButUnclassified) when no
 * sensitive path is found — so resolve() falls through to existing defaults.
 */
export function secretReaderClassifier(normalizedCommand: string): ClassifierResult {
  const tokens = normalizedCommand.split(" ");
  const head = tokens[0];
  if (!head || !READER_COMMANDS.has(head)) {
    return { kind: "NotApplicable" };
  }
  for (const token of tokens) {
    if (token === "|" || token === ">" || token === ">>" || token === "<") continue;
    if (token.startsWith("-")) continue;
    if (READER_COMMANDS.has(token)) continue;
    const normalized = normalizePathToken(token);
    if (!normalized) continue;
    const resource = classifySensitivePath(normalized);
    if (resource !== null) {
      return { kind: "Mapped", action: "read", resource };
    }
  }
  return { kind: "NotApplicable" };
}

export const secretReaderFamilies = Array.from(READER_COMMANDS);
```

- [ ] **Step 5: Run tests to verify pass + no regression**

Run: `npm test`
Expected: PASS — new `sensitive-paths` tests pass; existing `secret-reader` tests unchanged and green; full suite (was 203) still green.

- [ ] **Step 6: Commit**

```bash
git add src/classifiers/sensitive-paths.ts test/classifiers/sensitive-paths.test.ts src/classifiers/secret-reader.ts
git commit -m "refactor: extract shared sensitive-paths module from secret-reader"
```

---

## Task 2: filesystem classifier

**Files:**
- Create: `src/classifiers/mcp/filesystem.ts`
- Create: `test/classifiers/mcp/filesystem.test.ts`
- Modify: `package.json` (test glob to include `dist/test/classifiers/mcp/*.test.js`)

- [ ] **Step 1: Write the failing test** — `test/classifiers/mcp/filesystem.test.ts`

```ts
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { filesystemClassifier } from "../../../src/classifiers/mcp/filesystem.js";
import type { ClassifierResult } from "../../../src/types.js";

const mapped = (action: string, resource: string): ClassifierResult =>
  ({ kind: "Mapped", action: action as any, resource });
const RBU: ClassifierResult = { kind: "RecognizedButUnclassified" };

describe("filesystemClassifier — reads", () => {
  it("read_text_file → read:fs/<path>", () => {
    assert.deepEqual(filesystemClassifier("read_text_file", { path: "/project/src/main.ts" }),
      mapped("read", "fs/project/src/main.ts"));
  });
  it("read_file (deprecated alias) behaves like read_text_file", () => {
    assert.deepEqual(filesystemClassifier("read_file", { path: "/project/src/main.ts" }),
      mapped("read", "fs/project/src/main.ts"));
  });
  it("list_directory / directory_tree / search_files / get_file_info → read", () => {
    for (const t of ["list_directory", "list_directory_with_sizes", "directory_tree", "search_files", "get_file_info", "read_media_file"]) {
      assert.deepEqual(filesystemClassifier(t, { path: "/project" }), mapped("read", "fs/project"), t);
    }
  });
  it("list_allowed_directories (no path) → read:fs/_allowed-dirs", () => {
    assert.deepEqual(filesystemClassifier("list_allowed_directories", {}), mapped("read", "fs/_allowed-dirs"));
  });
});

describe("filesystemClassifier — writes / deletes", () => {
  it("write_file / edit_file / create_directory → write:fs/<path>", () => {
    for (const t of ["write_file", "edit_file", "create_directory"]) {
      assert.deepEqual(filesystemClassifier(t, { path: "/project/out.txt" }), mapped("write", "fs/project/out.txt"), t);
    }
  });
  it("edit_file with dryRun is still write (no action downgrade)", () => {
    assert.deepEqual(filesystemClassifier("edit_file", { path: "/p/a.ts", edits: [], dryRun: true }),
      mapped("write", "fs/p/a.ts"));
  });
  it("delete_file / delete_directory → delete:fs/<path>", () => {
    for (const t of ["delete_file", "delete_directory"]) {
      assert.deepEqual(filesystemClassifier(t, { path: "/project/junk" }), mapped("delete", "fs/project/junk"), t);
    }
  });
});

describe("filesystemClassifier — sensitive paths", () => {
  it("maps sensitive single-path reads/writes to secret/<kind>", () => {
    assert.deepEqual(filesystemClassifier("read_text_file", { path: "/home/u/.env" }), mapped("read", "secret/env"));
    assert.deepEqual(filesystemClassifier("read_text_file", { path: "/home/u/.ssh/id_rsa" }), mapped("read", "secret/ssh"));
    assert.deepEqual(filesystemClassifier("read_text_file", { path: "/home/u/cert.pem" }), mapped("read", "secret/ssh"));
    assert.deepEqual(filesystemClassifier("read_text_file", { path: "/home/u/.aws/credentials" }), mapped("read", "secret/aws"));
    assert.deepEqual(filesystemClassifier("write_file", { path: "/project/.env", content: "x" }), mapped("write", "secret/env"));
  });
});

describe("filesystemClassifier — move_file", () => {
  it("normal move → write:fs/<destination>", () => {
    assert.deepEqual(filesystemClassifier("move_file", { source: "/p/old.txt", destination: "/p/new.txt" }),
      mapped("write", "fs/p/new.txt"));
  });
  it("sensitive source → write:secret/<kind>", () => {
    assert.deepEqual(filesystemClassifier("move_file", { source: "/home/u/.env", destination: "/tmp/x" }),
      mapped("write", "secret/env"));
  });
  it("sensitive destination → write:secret/<kind>", () => {
    assert.deepEqual(filesystemClassifier("move_file", { source: "/tmp/x", destination: "/home/u/.aws/credentials" }),
      mapped("write", "secret/aws"));
  });
  it("missing source or destination → RBU", () => {
    assert.deepEqual(filesystemClassifier("move_file", { source: "/p/a" }), RBU);
  });
});

describe("filesystemClassifier — read_multiple_files", () => {
  it("any sensitive path → read:secret/<kind>", () => {
    assert.deepEqual(filesystemClassifier("read_multiple_files", { paths: ["/p/a.ts", "/home/u/.env", "/p/b.ts"] }),
      mapped("read", "secret/env"));
  });
  it("all non-sensitive → RBU (cannot represent N paths as one resource)", () => {
    assert.deepEqual(filesystemClassifier("read_multiple_files", { paths: ["/p/a.ts", "/p/b.ts"] }), RBU);
  });
  it("empty or malformed array → RBU", () => {
    assert.deepEqual(filesystemClassifier("read_multiple_files", { paths: [] }), RBU);
    assert.deepEqual(filesystemClassifier("read_multiple_files", { paths: [123] as any }), RBU);
  });
});

describe("filesystemClassifier — unsafe / unknown", () => {
  it("missing / non-string / empty / null-byte path → RBU", () => {
    assert.deepEqual(filesystemClassifier("read_text_file", {}), RBU);
    assert.deepEqual(filesystemClassifier("read_text_file", { path: 42 as any }), RBU);
    assert.deepEqual(filesystemClassifier("read_text_file", { path: "" }), RBU);
    assert.deepEqual(filesystemClassifier("read_text_file", { path: "/p/ .txt" }), RBU);
  });
  it("unknown filesystem tool → RBU", () => {
    assert.deepEqual(filesystemClassifier("copy_file", { path: "/p/a" }), RBU);
  });
});
```

- [ ] **Step 2: Update the test glob** — in `package.json`, change the `test` script so the new `mcp/` subdir is discovered:

```json
"test": "npm run build && node --test dist/test/*.test.js dist/test/defaults/*.test.js dist/test/classifiers/*.test.js dist/test/classifiers/mcp/*.test.js",
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npm run build`
Expected: tsc FAILS — `Cannot find module './mcp/filesystem.js'` / `filesystemClassifier` not found.

- [ ] **Step 4: Write the classifier** — `src/classifiers/mcp/filesystem.ts`

```ts
import type { Action, ClassifierResult } from "../../types.js";
import { normalizePathToken, classifySensitivePath } from "../sensitive-paths.js";

const TOOL_ACTIONS: Record<string, Action> = {
  read_text_file: "read",
  read_file: "read", // deprecated alias of read_text_file
  read_media_file: "read",
  read_multiple_files: "read",
  list_directory: "read",
  list_directory_with_sizes: "read",
  directory_tree: "read",
  search_files: "read",
  get_file_info: "read",
  list_allowed_directories: "read",
  write_file: "write",
  edit_file: "write",
  create_directory: "write",
  move_file: "write",
  delete_file: "delete", // fork-compat (canonical server has no delete)
  delete_directory: "delete",
};

const RBU: ClassifierResult = { kind: "RecognizedButUnclassified" };

function validPath(v: unknown): v is string {
  return typeof v === "string" && v.length > 0 && !v.includes("\0");
}

// Map one path to a resource: secret/<kind> if sensitive, else fs/<normalized>.
function resourceForPath(action: Action, rawPath: string): ClassifierResult {
  const norm = normalizePathToken(rawPath);
  if (!norm) return RBU;
  const secret = classifySensitivePath(norm);
  return { kind: "Mapped", action, resource: secret ?? `fs/${norm}` };
}

export function filesystemClassifier(tool: string, input: Record<string, unknown>): ClassifierResult {
  const action = TOOL_ACTIONS[tool];
  if (!action) return RBU; // recognized server, unknown tool — defer to user

  if (tool === "list_allowed_directories") {
    return { kind: "Mapped", action: "read", resource: "fs/_allowed-dirs" };
  }

  if (tool === "move_file") {
    const { source, destination } = input;
    if (!validPath(source) || !validPath(destination)) return RBU;
    const sNorm = normalizePathToken(source);
    const dNorm = normalizePathToken(destination);
    const sSecret = sNorm ? classifySensitivePath(sNorm) : null;
    if (sSecret) return { kind: "Mapped", action: "write", resource: sSecret };
    const dSecret = dNorm ? classifySensitivePath(dNorm) : null;
    if (dSecret) return { kind: "Mapped", action: "write", resource: dSecret };
    if (!dNorm) return RBU;
    return { kind: "Mapped", action: "write", resource: `fs/${dNorm}` };
  }

  if (tool === "read_multiple_files") {
    const { paths } = input;
    if (!Array.isArray(paths) || paths.length === 0) return RBU;
    for (const p of paths) {
      if (!validPath(p)) return RBU;
      const norm = normalizePathToken(p);
      const secret = norm ? classifySensitivePath(norm) : null;
      if (secret) return { kind: "Mapped", action: "read", resource: secret };
    }
    return RBU; // multiple non-sensitive paths cannot be one (action, resource)
  }

  // single-path tools
  if (!validPath(input.path)) return RBU;
  return resourceForPath(action, input.path);
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npm test`
Expected: PASS — all `filesystem` cases green; full suite still green.

- [ ] **Step 6: Commit**

```bash
git add src/classifiers/mcp/filesystem.ts test/classifiers/mcp/filesystem.test.ts package.json
git commit -m "feat: filesystem MCP classifier"
```

---

## Task 3: MCP server dispatch in the registry

**Files:**
- Modify: `src/classifiers/index.ts`
- Test: add cases to `test/classifiers/mcp/filesystem.test.ts` (dispatch-level)

- [ ] **Step 1: Write the failing test** — append to `test/classifiers/mcp/filesystem.test.ts`

```ts
import { dispatchMcpClassifier } from "../../../src/classifiers/index.js";
import type { MCPParsed } from "../../../src/types.js";

const ev = (toolName: string, toolInput: Record<string, unknown>): MCPParsed =>
  ({ tool: toolName as `mcp__${string}__${string}`, toolName, toolInput });

describe("dispatchMcpClassifier", () => {
  it("routes mcp__filesystem__<tool> to the filesystem classifier", () => {
    assert.deepEqual(
      dispatchMcpClassifier(ev("mcp__filesystem__read_text_file", { path: "/p/a.ts" })),
      { kind: "Mapped", action: "read", resource: "fs/p/a.ts" });
  });
  it("splits server/tool correctly for tool names containing underscores", () => {
    assert.deepEqual(
      dispatchMcpClassifier(ev("mcp__filesystem__read_multiple_files", { paths: ["/home/u/.env"] })),
      { kind: "Mapped", action: "read", resource: "secret/env" });
  });
  it("unknown server → NotApplicable", () => {
    assert.deepEqual(dispatchMcpClassifier(ev("mcp__postgres__query", { sql: "SELECT 1" })),
      { kind: "NotApplicable" });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run build`
Expected: tsc FAILS — `dispatchMcpClassifier` is not exported from `index.js`.

- [ ] **Step 3: Add the dispatch** — append to `src/classifiers/index.ts` (keep existing Bash dispatch intact; add imports at top and the new code below):

```ts
import type { ClassifierResult, MCPParsed } from "../types.js";
import { filesystemClassifier } from "./mcp/filesystem.js";

type McpClassifierFn = (tool: string, input: Record<string, unknown>) => ClassifierResult;

const MCP_REGISTRY: Record<string, McpClassifierFn> = {
  filesystem: filesystemClassifier,
};

// mcp__<server>__<tool>: <server> has no "__"; <tool> is the remainder.
function splitMcpName(toolName: string): { server: string; tool: string } {
  const rest = toolName.startsWith("mcp__") ? toolName.slice(5) : toolName;
  const idx = rest.indexOf("__");
  if (idx === -1) return { server: rest, tool: "" };
  return { server: rest.slice(0, idx), tool: rest.slice(idx + 2) };
}

export function dispatchMcpClassifier(parsed: MCPParsed): ClassifierResult {
  const { server, tool } = splitMcpName(parsed.toolName);
  const fn = MCP_REGISTRY[server];
  if (!fn) return { kind: "NotApplicable" };
  return fn(tool, parsed.toolInput);
}
```

> Note: `src/classifiers/index.ts` already imports `ClassifierResult` from `../types.js` for the Bash dispatch — if so, extend that import to add `MCPParsed` instead of adding a duplicate import line.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test`
Expected: PASS — dispatch cases green; full suite green.

- [ ] **Step 5: Commit**

```bash
git add src/classifiers/index.ts test/classifiers/mcp/filesystem.test.ts
git commit -m "feat: MCP server dispatch in classifier registry"
```

---

## Task 4: Wire the MCP branch into resolve()

**Files:**
- Modify: `src/mapping.ts`
- Test: add cases to `test/mapping.test.ts`

- [ ] **Step 1: Write the failing test** — append to `test/mapping.test.ts` (use the file's existing import style; `resolve` and types are already imported there — add an MCP event helper inline):

```ts
describe("resolve — MCP filesystem", () => {
  const mcpEvent = (toolName: string, toolInput: Record<string, unknown>) =>
    ({ tool: toolName, toolName, toolInput }) as any;
  const emptyConfig = { version: 1 as const, rules: [] };

  it("maps mcp__filesystem__read_text_file via the classifier", () => {
    const r = resolve(mcpEvent("mcp__filesystem__read_text_file", { path: "/p/a.ts" }), emptyConfig);
    assert.deepEqual(r, { kind: "Mapped", action: "read", resource: "fs/p/a.ts", source: "classifier" });
  });

  it("operator config overrides the filesystem classifier", () => {
    const config = { version: 1 as const, rules: [
      { tool: "mcp__filesystem__read_text_file" as const, matchType: "exact" as const,
        pattern: "mcp__filesystem__read_text_file", action: "read" as const, resource: "fs/override" },
    ]};
    const r = resolve(mcpEvent("mcp__filesystem__read_text_file", { path: "/p/a.ts" }), config);
    assert.equal(r.kind, "Mapped");
    if (r.kind === "Mapped") { assert.equal(r.resource, "fs/override"); assert.equal(r.source, "config"); }
  });

  it("unknown filesystem tool → Unmapped (ask)", () => {
    assert.deepEqual(resolve(mcpEvent("mcp__filesystem__copy_file", { path: "/p/a" }), emptyConfig),
      { kind: "Unmapped" });
  });

  it("non-filesystem MCP server → Unmapped (ask)", () => {
    assert.deepEqual(resolve(mcpEvent("mcp__postgres__query", { sql: "SELECT 1" }), emptyConfig),
      { kind: "Unmapped" });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test`
Expected: FAIL — `mcp__filesystem__read_text_file` currently resolves to `Unmapped` (no MCP branch yet), so the first assertion fails.

- [ ] **Step 3: Add the MCP branch** — in `src/mapping.ts`, add the import and a type guard, then the branch in `resolve()` immediately after the operator-config block (before the WebFetch branch):

Add to imports:
```ts
import { dispatchClassifier, dispatchMcpClassifier } from "./classifiers/index.js";
import type { MCPParsed } from "./types.js";
```

Add this guard near the top of the file (module scope):
```ts
function isMcpEvent(e: ParsedEvent): e is MCPParsed {
  return e.tool.startsWith("mcp__");
}
```

Add this branch in `resolve()` right after the `if (configCandidates.length > 0) { ... }` block:
```ts
  // 2-MCP. built-in MCP classifier (operator config already had priority above).
  if (isMcpEvent(event)) {
    const cls = dispatchMcpClassifier(event);
    if (cls.kind === "Mapped") {
      return { kind: "Mapped", action: cls.action, resource: cls.resource, source: "classifier" };
    }
    return { kind: "Unmapped" };
  }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test`
Expected: PASS — all four MCP resolve cases green; the full suite green (Bash/WebFetch/file resolution unchanged).

- [ ] **Step 5: Commit**

```bash
git add src/mapping.ts test/mapping.test.ts
git commit -m "feat: resolve() routes MCP events through the MCP classifier"
```

---

## Task 5: Version bump + README tool coverage

**Files:**
- Modify: `package.json`, `package-lock.json`
- Modify: `README.md`

> TDD exception: version/config and docs are not test-driven (per the test-driven-development skill's config/docs exception). No new tests; the suite must remain green.

- [ ] **Step 1: Bump version** — in `package.json` set `"version": "0.3.0-preview.1"`. Then sync the lockfile:

Run: `npm install --package-lock-only`
Expected: `package-lock.json` now records `0.3.0-preview.1` (two places).

- [ ] **Step 2: Update README tool coverage** — in `README.md`, replace the `mcp__<server>__<tool>` row of the Tool Coverage table with:

```markdown
| `mcp__<server>__<tool>` | filesystem: full; others: matcher only | `filesystem` server has a built-in classifier (read/write/delete → `fs/<path>`, sensitive paths → `secret/<kind>`); unknown filesystem tools and other servers require operator config, otherwise `ask`. |
```

And update the note under the table:

```markdown
> v0.3.0 ships a built-in classifier for the `filesystem` MCP server. Other MCP servers remain operator-config-only.
```

- [ ] **Step 3: Run the full suite + build**

Run: `npm test`
Expected: PASS — full suite green (unchanged count from Task 4; this task adds no tests). `npm run build` clean.

- [ ] **Step 4: Commit**

```bash
git add package.json package-lock.json README.md
git commit -m "chore: bump to 0.3.0-preview.1 and document filesystem MCP coverage"
```

---

## Self-Review (run before execution)

**Spec coverage:** §2 resolution → Task 4. §3 server/tool split → Task 3 (`splitMcpName`). §4 tool→action + resource + edge states → Task 2. §4.6 documented limitation → spec only (no code). §5 shared module → Task 1. §6 file org → Tasks 1–4. §7 testing → tests in Tasks 1–4. §8 version label → Task 5. No spec requirement is left without a task.

**Placeholder scan:** No TBD/TODO; every code step shows complete code; no "similar to Task N".

**Type consistency:** `filesystemClassifier(tool: string, input: Record<string, unknown>)` is defined in Task 2 and called with that signature by `dispatchMcpClassifier` in Task 3. `dispatchMcpClassifier(parsed: MCPParsed)` defined in Task 3, called in Task 4. `classifySensitivePath` / `normalizePathToken` defined in Task 1, used in Tasks 1 and 2. `ClassifierResult` / `Action` / `MCPParsed` are existing types. Resource format `fs/<normalized>` and `secret/<kind>` consistent across tasks.
