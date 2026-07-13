# Vinctor Claude Code Hook v0.2.0 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement v0.2.0 ("Boundary Preview, continued") per `docs/superpowers/specs/2026-06-10-vinctor-claude-code-hook-v0.2.0-design.md`. Extend tool coverage to WebFetch, WebSearch, and MCP-style tools.

**Architecture:** Additive extension of v0.1.0. Existing modules grow rather than fork. URL parsing is factored into a new isolated module (`src/url.ts`). The mapping algorithm gets one new categorical branch (WebFetch universal mapping) and per-rule input string extraction supporting MCP `inputField`. The config schema gets one new optional field (`inputField`). No invariants relax; one new ratchet (`no-tool-input-disclosure`) is added.

**Tech Stack:** TypeScript (strict, `noUncheckedIndexedAccess`), Node ≥ 20, `node --test`, native `fetch` and `URL`, `micromatch`.

---

## Implementation Decisions (Pinned)

| Decision | Choice |
|---|---|
| WebFetch action verb | `send` (operator may override per-rule) |
| WebFetch resource shape | `net/internal/<host>` or `net/external/<host>`; strip query/fragment/userinfo; lowercase host; port dropped |
| Internal/external classification | localhost, 127.0.0.0/8, ::1, 10/8, 172.16/12, 192.168/16, fc00::/7, fe80::/10, 169.254/16, `*.local` are internal; everything else is external |
| WebSearch built-in | none; operator config or `Unmapped → ask` |
| MCP tool name representation | full `mcp__<server>__<tool>` string in existing `tool` field |
| `ToolName` type | template literal union (`\`mcp__${string}__${string}\``) |
| MCP `tool_input` matching | optional top-level `inputField` only; no JSONPath |
| MCP built-ins | none |
| MCP unsafe field (missing/non-string/null-byte) | rule treated as non-matching (NOT deny) |
| WebFetch URL parsing | `new URL()` strictly; failures → `parse_unsafe` |
| Backward compatibility | all v0.1.0 config files validate unchanged; all v0.1.0 tests pass unchanged |

---

## File Layout (Δ from v0.1.0)

```
package.json                              MODIFY: version 0.1.0-preview.1 → 0.2.0-preview.1
src/
  types.ts                                MODIFY: ToolName template literal; WebFetchParsed/WebSearchParsed/MCPParsed; Rule.inputField
  url.ts                                  CREATE: URL parsing + internal/external classification
  parser.ts                               MODIFY: WebFetch / WebSearch / MCP branches
  config.ts                               MODIFY: accept new tool names; validate inputField
  mapping.ts                              MODIFY: per-rule input extraction (getInputForRule); WebFetch universal mapping branch in resolve()

test/
  url.test.ts                             CREATE: URL parsing unit tests
  parser.test.ts                          MODIFY: append WebFetch / WebSearch / MCP cases
  config.test.ts                          MODIFY: append schema-extension cases (new tool names, inputField validation)
  mapping.test.ts                         MODIFY: append WebFetch universal / WebSearch / MCP cases
  hook.test.ts                            MODIFY: append integration cases for each new tool
  no-tool-input-disclosure.test.ts        CREATE: new spec-level invariant ratchet
  fixtures/events/
    webfetch-external.json                CREATE
    webfetch-internal.json                CREATE
    webfetch-bad-url.json                 CREATE
    websearch.json                        CREATE
    mcp-filesystem-read.json              CREATE
    mcp-github-issue.json                 CREATE
  fixtures/configs/
    webfetch-override.json                CREATE
    mcp-rules.json                        CREATE
    websearch-rule.json                   CREATE

README.md                                 MODIFY in final task: tool coverage section + matcher example
```

The plan uses the established npm scripts (`npm run build`, `npm test`).

---

## Tasks

### Task 1: Bump version, extend `ToolName` and add v0.2.0 type stubs

**Files:**
- Modify: `package.json`
- Modify: `src/types.ts`

- [ ] **Step 1: Bump package version**

Edit `package.json`:
```diff
- "version": "0.1.0-preview.1",
+ "version": "0.2.0-preview.1",
```

- [ ] **Step 2: Extend `src/types.ts`**

Replace the `SupportedTool` declaration block with the broader `ToolName` template-literal union. Keep `SupportedTool` exported (now as an alias of the v0.1.0 subset) so v0.1.0 imports continue to work.

Edit `src/types.ts`. Find:
```typescript
export type SupportedTool = "Bash" | "Read" | "Write" | "Edit" | "MultiEdit";
```
Replace with:
```typescript
export type V01Tool = "Bash" | "Read" | "Write" | "Edit" | "MultiEdit";
export type WebTool = "WebFetch" | "WebSearch";
export type MCPToolName = `mcp__${string}__${string}`;
export type ToolName = V01Tool | WebTool | MCPToolName;

// Back-compat alias for v0.1.0 imports
export type SupportedTool = V01Tool;
```

Find the `Rule` declaration:
```typescript
export type Rule = {
  tool: SupportedTool;
  matchType: MatchType;
  pattern: string;
  action: Action;
  resource: string;
};
```
Replace with:
```typescript
export type Rule = {
  tool: ToolName;
  matchType: MatchType;
  pattern: string;
  inputField?: string;
  action: Action;
  resource: string;
};
```

Find the `FileParsed` declaration:
```typescript
export type FileParsed = {
  tool: "Read" | "Write" | "Edit" | "MultiEdit";
  rawPath: string;
  normalizedPath: string;
};

export type ParsedEvent = BashParsed | FileParsed;
```
Append two new event types and widen `ParsedEvent`:
```typescript
export type FileParsed = {
  tool: "Read" | "Write" | "Edit" | "MultiEdit";
  rawPath: string;
  normalizedPath: string;
};

export type WebFetchParsed = {
  tool: "WebFetch";
  rawUrl: string;
  host: string;
  scope: "internal" | "external";
};

export type WebSearchParsed = {
  tool: "WebSearch";
  query: string;
};

export type MCPParsed = {
  tool: MCPToolName;
  toolName: string;
  toolInput: Record<string, unknown>;
};

export type ParsedEvent = BashParsed | FileParsed | WebFetchParsed | WebSearchParsed | MCPParsed;
```

- [ ] **Step 3: Build to verify**

Run: `npx tsc -p tsconfig.json`
Expected: clean (all v0.1.0 code still compiles because `SupportedTool` is now an alias).

- [ ] **Step 4: Run existing tests**

Run: `npm test`
Expected: 107 tests pass (all v0.1.0 tests, none broken by the additive type changes).

- [ ] **Step 5: Commit**

```bash
git add package.json src/types.ts
git commit -m "Bump to 0.2.0-preview.1 and extend ToolName / ParsedEvent

Add WebTool, MCPToolName template-literal type, broadened ToolName.
SupportedTool kept as an alias of V01Tool for v0.1.0 backward
compatibility. Extend ParsedEvent with WebFetchParsed,
WebSearchParsed, MCPParsed branches. Add optional inputField to Rule.

No behavior changes yet; this is the type foundation for v0.2.0
parser/config/mapping work.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 2: URL parsing module

**Files:**
- Create: `src/url.ts`
- Create: `test/url.test.ts`

- [ ] **Step 1: Write failing test**

Create `test/url.test.ts`:
```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { parseAndClassifyUrl } from "../src/url.js";
import { ParseUnsafeError } from "../src/errors.js";

describe("parseAndClassifyUrl — host classification", () => {
  it("classifies localhost as internal", () => {
    assert.deepEqual(
      parseAndClassifyUrl("http://localhost:8080/health"),
      { host: "localhost", scope: "internal" },
    );
  });
  it("classifies 127.0.0.1 / 127.x.x.x as internal", () => {
    assert.equal(parseAndClassifyUrl("http://127.0.0.1/x").scope, "internal");
    assert.equal(parseAndClassifyUrl("http://127.5.6.7/x").scope, "internal");
  });
  it("classifies RFC1918 private as internal", () => {
    assert.equal(parseAndClassifyUrl("http://10.0.0.1/x").scope, "internal");
    assert.equal(parseAndClassifyUrl("http://172.16.0.5/x").scope, "internal");
    assert.equal(parseAndClassifyUrl("http://172.31.255.1/x").scope, "internal");
    assert.equal(parseAndClassifyUrl("http://192.168.1.1/x").scope, "internal");
  });
  it("classifies 169.254.x.x link-local as internal", () => {
    assert.equal(parseAndClassifyUrl("http://169.254.0.1/x").scope, "internal");
  });
  it("classifies ::1 IPv6 loopback as internal", () => {
    assert.equal(parseAndClassifyUrl("http://[::1]/x").scope, "internal");
  });
  it("classifies fc00::/7 IPv6 ULA as internal", () => {
    assert.equal(parseAndClassifyUrl("http://[fc00::1]/x").scope, "internal");
    assert.equal(parseAndClassifyUrl("http://[fd12:3456::1]/x").scope, "internal");
  });
  it("classifies fe80::/10 IPv6 link-local as internal", () => {
    assert.equal(parseAndClassifyUrl("http://[fe80::1]/x").scope, "internal");
    assert.equal(parseAndClassifyUrl("http://[feb0::1]/x").scope, "internal");
  });
  it("classifies *.local as internal", () => {
    assert.equal(parseAndClassifyUrl("http://printer.local/x").scope, "internal");
    assert.equal(parseAndClassifyUrl("http://my-mac.LOCAL/x").scope, "internal");
  });
  it("classifies public hosts as external", () => {
    assert.equal(parseAndClassifyUrl("https://api.example.com/v1").scope, "external");
    assert.equal(parseAndClassifyUrl("https://8.8.8.8/").scope, "external");
    assert.equal(parseAndClassifyUrl("https://[2001:db8::1]/").scope, "external");
  });

  it("lowercases the host", () => {
    assert.equal(parseAndClassifyUrl("https://API.Example.COM/x").host, "api.example.com");
  });

  it("strips userinfo, query, and fragment from the host result", () => {
    const r = parseAndClassifyUrl("https://user:pass@api.example.com/v1?token=abc#section");
    assert.equal(r.host, "api.example.com");
    assert.equal(r.scope, "external");
    // No leakage of userinfo / query / fragment
    assert.doesNotMatch(JSON.stringify(r), /token/);
    assert.doesNotMatch(JSON.stringify(r), /pass/);
    assert.doesNotMatch(JSON.stringify(r), /section/);
  });

  it("throws ParseUnsafeError on unparseable URL", () => {
    assert.throws(() => parseAndClassifyUrl("not a url"), ParseUnsafeError);
  });
  it("throws ParseUnsafeError on URL with embedded null byte", () => {
    assert.throws(() => parseAndClassifyUrl("http://example\0.com/"), ParseUnsafeError);
  });
  it("throws ParseUnsafeError on missing host", () => {
    // file:// scheme; URL parses but hostname is empty.
    assert.throws(() => parseAndClassifyUrl("file:///etc/passwd"), ParseUnsafeError);
  });
});
```

- [ ] **Step 2: Run, expect fail**

Run: `npm test`
Expected: FAIL — `../src/url.js` cannot be resolved.

- [ ] **Step 3: Implement `src/url.ts`**

```typescript
import { ParseUnsafeError } from "./errors.js";

export type HostScope = "internal" | "external";

export type ParsedUrl = {
  host: string;
  scope: HostScope;
};

export function parseAndClassifyUrl(input: string): ParsedUrl {
  if (input.includes("\0")) {
    throw new ParseUnsafeError("URL contains null byte");
  }
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new ParseUnsafeError(`unparseable URL: ${input}`);
  }
  const rawHost = url.hostname.toLowerCase();
  if (!rawHost) {
    throw new ParseUnsafeError(`URL has no host: ${input}`);
  }
  // url.hostname strips brackets from IPv6, leaving e.g. "::1" or "fe80::1"
  return { host: rawHost, scope: classifyHost(rawHost) };
}

function classifyHost(host: string): HostScope {
  if (host === "localhost") return "internal";
  if (host.endsWith(".local")) return "internal";
  if (isLoopbackIPv4(host)) return "internal";
  if (isPrivateIPv4(host)) return "internal";
  if (isLinkLocalIPv4(host)) return "internal";
  if (isLoopbackIPv6(host)) return "internal";
  if (isUniqueLocalIPv6(host)) return "internal";
  if (isLinkLocalIPv6(host)) return "internal";
  return "external";
}

function isLoopbackIPv4(host: string): boolean {
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

function isPrivateIPv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function isLinkLocalIPv4(host: string): boolean {
  return /^169\.254\.\d{1,3}\.\d{1,3}$/.test(host);
}

function isLoopbackIPv6(host: string): boolean {
  // Matches "::1" or "0:0:...:1" canonicalizations. Node's URL leaves "::1" unchanged.
  return host === "::1" || /^(0:){7}1$/.test(host);
}

function isUniqueLocalIPv6(host: string): boolean {
  // fc00::/7 — first byte 1111110x, so first 2 hex chars are fc or fd.
  return /^f[cd][0-9a-f]{0,2}:/.test(host);
}

function isLinkLocalIPv6(host: string): boolean {
  // fe80::/10 — first 10 bits 1111111010, so first 16 bits are fe80..febf.
  return /^fe[89ab][0-9a-f]?:/.test(host);
}
```

- [ ] **Step 4: Run, expect pass**

Run: `npm test`
Expected: PASS — all url.test.ts assertions green.

- [ ] **Step 5: Commit**

```bash
git add src/url.ts test/url.test.ts
git commit -m "Add URL parsing + internal/external host classification

Single-purpose module: parseAndClassifyUrl strips userinfo/query/
fragment via URL(), lowercases host, classifies internal (localhost,
loopback, RFC1918, link-local, IPv6 loopback / ULA / link-local,
.local) vs external. Throws ParseUnsafeError on unparseable URL,
empty host, or embedded null byte.

Used by parser.ts (Task 3) and mapping.ts (Task 8) for WebFetch.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 3: Parser — WebFetch branch

**Files:**
- Modify: `src/parser.ts`
- Modify: `test/parser.test.ts`
- Create: `test/fixtures/events/webfetch-external.json`
- Create: `test/fixtures/events/webfetch-internal.json`
- Create: `test/fixtures/events/webfetch-bad-url.json`

- [ ] **Step 1: Create fixtures**

`test/fixtures/events/webfetch-external.json`:
```json
{
  "hook_event_name": "PreToolUse",
  "session_id": "session_test",
  "cwd": "/repo",
  "tool_name": "WebFetch",
  "tool_input": { "url": "https://api.example.com/v1/data?token=secret&foo=bar#section" },
  "tool_use_id": "toolu_test"
}
```

`test/fixtures/events/webfetch-internal.json`:
```json
{
  "hook_event_name": "PreToolUse",
  "session_id": "session_test",
  "cwd": "/repo",
  "tool_name": "WebFetch",
  "tool_input": { "url": "http://127.0.0.1:8080/health" },
  "tool_use_id": "toolu_test"
}
```

`test/fixtures/events/webfetch-bad-url.json`:
```json
{
  "hook_event_name": "PreToolUse",
  "session_id": "session_test",
  "cwd": "/repo",
  "tool_name": "WebFetch",
  "tool_input": { "url": "not a url" },
  "tool_use_id": "toolu_test"
}
```

- [ ] **Step 2: Add failing tests**

Append to `test/parser.test.ts`:
```typescript
describe("parser — WebFetch", () => {
  it("parses external URL, classifies, strips query/fragment from host", () => {
    const parsed = parseEvent(load("webfetch-external.json"));
    assert.equal(parsed.tool, "WebFetch");
    if (parsed.tool !== "WebFetch") throw new Error("unreachable");
    assert.equal(parsed.rawUrl, "https://api.example.com/v1/data?token=secret&foo=bar#section");
    assert.equal(parsed.host, "api.example.com");
    assert.equal(parsed.scope, "external");
  });
  it("parses internal URL", () => {
    const parsed = parseEvent(load("webfetch-internal.json"));
    if (parsed.tool !== "WebFetch") throw new Error("unreachable");
    assert.equal(parsed.host, "127.0.0.1");
    assert.equal(parsed.scope, "internal");
  });
  it("throws ParseUnsafeError on unparseable URL", () => {
    assert.throws(() => parseEvent(load("webfetch-bad-url.json")), ParseUnsafeError);
  });
  it("throws MalformedPayloadError when tool_input.url is missing", () => {
    assert.throws(
      () => parseEvent({
        hook_event_name: "PreToolUse",
        tool_name: "WebFetch",
        tool_input: {},
      }),
      MalformedPayloadError,
    );
  });
});
```

- [ ] **Step 3: Run, expect fail**

Run: `npm test`
Expected: FAIL on the four new tests.

- [ ] **Step 4: Implement parser branch**

In `src/parser.ts`, locate the `SUPPORTED_TOOLS` set and the `parseEvent` switch. Update as follows.

Replace the `SUPPORTED_TOOLS` set:
```typescript
const SUPPORTED_TOOLS: ReadonlySet<string> = new Set([
  "Bash",
  "Read",
  "Write",
  "Edit",
  "MultiEdit",
  "WebFetch",
  "WebSearch",
]);
```
(MCP tools are recognized separately by regex; see Task 5.)

Update the `parseEvent` function to dispatch the new tools. After the existing branches for Bash and file tools, add:
```typescript
  if (tool === "WebFetch") {
    return parseWebFetch(ev.tool_input);
  }
  if (tool === "WebSearch") {
    return parseWebSearch(ev.tool_input);
  }
```

Add the new helpers in the same file (below `parseFile`):
```typescript
import { parseAndClassifyUrl } from "./url.js";

function parseWebFetch(input: Record<string, unknown>): ParsedEvent {
  const rawUrl = input.url;
  if (typeof rawUrl !== "string") {
    throw new MalformedPayloadError("WebFetch tool_input.url is not a string");
  }
  const { host, scope } = parseAndClassifyUrl(rawUrl);
  return { tool: "WebFetch", rawUrl, host, scope };
}

function parseWebSearch(input: Record<string, unknown>): ParsedEvent {
  const query = input.query;
  if (typeof query !== "string") {
    throw new MalformedPayloadError("WebSearch tool_input.query is not a string");
  }
  return { tool: "WebSearch", query };
}
```

(Adjust the existing `tool_name` type guard so it accepts the broader `string` from the event but still rejects unknown values via `SUPPORTED_TOOLS`. MCP support is added in Task 5.)

- [ ] **Step 5: Run, expect pass**

Run: `npm test`
Expected: PASS — all parser tests including the new WebFetch ones.

- [ ] **Step 6: Commit**

```bash
git add src/parser.ts test/parser.test.ts test/fixtures/events/webfetch-*.json
git commit -m "Parser: add WebFetch branch with URL classification

parseEvent now accepts tool_name 'WebFetch' and produces a
WebFetchParsed via parseAndClassifyUrl (host + scope). Missing
tool_input.url -> malformed_payload. Unparseable URL -> parse_unsafe.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 4: Parser — WebSearch branch + fixtures

**Files:**
- Modify: `test/parser.test.ts`
- Create: `test/fixtures/events/websearch.json`

- [ ] **Step 1: Create fixture**

`test/fixtures/events/websearch.json`:
```json
{
  "hook_event_name": "PreToolUse",
  "session_id": "session_test",
  "cwd": "/repo",
  "tool_name": "WebSearch",
  "tool_input": { "query": "vinctor runtime authorization" },
  "tool_use_id": "toolu_test"
}
```

- [ ] **Step 2: Add tests**

Append to `test/parser.test.ts`:
```typescript
describe("parser — WebSearch", () => {
  it("parses a WebSearch event", () => {
    const parsed = parseEvent(load("websearch.json"));
    assert.equal(parsed.tool, "WebSearch");
    if (parsed.tool !== "WebSearch") throw new Error("unreachable");
    assert.equal(parsed.query, "vinctor runtime authorization");
  });
  it("throws MalformedPayloadError when tool_input.query is missing", () => {
    assert.throws(
      () => parseEvent({
        hook_event_name: "PreToolUse",
        tool_name: "WebSearch",
        tool_input: {},
      }),
      MalformedPayloadError,
    );
  });
});
```

- [ ] **Step 3: Run, expect pass**

Run: `npm test`
Expected: PASS — `parseWebSearch` was added in Task 3; these tests verify it.

- [ ] **Step 4: Commit**

```bash
git add test/parser.test.ts test/fixtures/events/websearch.json
git commit -m "Parser: tests + fixture for WebSearch branch

Verify parseWebSearch produces a WebSearchParsed and rejects missing
tool_input.query as malformed_payload. The parser branch itself was
added with WebFetch in the previous commit.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 5: Parser — MCP branch

**Files:**
- Modify: `src/parser.ts`
- Modify: `test/parser.test.ts`
- Create: `test/fixtures/events/mcp-filesystem-read.json`
- Create: `test/fixtures/events/mcp-github-issue.json`

- [ ] **Step 1: Create fixtures**

`test/fixtures/events/mcp-filesystem-read.json`:
```json
{
  "hook_event_name": "PreToolUse",
  "session_id": "session_test",
  "cwd": "/repo",
  "tool_name": "mcp__filesystem__read_file",
  "tool_input": { "path": "/etc/passwd" },
  "tool_use_id": "toolu_test"
}
```

`test/fixtures/events/mcp-github-issue.json`:
```json
{
  "hook_event_name": "PreToolUse",
  "session_id": "session_test",
  "cwd": "/repo",
  "tool_name": "mcp__github__create_issue",
  "tool_input": { "owner": "pkachuc", "repo": "vinctor-claude-code-hook", "title": "x", "body": "y" },
  "tool_use_id": "toolu_test"
}
```

- [ ] **Step 2: Add tests**

Append to `test/parser.test.ts`:
```typescript
describe("parser — MCP", () => {
  it("parses an MCP filesystem event", () => {
    const parsed = parseEvent(load("mcp-filesystem-read.json"));
    assert.equal(parsed.tool, "mcp__filesystem__read_file");
    if (!parsed.tool.startsWith("mcp__")) throw new Error("unreachable");
    if (parsed.tool === "Bash") throw new Error("unreachable");
    // MCPParsed branch
    if ("toolInput" in parsed) {
      assert.equal(parsed.toolName, "mcp__filesystem__read_file");
      assert.deepEqual(parsed.toolInput, { path: "/etc/passwd" });
    } else {
      throw new Error("expected MCPParsed branch");
    }
  });

  it("parses an MCP github event with multiple tool_input fields", () => {
    const parsed = parseEvent(load("mcp-github-issue.json"));
    if (!("toolInput" in parsed)) throw new Error("expected MCPParsed branch");
    assert.equal(parsed.toolName, "mcp__github__create_issue");
    assert.equal(parsed.toolInput.owner, "pkachuc");
    assert.equal(parsed.toolInput.repo, "vinctor-claude-code-hook");
  });

  it("rejects mcp__ prefix with empty server or tool segment", () => {
    assert.throws(
      () => parseEvent({
        hook_event_name: "PreToolUse",
        tool_name: "mcp____foo",
        tool_input: {},
      }),
      MalformedPayloadError,
    );
    assert.throws(
      () => parseEvent({
        hook_event_name: "PreToolUse",
        tool_name: "mcp__server__",
        tool_input: {},
      }),
      MalformedPayloadError,
    );
  });

  it("rejects non-mcp__ tool_name that is unsupported", () => {
    assert.throws(
      () => parseEvent({
        hook_event_name: "PreToolUse",
        tool_name: "Glob",
        tool_input: {},
      }),
      MalformedPayloadError,
    );
  });
});
```

- [ ] **Step 3: Run, expect fail**

Run: `npm test`
Expected: FAIL — parser does not yet accept MCP tool names.

- [ ] **Step 4: Update parser to recognize MCP tool names**

In `src/parser.ts`:

1. After the `SUPPORTED_TOOLS` check, add an MCP regex check. Replace the early validation block:
```typescript
  if (typeof ev.tool_name !== "string" || !SUPPORTED_TOOLS.has(ev.tool_name as SupportedTool)) {
    throw new MalformedPayloadError(`unsupported tool_name: ${String(ev.tool_name)}`);
  }
```
with:
```typescript
  if (typeof ev.tool_name !== "string") {
    throw new MalformedPayloadError(`unsupported tool_name: ${String(ev.tool_name)}`);
  }
  const isMcp = /^mcp__[^_][^_]*__[^_][^_]*.*$/.test(ev.tool_name);
  if (!SUPPORTED_TOOLS.has(ev.tool_name) && !isMcp) {
    throw new MalformedPayloadError(`unsupported tool_name: ${ev.tool_name}`);
  }
```

2. After the WebFetch/WebSearch branches in the dispatch, add an MCP branch:
```typescript
  if (isMcp) {
    return parseMcp(ev.tool_name, ev.tool_input);
  }
```

3. Add the helper at the bottom of the file:
```typescript
function parseMcp(toolName: string, toolInput: Record<string, unknown>): ParsedEvent {
  return {
    tool: toolName as `mcp__${string}__${string}`,
    toolName,
    toolInput,
  };
}
```

(Note: `tool` is the broader union now; the assertion narrows it to the MCP template literal branch. The parser does no further normalization of MCP tool_input — that is the operator's responsibility via inputField.)

- [ ] **Step 5: Run, expect pass**

Run: `npm test`
Expected: PASS — all tests including the new MCP cases.

- [ ] **Step 6: Commit**

```bash
git add src/parser.ts test/parser.test.ts test/fixtures/events/mcp-*.json
git commit -m "Parser: accept MCP-style tool names with verbatim tool_input

parseEvent now recognizes 'mcp__<server>__<tool>' (regex with
non-empty segments) and produces an MCPParsed with toolName + raw
toolInput. The hook does not normalize MCP tool_input; matching is
handled by config rules in Task 6.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 6: Config — extend tool name validation + `inputField`

**Files:**
- Modify: `src/config.ts`
- Modify: `test/config.test.ts`
- Create: `test/fixtures/configs/webfetch-override.json`
- Create: `test/fixtures/configs/websearch-rule.json`
- Create: `test/fixtures/configs/mcp-rules.json`

- [ ] **Step 1: Create fixtures**

`test/fixtures/configs/invalid-mcp-empty-server.json`:
```json
{ "version": 1, "rules": [ { "tool": "mcp____tool", "matchType": "exact", "pattern": "x", "action": "read", "resource": "x" } ] }
```

`test/fixtures/configs/invalid-mcp-empty-tool.json`:
```json
{ "version": 1, "rules": [ { "tool": "mcp__server__", "matchType": "exact", "pattern": "x", "action": "read", "resource": "x" } ] }
```

`test/fixtures/configs/invalid-input-field-bad-char.json`:
```json
{ "version": 1, "rules": [ { "tool": "mcp__x__y", "matchType": "exact", "pattern": "x", "inputField": "bad field", "action": "read", "resource": "x" } ] }
```

`test/fixtures/configs/invalid-input-field-empty.json`:
```json
{ "version": 1, "rules": [ { "tool": "mcp__x__y", "matchType": "exact", "pattern": "x", "inputField": "", "action": "read", "resource": "x" } ] }
```

`test/fixtures/configs/webfetch-override.json`:
```json
{
  "version": 1,
  "rules": [
    {
      "tool": "WebFetch",
      "matchType": "glob",
      "pattern": "docs.*.internal.com",
      "action": "read",
      "resource": "docs/internal"
    }
  ]
}
```

`test/fixtures/configs/websearch-rule.json`:
```json
{
  "version": 1,
  "rules": [
    {
      "tool": "WebSearch",
      "matchType": "prefix",
      "pattern": "company secret",
      "action": "send",
      "resource": "web/search/sensitive"
    }
  ]
}
```

`test/fixtures/configs/mcp-rules.json`:
```json
{
  "version": 1,
  "rules": [
    {
      "tool": "mcp__filesystem__read_file",
      "matchType": "glob",
      "pattern": "**/etc/**",
      "inputField": "path",
      "action": "read",
      "resource": "secret/etc"
    },
    {
      "tool": "mcp__github__create_issue",
      "matchType": "exact",
      "pattern": "vinctor-claude-code-hook",
      "inputField": "repo",
      "action": "write",
      "resource": "github/issue/vinctor"
    }
  ]
}
```

- [ ] **Step 2: Add failing tests**

Append to `test/config.test.ts`:
```typescript
describe("config — v0.2.0 tool name extensions", () => {
  it("loads a WebFetch override config", () => {
    const cfg = loadConfig({ path: "test/fixtures/configs/webfetch-override.json", env: {} });
    assert.equal(cfg.rules[0]!.tool, "WebFetch");
    assert.equal(cfg.rules[0]!.action, "read");
  });
  it("loads a WebSearch rule", () => {
    const cfg = loadConfig({ path: "test/fixtures/configs/websearch-rule.json", env: {} });
    assert.equal(cfg.rules[0]!.tool, "WebSearch");
  });
  it("loads MCP rules with inputField", () => {
    const cfg = loadConfig({ path: "test/fixtures/configs/mcp-rules.json", env: {} });
    assert.equal(cfg.rules.length, 2);
    assert.equal(cfg.rules[0]!.tool, "mcp__filesystem__read_file");
    assert.equal(cfg.rules[0]!.inputField, "path");
    assert.equal(cfg.rules[1]!.inputField, "repo");
  });

  it("rejects MCP tool name with empty server segment", () => {
    assert.throws(
      () => loadConfig({ path: "test/fixtures/configs/invalid-mcp-empty-server.json", env: {} }),
      InvalidConfigError,
    );
  });
  it("rejects MCP tool name with empty tool segment", () => {
    assert.throws(
      () => loadConfig({ path: "test/fixtures/configs/invalid-mcp-empty-tool.json", env: {} }),
      InvalidConfigError,
    );
  });
  it("rejects inputField containing characters outside [A-Za-z0-9_]", () => {
    assert.throws(
      () => loadConfig({ path: "test/fixtures/configs/invalid-input-field-bad-char.json", env: {} }),
      InvalidConfigError,
    );
  });
  it("rejects empty inputField", () => {
    assert.throws(
      () => loadConfig({ path: "test/fixtures/configs/invalid-input-field-empty.json", env: {} }),
      InvalidConfigError,
    );
  });
});
```

- [ ] **Step 3: Run, expect fail**

Run: `npm test`
Expected: FAIL — config validation does not yet accept the new tool name formats and `inputField`.

- [ ] **Step 4: Update `src/config.ts`**

In the rule validator:

1. Replace the `tool` validation:
```typescript
  if (typeof r.tool !== "string" || !VALID_TOOLS.has(r.tool as SupportedTool)) {
    throw new InvalidConfigError(`rules[${index}].tool invalid`);
  }
```
with:
```typescript
  if (typeof r.tool !== "string") {
    throw new InvalidConfigError(`rules[${index}].tool must be a string`);
  }
  const toolStr = r.tool;
  const v01Tools = new Set(["Bash", "Read", "Write", "Edit", "MultiEdit"]);
  const webTools = new Set(["WebFetch", "WebSearch"]);
  const isMcp = /^mcp__[^_][^_]*__[^_][^_]*.*$/.test(toolStr);
  if (!v01Tools.has(toolStr) && !webTools.has(toolStr) && !isMcp) {
    throw new InvalidConfigError(`rules[${index}].tool invalid: ${toolStr}`);
  }
```

2. Add `inputField` validation after the `resource` checks, before returning:
```typescript
  let inputField: string | undefined;
  if (r.inputField !== undefined) {
    if (typeof r.inputField !== "string" || r.inputField.length === 0) {
      throw new InvalidConfigError(`rules[${index}].inputField must be a non-empty string`);
    }
    if (!/^[A-Za-z0-9_]+$/.test(r.inputField)) {
      throw new InvalidConfigError(`rules[${index}].inputField must match [A-Za-z0-9_]+`);
    }
    inputField = r.inputField;
  }
```

3. Add `inputField` to the returned object:
```typescript
  return {
    tool: toolStr as Rule["tool"],
    matchType: r.matchType as MatchType,
    pattern: r.pattern,
    inputField,
    action: r.action as Action,
    resource: r.resource,
  };
```

(Imports: ensure `Rule`, `ToolName`, etc. compile. `Rule["tool"]` widens to `ToolName`.)

Also update `VALID_TOOLS` usage if it appears elsewhere — keep `SupportedTool` aliased and remove the now-unused constant if needed; or leave it; the implementer's call.

- [ ] **Step 5: Run, expect pass**

Run: `npm test`
Expected: PASS — config tests including the new ones.

- [ ] **Step 6: Commit**

```bash
git add src/config.ts test/config.test.ts test/fixtures/configs/webfetch-override.json test/fixtures/configs/websearch-rule.json test/fixtures/configs/mcp-rules.json test/fixtures/configs/invalid-input-field.json
git commit -m "Config: accept v0.2.0 tool names and validate optional inputField

Tool field now accepts WebFetch, WebSearch, or 'mcp__<server>__<tool>'
with non-empty segments, in addition to the v0.1.0 enum. Optional
inputField must match [A-Za-z0-9_]+ when present. Backward-compatible
for all v0.1.0 configs.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 7: Mapping — per-rule input extraction + MCP support

**Files:**
- Modify: `src/mapping.ts`
- Modify: `test/mapping.test.ts`

- [ ] **Step 1: Add failing tests**

Append to `test/mapping.test.ts`:
```typescript
describe("getInputForRule (v0.2.0)", () => {
  const dummy = (over: Partial<Rule>): Rule => ({
    tool: "Bash", matchType: "exact", pattern: "x", action: "execute", resource: "x", ...over,
  });

  it("Bash: returns normalizedCommand", () => {
    const ev = bash("npm publish");
    assert.equal(
      getInputForRule(dummy({ tool: "Bash" }), ev),
      "npm publish",
    );
  });
  it("file tool: returns normalizedPath", () => {
    const ev = file("Read", "repo/.env");
    assert.equal(getInputForRule(dummy({ tool: "Read" }), ev), "repo/.env");
  });

  it("WebFetch rule: returns the cleaned host", () => {
    const ev: ParsedEvent = { tool: "WebFetch", rawUrl: "https://api.example.com/x", host: "api.example.com", scope: "external" };
    assert.equal(getInputForRule(dummy({ tool: "WebFetch" }), ev), "api.example.com");
  });

  it("WebSearch rule: returns the query string", () => {
    const ev: ParsedEvent = { tool: "WebSearch", query: "company secret" };
    assert.equal(getInputForRule(dummy({ tool: "WebSearch" }), ev), "company secret");
  });

  it("MCP rule with no inputField: returns tool_name (always matches)", () => {
    const ev: ParsedEvent = { tool: "mcp__filesystem__read_file", toolName: "mcp__filesystem__read_file", toolInput: { path: "/etc/passwd" } };
    assert.equal(getInputForRule(dummy({ tool: "mcp__filesystem__read_file" }), ev), "mcp__filesystem__read_file");
  });

  it("MCP rule with inputField present + string value: returns that value", () => {
    const ev: ParsedEvent = { tool: "mcp__filesystem__read_file", toolName: "mcp__filesystem__read_file", toolInput: { path: "/etc/passwd" } };
    const rule = dummy({ tool: "mcp__filesystem__read_file", inputField: "path" });
    assert.equal(getInputForRule(rule, ev), "/etc/passwd");
  });

  it("MCP rule with inputField present but field missing: returns null (rule will not match)", () => {
    const ev: ParsedEvent = { tool: "mcp__filesystem__read_file", toolName: "mcp__filesystem__read_file", toolInput: {} };
    const rule = dummy({ tool: "mcp__filesystem__read_file", inputField: "path" });
    assert.equal(getInputForRule(rule, ev), null);
  });

  it("MCP rule with inputField present but field is non-string: returns null", () => {
    const ev: ParsedEvent = { tool: "mcp__filesystem__read_file", toolName: "mcp__filesystem__read_file", toolInput: { path: 123 } };
    const rule = dummy({ tool: "mcp__filesystem__read_file", inputField: "path" });
    assert.equal(getInputForRule(rule, ev), null);
  });

  it("MCP rule with inputField present but field contains null byte: returns null", () => {
    const ev: ParsedEvent = { tool: "mcp__filesystem__read_file", toolName: "mcp__filesystem__read_file", toolInput: { path: "a\0b" } };
    const rule = dummy({ tool: "mcp__filesystem__read_file", inputField: "path" });
    assert.equal(getInputForRule(rule, ev), null);
  });
});
```

(Imports at top of file: add `import { getInputForRule } from "../src/mapping.js";` after existing imports. Note `getInputForRule` is exported in the implementation step.)

- [ ] **Step 2: Run, expect fail**

Run: `npm test`
Expected: FAIL — `getInputForRule` not exported.

- [ ] **Step 3: Implement `getInputForRule` and update mapping**

In `src/mapping.ts`:

1. Add export at the top of the file:
```typescript
export function getInputForRule(rule: Rule, event: ParsedEvent): string | null {
  if (event.tool === "Bash") return event.normalizedCommand;
  if (event.tool === "Read" || event.tool === "Write" || event.tool === "Edit" || event.tool === "MultiEdit") {
    return event.normalizedPath;
  }
  if (event.tool === "WebFetch") return event.host;
  if (event.tool === "WebSearch") return event.query;
  // MCP
  if (event.tool.startsWith("mcp__")) {
    if (!rule.inputField) return event.toolName;
    const val = event.toolInput[rule.inputField];
    if (typeof val !== "string") return null;
    if (val.length === 0) return null;
    if (val.includes("\0")) return null;
    return val;
  }
  return null;
}
```

2. Update `resolve()` to use the helper. Replace the existing config filter line:
```typescript
  const configCandidates = config.rules.filter((r) => evaluateRule(r, event.tool, input));
```
with:
```typescript
  const configCandidates = config.rules.filter((r) => {
    if (r.tool !== event.tool) return false;
    const ruleInput = getInputForRule(r, event);
    if (ruleInput === null) return false;
    return evaluateRule(r, event.tool, ruleInput);
  });
```

(Existing `input` local can be dropped or repurposed for the Bash classifier dispatch step; ensure `event.firstToken` and `event.normalizedCommand` access for the classifier dispatch is unchanged.)

- [ ] **Step 4: Run, expect pass**

Run: `npm test`
Expected: PASS — all mapping tests, including the new `getInputForRule` cases.

- [ ] **Step 5: Commit**

```bash
git add src/mapping.ts test/mapping.test.ts
git commit -m "Mapping: extract rule input per-event via getInputForRule

Centralize the per-rule decision of 'what string to match against'
into one helper. Bash uses normalizedCommand, file tools use
normalizedPath, WebFetch uses cleaned host, WebSearch uses query,
MCP uses tool_name (or tool_input[inputField] when specified).
MCP rules with inputField return null when the field is missing,
non-string, empty, or contains a null byte — treating the rule as
non-matching (NOT as a deny), per spec §6.2.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 8: Mapping — WebFetch universal mapping in `resolve`

**Files:**
- Modify: `src/mapping.ts`
- Modify: `test/mapping.test.ts`

- [ ] **Step 1: Add failing tests**

Append to `test/mapping.test.ts`:
```typescript
describe("resolve (v0.2.0)", () => {
  it("WebFetch external: universal default → send:net/external/<host>", () => {
    const ev: ParsedEvent = { tool: "WebFetch", rawUrl: "https://api.example.com/x", host: "api.example.com", scope: "external" };
    const r = resolve(ev, { version: 1, rules: [] });
    assert.deepEqual(r, {
      kind: "Mapped",
      action: "send",
      resource: "net/external/api.example.com",
      source: "defaults",
    });
  });

  it("WebFetch internal: universal default → send:net/internal/<host>", () => {
    const ev: ParsedEvent = { tool: "WebFetch", rawUrl: "http://127.0.0.1/x", host: "127.0.0.1", scope: "internal" };
    const r = resolve(ev, { version: 1, rules: [] });
    assert.deepEqual(r, {
      kind: "Mapped",
      action: "send",
      resource: "net/internal/127.0.0.1",
      source: "defaults",
    });
  });

  it("WebFetch operator config overrides built-in mapping", () => {
    const ev: ParsedEvent = { tool: "WebFetch", rawUrl: "https://docs.example.internal.com/x", host: "docs.example.internal.com", scope: "external" };
    const r = resolve(ev, {
      version: 1,
      rules: [
        { tool: "WebFetch", matchType: "glob", pattern: "docs.*.internal.com", action: "read", resource: "docs/internal" },
      ],
    });
    assert.deepEqual(r, {
      kind: "Mapped",
      action: "read",
      resource: "docs/internal",
      source: "config",
    });
  });

  it("WebSearch: no rule → Unmapped", () => {
    const ev: ParsedEvent = { tool: "WebSearch", query: "vinctor" };
    const r = resolve(ev, { version: 1, rules: [] });
    assert.deepEqual(r, { kind: "Unmapped" });
  });

  it("WebSearch: matching operator rule → Mapped from config", () => {
    const ev: ParsedEvent = { tool: "WebSearch", query: "company secret" };
    const r = resolve(ev, {
      version: 1,
      rules: [
        { tool: "WebSearch", matchType: "prefix", pattern: "company secret", action: "send", resource: "web/search/sensitive" },
      ],
    });
    assert.equal(r.kind, "Mapped");
    if (r.kind === "Mapped") {
      assert.equal(r.action, "send");
      assert.equal(r.resource, "web/search/sensitive");
      assert.equal(r.source, "config");
    }
  });

  it("MCP no rule → Unmapped", () => {
    const ev: ParsedEvent = { tool: "mcp__filesystem__read_file", toolName: "mcp__filesystem__read_file", toolInput: { path: "/etc/passwd" } };
    const r = resolve(ev, { version: 1, rules: [] });
    assert.deepEqual(r, { kind: "Unmapped" });
  });

  it("MCP rule without inputField: matches on tool name → Mapped", () => {
    const ev: ParsedEvent = { tool: "mcp__filesystem__read_file", toolName: "mcp__filesystem__read_file", toolInput: { path: "/etc/passwd" } };
    const r = resolve(ev, {
      version: 1,
      rules: [
        { tool: "mcp__filesystem__read_file", matchType: "exact", pattern: "mcp__filesystem__read_file", action: "read", resource: "fs/any" },
      ],
    });
    assert.equal(r.kind, "Mapped");
    if (r.kind === "Mapped") {
      assert.equal(r.resource, "fs/any");
      assert.equal(r.source, "config");
    }
  });

  it("MCP rule with inputField matching → Mapped", () => {
    const ev: ParsedEvent = { tool: "mcp__filesystem__read_file", toolName: "mcp__filesystem__read_file", toolInput: { path: "/etc/passwd" } };
    const r = resolve(ev, {
      version: 1,
      rules: [
        { tool: "mcp__filesystem__read_file", matchType: "glob", pattern: "**/etc/**", inputField: "path", action: "read", resource: "secret/etc" },
      ],
    });
    assert.equal(r.kind, "Mapped");
    if (r.kind === "Mapped") assert.equal(r.resource, "secret/etc");
  });

  it("MCP rule with inputField missing in tool_input → falls through to Unmapped", () => {
    const ev: ParsedEvent = { tool: "mcp__filesystem__read_file", toolName: "mcp__filesystem__read_file", toolInput: {} };
    const r = resolve(ev, {
      version: 1,
      rules: [
        { tool: "mcp__filesystem__read_file", matchType: "glob", pattern: "**/etc/**", inputField: "path", action: "read", resource: "secret/etc" },
      ],
    });
    assert.deepEqual(r, { kind: "Unmapped" });
  });
});
```

- [ ] **Step 2: Run, expect fail**

Run: `npm test`
Expected: FAIL on the WebFetch universal-mapping tests.

- [ ] **Step 3: Add WebFetch branch to `resolve`**

In `src/mapping.ts`, between the operator-config check and the classifier-aware refinement, insert the WebFetch branch:

```typescript
  // 2a. WebFetch universal built-in
  if (event.tool === "WebFetch") {
    return {
      kind: "Mapped",
      action: "send",
      resource: `net/${event.scope}/${event.host}`,
      source: "defaults",
    };
  }
```

Place this AFTER `// 1. operator config` (so operator overrides still win) and BEFORE `// 2. built-in: classifier-aware refinement for Bash`.

For WebSearch and MCP, no additional branch is needed — they fall through the Bash-only classifier dispatch (which short-circuits when `event.tool !== "Bash"`) and the pattern defaults (which match nothing for these tools), ending at `Unmapped`.

- [ ] **Step 4: Run, expect pass**

Run: `npm test`
Expected: PASS — all resolve tests, including new v0.2.0 cases.

- [ ] **Step 5: Commit**

```bash
git add src/mapping.ts test/mapping.test.ts
git commit -m "Mapping: WebFetch universal built-in mapping

Insert a categorical WebFetch branch in resolve() after operator
config and before the Bash classifier. Every WebFetch event without
a matching operator override is Mapped to
send:net/<scope>/<host> where scope is internal|external from
url.ts and host is the cleaned hostname.

WebSearch and MCP have no built-in mapping; they reach the existing
Bash-only classifier path (which no-ops for non-Bash) and the
pattern defaults (which match nothing for these tools), ending at
Unmapped → ask in hook.ts.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 9: Hook integration tests for new tools

**Files:**
- Modify: `test/hook.test.ts`

- [ ] **Step 1: Add failing tests**

Append to `test/hook.test.ts`:
```typescript
describe("handleEvent (v0.2.0)", () => {
  it("WebFetch external + permit → allow; body has correct send:net/external/<host>", async () => {
    let body: Record<string, unknown> | null = null;
    const fakeFetch: typeof fetch = async (_u, init) => {
      body = JSON.parse(String(init!.body));
      return new Response(JSON.stringify({ decision: "permit" }), { status: 200 });
    };
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "WebFetch", tool_input: { url: "https://api.example.com/x?token=abc" } },
      { env: ENV, fetchFn: fakeFetch, configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.deepEqual(body, {
      grant_ref: "grt_test",
      action: "send",
      resource: "net/external/api.example.com",
    });
  });

  it("WebFetch internal → resource is net/internal/<host>", async () => {
    let body: Record<string, unknown> | null = null;
    const fakeFetch: typeof fetch = async (_u, init) => {
      body = JSON.parse(String(init!.body));
      return new Response(JSON.stringify({ decision: "permit" }), { status: 200 });
    };
    await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "WebFetch", tool_input: { url: "http://127.0.0.1:8080/healthz" } },
      { env: ENV, fetchFn: fakeFetch, configPath: "__missing__" },
    );
    assert.equal((body as { resource: string }).resource, "net/internal/127.0.0.1");
  });

  it("WebFetch with unparseable URL → deny parse_unsafe", async () => {
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "WebFetch", tool_input: { url: "not a url" } },
      { env: ENV, fetchFn: fetchOK(), configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecisionReason, "Denied by Vinctor authorization: parse_unsafe.");
  });

  it("WebSearch with no rule → ask, fetch not called", async () => {
    let calls = 0;
    const trackingFetch: typeof fetch = async () => {
      calls += 1;
      return new Response("", { status: 200 });
    };
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "WebSearch", tool_input: { query: "anything" } },
      { env: ENV, fetchFn: trackingFetch, configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecision, "ask");
    assert.equal(calls, 0);
  });

  it("MCP with no rule → ask, fetch not called", async () => {
    let calls = 0;
    const trackingFetch: typeof fetch = async () => {
      calls += 1;
      return new Response("", { status: 200 });
    };
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "mcp__filesystem__read_file", tool_input: { path: "/etc/passwd" } },
      { env: ENV, fetchFn: trackingFetch, configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecision, "ask");
    assert.equal(calls, 0);
  });

  it("MCP with matching rule (inputField=path) → enforce called with correct scope", async () => {
    let body: Record<string, unknown> | null = null;
    const fakeFetch: typeof fetch = async (_u, init) => {
      body = JSON.parse(String(init!.body));
      return new Response(JSON.stringify({ decision: "permit" }), { status: 200 });
    };
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "mcp__filesystem__read_file", tool_input: { path: "/etc/passwd" } },
      { env: ENV, fetchFn: fakeFetch, configPath: "test/fixtures/configs/mcp-rules.json" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.deepEqual(body, {
      grant_ref: "grt_test",
      action: "read",
      resource: "secret/etc",
    });
  });
});
```

- [ ] **Step 2: Run, expect pass**

Run: `npm test`
Expected: PASS — all hook tests including the new v0.2.0 cases.

(Note: the implementation for these flows was completed in Tasks 3–8; this task adds the orchestration-layer regression coverage.)

- [ ] **Step 3: Commit**

```bash
git add test/hook.test.ts
git commit -m "Hook: integration tests for WebFetch / WebSearch / MCP

Covers WebFetch internal+external (body has net/<scope>/<host>),
WebFetch unparseable URL → parse_unsafe deny, WebSearch no-rule → ask
(fetch not called), MCP no-rule → ask (fetch not called), MCP
matched rule (inputField=path) → enforce called with secret/etc.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 10: Invariant ratchet — no `tool_input` content disclosure

**Files:**
- Create: `test/no-tool-input-disclosure.test.ts`

- [ ] **Step 1: Write the ratchet test**

Create `test/no-tool-input-disclosure.test.ts`:
```typescript
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { handleEvent } from "../src/hook.js";

const ENV = {
  VINCTOR_ENDPOINT: "http://vinctor.test/",
  VINCTOR_AGENT_KEY: "aak_test",
  VINCTOR_GRANT_REF: "grt_test",
};

const fetchPermit: typeof fetch = async () =>
  new Response(JSON.stringify({ decision: "permit" }), { status: 200 });
const fetchDeny: typeof fetch = async () =>
  new Response(JSON.stringify({ decision: "deny" }), { status: 403 });
const fetchDown: typeof fetch = async () => new Response("down", { status: 503 });

// Probe values intentionally placed in tool_input fields. None of these strings
// should ever appear in permissionDecisionReason.
const PROBES = [
  "PROBE_URL_CONTENT_abc123",
  "PROBE_QUERY_CONTENT_def456",
  "PROBE_PATH_CONTENT_ghi789",
  "PROBE_REPO_CONTENT_jkl012",
];

function reasonOf(out: { hookSpecificOutput: { permissionDecisionReason?: string } }): string {
  return out.hookSpecificOutput.permissionDecisionReason ?? "";
}

// Two env shapes for fail-closed paths.
const ENV_FULL = ENV;
const ENV_NO_AUTH = {} as Record<string, string | undefined>;

type Out = { hookSpecificOutput: { permissionDecisionReason?: string; permissionDecision: string } };

// Three fetch outcomes for service paths, plus a no-op for paths that should not hit the wire.
const fetchNever: typeof fetch = async () => {
  throw new Error("fetch should not have been called");
};

// Build the full decision matrix as a flat list of {label, env, fetchFn} the test will run.
const matrix = [
  { label: "permit",                   env: ENV_FULL,    fetchFn: fetchPermit },
  { label: "service_deny",             env: ENV_FULL,    fetchFn: fetchDeny },
  { label: "service_unavailable_5xx",  env: ENV_FULL,    fetchFn: fetchDown },
  { label: "missing_auth_env",         env: ENV_NO_AUTH, fetchFn: fetchNever },
];

describe("invariant: no tool_input content disclosure", () => {
  for (const probe of PROBES) {
    if (!probe.includes("URL")) continue;
    it(`WebFetch URL query — probe never appears in reason across permit/deny/down/missing-auth`, async () => {
      for (const { env, fetchFn } of matrix) {
        const out = (await handleEvent(
          {
            hook_event_name: "PreToolUse",
            tool_name: "WebFetch",
            tool_input: { url: `https://api.example.com/path?token=${probe}` },
          },
          { env, fetchFn, configPath: "__missing__" },
        )) as Out;
        assert.ok(!reasonOf(out).includes(probe), `leaked URL probe in ${out.hookSpecificOutput.permissionDecision}: ${reasonOf(out)}`);
      }
    });
  }

  it("WebFetch host content (host probe) never appears in reason across the decision matrix", async () => {
    const HOST_PROBE = "probe-host-xyz.example.com";
    for (const { env, fetchFn } of matrix) {
      const out = (await handleEvent(
        {
          hook_event_name: "PreToolUse",
          tool_name: "WebFetch",
          tool_input: { url: `https://${HOST_PROBE}/path` },
        },
        { env, fetchFn, configPath: "__missing__" },
      )) as Out;
      assert.ok(!reasonOf(out).includes(HOST_PROBE), `host leaked in ${out.hookSpecificOutput.permissionDecision}: ${reasonOf(out)}`);
    }
  });

  it("WebFetch parse_unsafe deny path with probe-laden bad URL never leaks", async () => {
    const PROBE = "PROBE_BAD_URL_mno345";
    const out = (await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "WebFetch", tool_input: { url: `not a url ${PROBE}` } },
      { env: ENV_FULL, fetchFn: fetchNever, configPath: "__missing__" },
    )) as Out;
    assert.ok(reasonOf(out).includes("parse_unsafe"));
    assert.ok(!reasonOf(out).includes(PROBE));
  });

  it("WebSearch query never appears in reason across the full decision matrix incl. ask", async () => {
    // The "ask" path is exercised by passing no config and no rule; no fetch needed.
    const askMatrix = [
      ...matrix,
      { label: "ask (no rule)", env: ENV_FULL, fetchFn: fetchNever },
    ];
    for (const { env, fetchFn } of askMatrix) {
      const out = (await handleEvent(
        { hook_event_name: "PreToolUse", tool_name: "WebSearch", tool_input: { query: PROBES[1]! } },
        { env, fetchFn, configPath: "__missing__" },
      )) as Out;
      assert.ok(!reasonOf(out).includes(PROBES[1]!), `WebSearch query leaked: ${reasonOf(out)}`);
    }
  });

  it("MCP tool_input field values never appear in reason across the full decision matrix incl. ask", async () => {
    const askMatrix = [
      ...matrix,
      { label: "ask (no rule)", env: ENV_FULL, fetchFn: fetchNever },
    ];
    for (const { env, fetchFn } of askMatrix) {
      const out = (await handleEvent(
        { hook_event_name: "PreToolUse", tool_name: "mcp__filesystem__read_file", tool_input: { path: PROBES[2]! } },
        { env, fetchFn, configPath: "__missing__" },
      )) as Out;
      assert.ok(!reasonOf(out).includes(PROBES[2]!), `MCP path leaked: ${reasonOf(out)}`);
    }
  });

  it("MCP non-inputField tool_input keys never appear in reason", async () => {
    for (const { env, fetchFn } of matrix) {
      const out = (await handleEvent(
        {
          hook_event_name: "PreToolUse",
          tool_name: "mcp__github__create_issue",
          tool_input: { owner: "pkachuc", repo: PROBES[3]!, title: "x", body: "y" },
        },
        { env, fetchFn, configPath: "__missing__" },
      )) as Out;
      assert.ok(!reasonOf(out).includes(PROBES[3]!), `MCP non-inputField leaked: ${reasonOf(out)}`);
    }
  });
});

// Structural guarantee: no fixed template contains a `${...}` interpolation marker.
// This catches a maintainer adding dynamic data to output.ts even if the new code path
// is not exercised by the probe tests above.
describe("invariant: reason templates contain no interpolation markers", () => {
  it("ASK_REASON contains no '${' substring", async () => {
    const { ASK_REASON } = await import("../src/output.js");
    assert.ok(!ASK_REASON.includes("${"), `template has interpolation: ${ASK_REASON}`);
  });
  it("every DENY_TEMPLATES value contains no '${' substring", async () => {
    const { DENY_TEMPLATES } = await import("../src/output.js");
    for (const v of Object.values(DENY_TEMPLATES)) {
      assert.ok(!(v as string).includes("${"), `template has interpolation: ${v}`);
    }
  });
});
```

- [ ] **Step 2: Run, expect pass (ratchet)**

Run: `npm test`
Expected: PASS — protections against tool_input disclosure are mechanical via the fixed templates from output.ts.

- [ ] **Step 3: Update the test script if needed**

Confirm `npm test` picks up `test/no-tool-input-disclosure.test.ts` via the top-level glob `dist/test/*.test.js`. No script change should be necessary.

- [ ] **Step 4: Commit**

```bash
git add test/no-tool-input-disclosure.test.ts
git commit -m "Add invariant ratchet: no tool_input content disclosure

For WebFetch URL/query/fragment, WebSearch query, and MCP
tool_input field values, verify the value never appears in
permissionDecisionReason across the full decision matrix
(permit / deny / service_unavailable). Mechanical because reasons
use fixed templates, but adds explicit regression coverage per
v0.2.0 spec §9.2.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

### Task 11: README update + smoke + acceptance

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Patch the install matcher**

In `README.md`, find the `settings.json` snippet under "Install (Boundary Preview)" with:

```json
"matcher": "Bash|Read|Write|Edit|MultiEdit",
```

Replace with:

```json
"matcher": "Bash|Read|Write|Edit|MultiEdit|WebFetch|WebSearch|mcp__.*",
```

- [ ] **Step 2: Add a "Tool Coverage" subsection after "What This Repository Contains"**

Insert this Markdown block. The exact placement: immediately before the existing `## What This Is Not` heading.

```markdown
## Tool Coverage

| Tool | Coverage | Default behavior |
|---|---|---|
| `Bash` | full | classifier-aware (git, npm/pnpm/yarn, docker, gh) + pattern defaults (secrets, protected files, release, infra, exfiltration) |
| `Read` / `Write` / `Edit` / `MultiEdit` | full | pattern defaults (secrets, protected files) |
| `WebFetch` | full | every fetch is mapped to `send:net/internal/<host>` or `send:net/external/<host>`. Operator config can override per-host. |
| `WebSearch` | matcher only | no built-in mapping; operator config required, otherwise `ask` |
| `mcp__<server>__<tool>` | matcher only | no built-in mapping; operator config required, otherwise `ask`. Operator rules may target a top-level `tool_input` field via `inputField`. |

> v0.2.0 supports MCP-style tool-name matching for operator-defined rules. It does not ship built-in MCP server classifiers.
```

- [ ] **Step 3: Run the full test suite**

Run: `npm test`
Expected: green across all tests (v0.1.0 + v0.2.0).

- [ ] **Step 4: Smoke test the CLI directly**

Run a WebFetch event through the CLI with no operator config (no Vinctor service running). Without VINCTOR_* env, the hook should fail closed with `missing_auth_env` deny — confirming the new tool went through the new mapping (otherwise it would have produced `Unmapped → ask`):

```bash
unset VINCTOR_ENDPOINT VINCTOR_AGENT_KEY VINCTOR_GRANT_REF
echo '{"hook_event_name":"PreToolUse","tool_name":"WebFetch","tool_input":{"url":"https://api.example.com/x"}}' | node dist/src/cli.js
```

Expected stdout:
```json
{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Denied by Vinctor authorization: missing_auth_env."}}
```

Also run a WebSearch with no config:
```bash
echo '{"hook_event_name":"PreToolUse","tool_name":"WebSearch","tool_input":{"query":"vinctor"}}' | node dist/src/cli.js
```

Expected stdout (ask):
```json
{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"Vinctor authorization could not classify this tool call. Decision deferred to user."}}
```

- [ ] **Step 5: Commit**

```bash
git add README.md
git commit -m "README: document v0.2.0 tool coverage

Update install matcher to include WebFetch|WebSearch|mcp__.*. Add a
Tool Coverage table covering Bash/file tools/WebFetch/WebSearch/MCP
default behavior, with explicit note that v0.2.0 does not ship
built-in MCP server classifiers.

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>"
```

---

## Acceptance Verification (per spec §14)

After all 11 tasks:

- [ ] `npm test` is green; the test count is the v0.1.0 baseline (107) plus new tests from Tasks 2, 3, 4, 5, 6, 7, 8, 9, 10
- [ ] All four v0.1.0 invariant ratchets still pass
- [ ] The new `no-tool-input-disclosure.test.ts` ratchet passes
- [ ] WebFetch URL parsing is unit-tested (`test/url.test.ts`)
- [ ] WebFetch end-to-end produces correct strict body `{ grant_ref, action: "send", resource: "net/<scope>/<host>" }`
- [ ] WebSearch with no rule produces `ask` (verified at hook level)
- [ ] MCP with no rule produces `ask` (verified at hook level)
- [ ] MCP with a rule (with or without `inputField`) routes through `/v1/enforce`
- [ ] README documents the tool coverage and updated matcher
- [ ] `package.json` version is `0.2.0-preview.1` and no `npm publish` was run
- [ ] All v0.1.0 config and behavior remains intact (backward compat)
