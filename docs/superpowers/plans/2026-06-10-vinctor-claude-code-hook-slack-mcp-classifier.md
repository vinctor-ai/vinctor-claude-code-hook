# slack MCP classifier — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a built-in classifier for the `slack` MCP server (messaging + read core, across the reference `slack_*` and korotovsky `conversations_*`/`reactions_*` tool names).

**Architecture:** The MCP dispatch + `resolve()` wiring already exist. Add `src/classifiers/mcp/slack.ts` (a tool table + a small resolution algorithm) and one `MCP_REGISTRY` entry. No `mapping.ts` change.

**Tech Stack:** TypeScript (NodeNext ESM), `node:test`. Spec: `docs/superpowers/specs/2026-06-10-vinctor-claude-code-hook-slack-mcp-classifier-design.md` (authoritative).

Reference types (already in `src/types.ts`):
```ts
export type Action = "read" | "write" | "execute" | "deploy" | "delete" | "send";
export type ClassifierResult =
  | { kind: "Mapped"; action: Action; resource: string }
  | { kind: "RecognizedButUnclassified" }
  | { kind: "NotApplicable" };
export type MCPParsed = { tool: `mcp__${string}__${string}`; toolName: string; toolInput: Record<string, unknown>; };
```

---

## File Structure
- `src/classifiers/mcp/slack.ts` (new) — `slackClassifier(tool, input)`.
- `src/classifiers/index.ts` (modify) — register `slack` in `MCP_REGISTRY`.
- `package.json` / `package-lock.json` (modify) — version `0.3.0-preview.3`.
- `README.md` (modify) — coverage note.
- Tests: `test/classifiers/mcp/slack.test.ts` (new).

---

## Task 1: slack classifier

**Files:** Create `src/classifiers/mcp/slack.ts`; Create `test/classifiers/mcp/slack.test.ts`.

- [ ] **Step 1: Write the failing test** — `test/classifiers/mcp/slack.test.ts`

```ts
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { slackClassifier } from "../../../src/classifiers/mcp/slack.js";
import type { ClassifierResult } from "../../../src/types.js";

const m = (action: string, resource: string): ClassifierResult =>
  ({ kind: "Mapped", action: action as any, resource });
const RBU: ClassifierResult = { kind: "RecognizedButUnclassified" };
const C = "C01AB2CD3EF";

describe("slackClassifier — workspace reads → slack", () => {
  it("reference + korotovsky workspace reads", () => {
    for (const t of ["slack_list_channels", "slack_get_users", "slack_get_user_profile", "channels_list", "channels_me", "conversations_unreads", "users_search"]) {
      assert.deepEqual(slackClassifier(t, { limit: 10 }), m("read", "slack"), t);
    }
  });
  it("get_user_profile is workspace-coarse even with user_id", () => {
    assert.deepEqual(slackClassifier("slack_get_user_profile", { user_id: "U01ABCDEFGH" }), m("read", "slack"));
  });
});

describe("slackClassifier — channel reads → slack/<channel>", () => {
  it("channel present", () => {
    assert.deepEqual(slackClassifier("slack_get_channel_history", { channel_id: C, limit: 20 }), m("read", `slack/${C}`));
    assert.deepEqual(slackClassifier("conversations_history", { channel_id: C }), m("read", `slack/${C}`));
    assert.deepEqual(slackClassifier("slack_get_thread_replies", { channel_id: C, thread_ts: "1700000000.1" }), m("read", `slack/${C}`));
  });
  it("channel missing → workspace fallback (reads tolerate it)", () => {
    assert.deepEqual(slackClassifier("conversations_history", {}), m("read", "slack"));
  });
});

describe("slackClassifier — sends → slack/<channel>", () => {
  it("each send form", () => {
    assert.deepEqual(slackClassifier("slack_post_message", { channel_id: C, text: "hi" }), m("send", `slack/${C}`));
    assert.deepEqual(slackClassifier("slack_reply_to_thread", { channel_id: C, thread_ts: "1.2", text: "r" }), m("send", `slack/${C}`));
    assert.deepEqual(slackClassifier("slack_add_reaction", { channel_id: C, timestamp: "1.2", reaction: "thumbsup" }), m("send", `slack/${C}`));
    assert.deepEqual(slackClassifier("conversations_add_message", { channel_id: C, payload: "hi" }), m("send", `slack/${C}`));
    assert.deepEqual(slackClassifier("reactions_add", { channel_id: C, timestamp: "1.2", emoji: "x" }), m("send", `slack/${C}`));
    assert.deepEqual(slackClassifier("reactions_remove", { channel_id: C, timestamp: "1.2", emoji: "x" }), m("send", `slack/${C}`));
    assert.deepEqual(slackClassifier("conversations_join", { channel_id: C }), m("send", `slack/${C}`));
    assert.deepEqual(slackClassifier("conversations_leave", { channel_id: C }), m("send", `slack/${C}`));
    assert.deepEqual(slackClassifier("conversations_mark", { channel_id: C, ts: "1.2" }), m("send", `slack/${C}`));
  });
  it("DM and human-form targets pass through as-is", () => {
    assert.deepEqual(slackClassifier("slack_post_message", { channel_id: "D01DMUSER", text: "x" }), m("send", "slack/D01DMUSER"));
    assert.deepEqual(slackClassifier("conversations_add_message", { channel_id: "#general", payload: "x" }), m("send", "slack/#general"));
    assert.deepEqual(slackClassifier("conversations_add_message", { channel_id: "@john", payload: "x" }), m("send", "slack/@john"));
  });
});

describe("slackClassifier — search", () => {
  it("filter_in_channel present → channel; absent → workspace", () => {
    assert.deepEqual(slackClassifier("conversations_search_messages", { search_query: "q", filter_in_channel: C }), m("read", `slack/${C}`));
    assert.deepEqual(slackClassifier("conversations_search_messages", { search_query: "q" }), m("read", "slack"));
  });
});

describe("slackClassifier — edge / unknown", () => {
  it("send tool with missing/empty channel → RBU", () => {
    assert.deepEqual(slackClassifier("slack_post_message", { text: "x" }), RBU);
    assert.deepEqual(slackClassifier("slack_post_message", { channel_id: "", text: "x" }), RBU);
  });
  it("unknown / niche tool → RBU", () => {
    assert.deepEqual(slackClassifier("frob", { channel_id: C }), RBU);
    assert.deepEqual(slackClassifier("usergroups_create", { name: "g" }), RBU);
    assert.deepEqual(slackClassifier("saved_list", {}), RBU);
  });
});
```

- [ ] **Step 2: Run `npm run build`** — expect tsc FAIL (`./mcp/slack.js` not found). RED.

- [ ] **Step 3: Write the classifier** — `src/classifiers/mcp/slack.ts`

```ts
import type { Action, ClassifierResult } from "../../types.js";

type Scope = "channel" | "workspace" | "search";
type Desc = { action: Action; scope: Scope };

const RBU: ClassifierResult = { kind: "RecognizedButUnclassified" };

const read = (scope: Scope): Desc => ({ action: "read", scope });
const send = (scope: Scope): Desc => ({ action: "send", scope });

const TOOL_TABLE: Record<string, Desc> = {
  // reference @modelcontextprotocol/server-slack (slack_*) + Zencoder fork
  slack_list_channels: read("workspace"),
  slack_get_users: read("workspace"),
  slack_get_user_profile: read("workspace"),
  slack_get_channel_history: read("channel"),
  slack_get_thread_replies: read("channel"),
  slack_post_message: send("channel"),
  slack_reply_to_thread: send("channel"),
  slack_add_reaction: send("channel"),

  // korotovsky slack-mcp-server
  channels_list: read("workspace"),
  channels_me: read("workspace"),
  conversations_unreads: read("workspace"),
  users_search: read("workspace"),
  conversations_history: read("channel"),
  conversations_replies: read("channel"),
  conversations_search_messages: read("search"),
  conversations_add_message: send("channel"),
  conversations_join: send("channel"),
  conversations_leave: send("channel"),
  conversations_mark: send("channel"),
  reactions_add: send("channel"),
  reactions_remove: send("channel"),
};

function strField(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 && !v.includes("\0") ? v : undefined;
}

export function slackClassifier(tool: string, input: Record<string, unknown>): ClassifierResult {
  const desc = TOOL_TABLE[tool];
  if (!desc) return RBU; // unknown / out-of-scope / hosted-server tool

  const { action } = desc;

  switch (desc.scope) {
    case "workspace":
      return { kind: "Mapped", action, resource: "slack" };
    case "channel": {
      const target = strField(input.channel_id);
      if (target) return { kind: "Mapped", action, resource: `slack/${target}` };
      if (action === "send") return RBU; // never send to an ambiguous target
      return { kind: "Mapped", action: "read", resource: "slack" };
    }
    case "search": {
      const target = strField(input.filter_in_channel);
      return { kind: "Mapped", action: "read", resource: target ? `slack/${target}` : "slack" };
    }
  }
}
```

- [ ] **Step 4: Run `npm test`** — expect PASS: all slack cases green; full suite green.

- [ ] **Step 5: Commit**

```bash
git add src/classifiers/mcp/slack.ts test/classifiers/mcp/slack.test.ts
git commit -m "feat: slack MCP classifier (messaging + read core)"
```

---

## Task 2: register slack in the MCP registry + integration tests

**Files:** Modify `src/classifiers/index.ts`; append tests to `test/classifiers/mcp/slack.test.ts`.

- [ ] **Step 1: Write the failing test** — append to `test/classifiers/mcp/slack.test.ts`

Add to the imports at the top of the file:
```ts
import { dispatchMcpClassifier } from "../../../src/classifiers/index.js";
import { resolve } from "../../../src/mapping.js";
import type { MCPParsed } from "../../../src/types.js";
```
Append at the bottom:
```ts
const slEvent = (toolName: string, toolInput: Record<string, unknown>): MCPParsed =>
  ({ tool: toolName as `mcp__${string}__${string}`, toolName, toolInput });

describe("slack dispatch + resolve integration", () => {
  it("dispatchMcpClassifier routes mcp__slack__<tool> to slackClassifier", () => {
    assert.deepEqual(
      dispatchMcpClassifier(slEvent("mcp__slack__slack_list_channels", {})),
      { kind: "Mapped", action: "read", resource: "slack" });
  });
  it("resolve maps an mcp__slack send via the classifier", () => {
    const r = resolve(slEvent("mcp__slack__slack_post_message", { channel_id: "C01AB2CD3EF", text: "hi" }) as any,
      { version: 1, rules: [] });
    assert.deepEqual(r, { kind: "Mapped", action: "send", resource: "slack/C01AB2CD3EF", source: "classifier" });
  });
  it("operator config overrides the slack classifier", () => {
    const config = { version: 1 as const, rules: [
      { tool: "mcp__slack__slack_list_channels" as const, matchType: "exact" as const,
        pattern: "mcp__slack__slack_list_channels", action: "read" as const, resource: "slack/override" },
    ]};
    const r = resolve(slEvent("mcp__slack__slack_list_channels", {}) as any, config);
    assert.equal(r.kind, "Mapped");
    if (r.kind === "Mapped") { assert.equal(r.resource, "slack/override"); assert.equal(r.source, "config"); }
  });
  it("niche slack tool → Unmapped (ask)", () => {
    assert.deepEqual(
      resolve(slEvent("mcp__slack__saved_list", {}) as any, { version: 1, rules: [] }),
      { kind: "Unmapped" });
  });
});
```

- [ ] **Step 2: Run `npm test`** — expect FAIL: `dispatchMcpClassifier(mcp__slack__…)` returns `NotApplicable` (slack not registered). RED.

- [ ] **Step 3: Register slack** — in `src/classifiers/index.ts`, add below the existing github import:
```ts
import { slackClassifier } from "./mcp/slack.js";
```
and add `slack` to `MCP_REGISTRY` so it reads:
```ts
const MCP_REGISTRY: Record<string, McpClassifierFn> = {
  filesystem: filesystemClassifier,
  github: githubClassifier,
  slack: slackClassifier,
};
```

- [ ] **Step 4: Run `npm test`** — expect PASS: integration green; full suite green.

- [ ] **Step 5: Commit**

```bash
git add src/classifiers/index.ts test/classifiers/mcp/slack.test.ts
git commit -m "feat: register slack classifier in the MCP registry"
```

---

## Task 3: version bump + README coverage

**Files:** Modify `package.json`, `package-lock.json`, `README.md`. (Config/docs — TDD exception; suite stays green.)

- [ ] **Step 1: Bump version** — set `package.json` `"version": "0.3.0-preview.3"` (edit only that line — do not reformat the file), then `npm install --package-lock-only`.

- [ ] **Step 2: Update README** — in the Tool Coverage section, replace the `mcp__<server>__<tool>` row with:
```markdown
| `mcp__<server>__<tool>` | filesystem, github & slack: full; others: matcher only | `filesystem`, `github`, and `slack` servers have built-in classifiers; other servers and unmapped/niche tools require operator config, otherwise `ask`. |
```
and replace the note under the table with:
```markdown
> v0.3.0 ships built-in classifiers for the `filesystem`, `github`, and `slack` MCP servers. Other MCP servers and niche tools remain operator-config-only.
```

- [ ] **Step 3: Run `npm test` and `npm run build`** — full suite green (no new tests); build clean.

- [ ] **Step 4: Commit**

```bash
git add package.json package-lock.json README.md
git commit -m "chore: bump to 0.3.0-preview.3 and document slack MCP coverage"
```

---

## Self-Review (run before execution)

**Spec coverage:** §2 actions + §4 tool table → Task 1 `TOOL_TABLE`. §5 algorithm → Task 1 `slackClassifier`. §3 resource scheme (channel/workspace/search) → Task 1 switch. §6 edge states → Task 1 tests. §7 registry → Task 2. §10 version/README → Task 3. Niche/unknown tools (§1.3) covered by the `if (!desc) return RBU` default + the niche-tool tests.

**Placeholder scan:** No TBD/TODO; complete code in every code step.

**Type consistency:** `slackClassifier(tool: string, input: Record<string, unknown>): ClassifierResult` (Task 1) matches the `McpClassifierFn` type registered in Task 2. The `Scope` union is exhausted by the switch (workspace/channel/search), so the function returns on every path. Resource strings (`slack/<target>`, `slack`) consistent between table, algorithm, and tests.
