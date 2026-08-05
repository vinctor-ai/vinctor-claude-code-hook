# github MCP classifier — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a built-in classifier for the `github` MCP server covering the common toolsets, mapping `mcp__github__<tool>` calls to `(action, resource)`.

> **⚠️ PARTIALLY SUPERSEDED (2026-07-28).** Completed plan, kept as history. The
> `create_repository` expectation below (`github/_/repo`) was replaced by the
> namespace-write form `github/{organization}/_/repo` in PKA-150, and
> `fork_repository` became multi-effect in PKA-149. The `search_repositories`
> expectation is unchanged and still correct.

**Architecture:** The MCP dispatch + `resolve()` wiring already exist (from the filesystem increment). This adds `src/classifiers/mcp/github.ts` (a tool lookup table + the §6 resolution algorithm) and one registry entry in `src/classifiers/index.ts`. No `mapping.ts` change.

**Tech Stack:** TypeScript (NodeNext ESM), `node:test`. Spec: `docs/superpowers/specs/2026-06-10-vinctor-claude-code-hook-github-mcp-classifier-design.md` (authoritative — the tool table and algorithm there govern this plan).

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
- `src/classifiers/mcp/github.ts` (new) — `githubClassifier(tool, input)`.
- `src/classifiers/index.ts` (modify) — register `github` in `MCP_REGISTRY`.
- `package.json` / `package-lock.json` (modify) — version `0.3.0-preview.2`.
- `README.md` (modify) — coverage note.
- Tests: `test/classifiers/mcp/github.test.ts` (new).

---

## Task 1: github classifier

**Files:** Create `src/classifiers/mcp/github.ts`; Create `test/classifiers/mcp/github.test.ts`.

- [ ] **Step 1: Write the failing test** — `test/classifiers/mcp/github.test.ts`

```ts
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { githubClassifier } from "../../../src/classifiers/mcp/github.js";
import type { ClassifierResult } from "../../../src/types.js";

const m = (action: string, resource: string): ClassifierResult =>
  ({ kind: "Mapped", action: action as any, resource });
const RBU: ClassifierResult = { kind: "RecognizedButUnclassified" };
const OR = { owner: "acme", repo: "api" };

describe("githubClassifier — reads", () => {
  it("repo-scoped reads → read:github/<o>/<r>/<kind>", () => {
    assert.deepEqual(githubClassifier("get_file_contents", { ...OR, path: "README.md" }), m("read", "github/acme/api/file"));
    assert.deepEqual(githubClassifier("list_commits", OR), m("read", "github/acme/api/code"));
    assert.deepEqual(githubClassifier("list_branches", OR), m("read", "github/acme/api/branch"));
    assert.deepEqual(githubClassifier("list_releases", OR), m("read", "github/acme/api/release"));
    assert.deepEqual(githubClassifier("issue_read", { ...OR, issue_number: 5, method: "get" }), m("read", "github/acme/api/issue"));
    assert.deepEqual(githubClassifier("pull_request_read", { ...OR, pullNumber: 3, method: "get_diff" }), m("read", "github/acme/api/pr"));
    assert.deepEqual(githubClassifier("actions_list", { ...OR, method: "list_workflows" }), m("read", "github/acme/api/workflow"));
    assert.deepEqual(githubClassifier("get_code_scanning_alert", { ...OR, alertNumber: 1 }), m("read", "github/acme/api/security"));
  });
  it("global reads → github/_/<kind>", () => {
    assert.deepEqual(githubClassifier("get_me", {}), m("read", "github/_/context"));
    assert.deepEqual(githubClassifier("search_users", { query: "alice" }), m("read", "github/_/context"));
    assert.deepEqual(githubClassifier("search_repositories", { query: "x" }), m("read", "github/_/repo"));
    assert.deepEqual(githubClassifier("search_code", { query: "x" }), m("read", "github/_/code"));
  });
  it("owner-scoped read with owner present → github/<o>/_/<kind>", () => {
    assert.deepEqual(githubClassifier("list_issue_types", { owner: "acme" }), m("read", "github/acme/_/issue"));
  });
  it("flex read uses repo when present, else owner, else global", () => {
    assert.deepEqual(githubClassifier("search_issues", { query: "x", ...OR }), m("read", "github/acme/api/issue"));
    assert.deepEqual(githubClassifier("search_issues", { query: "x" }), m("read", "github/_/issue"));
  });
});

describe("githubClassifier — mutations", () => {
  it("writes", () => {
    assert.deepEqual(githubClassifier("create_or_update_file", { ...OR, path: "a", content: "x", message: "m", branch: "main" }), m("write", "github/acme/api/file"));
    assert.deepEqual(githubClassifier("push_files", { ...OR, branch: "main", files: [], message: "m" }), m("write", "github/acme/api/code"));
    assert.deepEqual(githubClassifier("create_branch", { ...OR, branch: "f" }), m("write", "github/acme/api/branch"));
    assert.deepEqual(githubClassifier("create_pull_request", { ...OR, title: "t", head: "f", base: "main" }), m("write", "github/acme/api/pr"));
    assert.deepEqual(githubClassifier("issue_write", { ...OR, method: "create", title: "t" }), m("write", "github/acme/api/issue"));
    assert.deepEqual(githubClassifier("update_issue_state", { ...OR, issue_number: 1, state: "closed" }), m("write", "github/acme/api/issue"));
  });
  it("delete_file → delete", () => {
    assert.deepEqual(githubClassifier("delete_file", { ...OR, path: "x", message: "m", branch: "main" }), m("delete", "github/acme/api/file"));
  });
  it("merge_pull_request → deploy", () => {
    assert.deepEqual(githubClassifier("merge_pull_request", { ...OR, pullNumber: 7, merge_method: "squash" }), m("deploy", "github/acme/api/pr"));
  });
  // SUPERSEDED (PKA-150): now write:github/{organization}/_/repo, degrading to
  // github/_/_/repo when no organization is given.
  it("create_repository → write:github/_/repo (global)", () => {
    assert.deepEqual(githubClassifier("create_repository", { name: "svc", private: true }), m("write", "github/_/repo"));
  });
  it("fork_repository → write:github/<o>/<r>/fork", () => {
    assert.deepEqual(githubClassifier("fork_repository", { ...OR, organization: "myorg" }), m("write", "github/acme/api/fork"));
  });
});

describe("githubClassifier — actions_run_trigger (multi-method)", () => {
  it("run/rerun → execute, cancel → write, delete_logs → delete", () => {
    assert.deepEqual(githubClassifier("actions_run_trigger", { ...OR, method: "run_workflow", workflow_id: "ci.yml", ref: "main" }), m("execute", "github/acme/api/workflow"));
    assert.deepEqual(githubClassifier("actions_run_trigger", { ...OR, method: "rerun_failed_jobs", run_id: 1 }), m("execute", "github/acme/api/workflow"));
    assert.deepEqual(githubClassifier("actions_run_trigger", { ...OR, method: "cancel_workflow_run", run_id: 1 }), m("write", "github/acme/api/workflow"));
    assert.deepEqual(githubClassifier("actions_run_trigger", { ...OR, method: "delete_workflow_run_logs", run_id: 1 }), m("delete", "github/acme/api/workflow"));
  });
  it("missing or unknown method → RBU", () => {
    assert.deepEqual(githubClassifier("actions_run_trigger", OR), RBU);
    assert.deepEqual(githubClassifier("actions_run_trigger", { ...OR, method: "nope" }), RBU);
  });
});

describe("githubClassifier — deprecated aliases", () => {
  it("read alias get_workflow_run → read; action aliases keep their verb", () => {
    assert.deepEqual(githubClassifier("get_workflow_run", { ...OR, run_id: 1 }), m("read", "github/acme/api/workflow"));
    assert.deepEqual(githubClassifier("run_workflow", { ...OR, workflow_id: "ci.yml", ref: "main" }), m("execute", "github/acme/api/workflow"));
    assert.deepEqual(githubClassifier("delete_workflow_run_logs", { ...OR, run_id: 1 }), m("delete", "github/acme/api/workflow"));
  });
});

describe("githubClassifier — secret scanning → secret/gh", () => {
  it("maps to secret/gh regardless of owner/repo", () => {
    assert.deepEqual(githubClassifier("get_secret_scanning_alert", { ...OR, alertNumber: 1 }), m("read", "secret/gh"));
    assert.deepEqual(githubClassifier("list_secret_scanning_alerts", OR), m("read", "secret/gh"));
  });
});

describe("githubClassifier — edge / unknown", () => {
  it("repo-scoped mutation missing owner or repo → RBU", () => {
    assert.deepEqual(githubClassifier("create_or_update_file", { repo: "api", path: "a", content: "x", message: "m", branch: "main" }), RBU);
    assert.deepEqual(githubClassifier("merge_pull_request", { owner: "acme", pullNumber: 1 }), RBU);
  });
  it("repo-scoped READ tolerates missing owner/repo (fallback resource)", () => {
    assert.deepEqual(githubClassifier("list_commits", {}), m("read", "github/_/code"));
    assert.deepEqual(githubClassifier("list_commits", { owner: "acme" }), m("read", "github/acme/_/code"));
  });
  it("unknown / out-of-scope github tool → RBU", () => {
    assert.deepEqual(githubClassifier("frob_widget", OR), RBU);
    assert.deepEqual(githubClassifier("create_gist", { filename: "x", content: "y" }), RBU);
    assert.deepEqual(githubClassifier("resolve_review_thread", { threadID: "x" }), RBU);
  });
  it("non-string/empty owner is treated as absent", () => {
    assert.deepEqual(githubClassifier("create_or_update_file", { owner: "", repo: "api", path: "a", content: "x", message: "m", branch: "main" }), RBU);
  });
});
```

- [ ] **Step 2: Run `npm run build`** — expect tsc FAIL (`./mcp/github.js` not found). RED.

- [ ] **Step 3: Write the classifier** — `src/classifiers/mcp/github.ts`

```ts
import type { Action, ClassifierResult } from "../../types.js";

type Kind =
  | "file" | "code" | "branch" | "release" | "collaborator" | "repo"
  | "fork" | "issue" | "pr" | "workflow" | "security" | "context";
type Scope = "repo" | "owner" | "global" | "flex";

type Desc = {
  action: Action | "mm";
  kind?: Kind;
  scope?: Scope;
  methods?: Record<string, Action>;
  secret?: boolean;
};

const RBU: ClassifierResult = { kind: "RecognizedButUnclassified" };

// descriptor builders (scope defaults to "repo")
const r = (kind: Kind, scope: Scope = "repo"): Desc => ({ action: "read", kind, scope });
const w = (kind: Kind, scope: Scope = "repo"): Desc => ({ action: "write", kind, scope });
const d = (kind: Kind, scope: Scope = "repo"): Desc => ({ action: "delete", kind, scope });

const TOOL_TABLE: Record<string, Desc> = {
  // context / users / search
  get_me: r("context", "global"),
  get_teams: r("context", "global"),
  get_team_members: r("context", "owner"),
  search_users: r("context", "global"),
  search_repositories: r("repo", "global"),
  search_code: r("code", "global"),
  search_commits: r("code", "global"),

  // repos / git
  get_file_contents: r("file"),
  get_repository_tree: r("file"),
  list_commits: r("code"),
  get_commit: r("code"),
  list_branches: r("branch"),
  list_tags: r("branch"),
  get_tag: r("branch"),
  list_releases: r("release"),
  get_latest_release: r("release"),
  get_release_by_tag: r("release"),
  list_repository_collaborators: r("collaborator"),
  create_or_update_file: w("file"),
  push_files: w("code"),
  create_branch: w("branch"),
  delete_file: d("file"),
  create_repository: w("repo", "global"),
  fork_repository: w("fork"),

  // issues
  issue_read: r("issue"),
  list_issues: r("issue"),
  search_issues: r("issue", "flex"),
  list_issue_types: r("issue", "owner"),
  issue_write: w("issue"),
  add_issue_comment: w("issue"),
  sub_issue_write: w("issue"),
  create_issue: w("issue"),
  update_issue_title: w("issue"),
  update_issue_body: w("issue"),
  update_issue_assignees: w("issue"),
  update_issue_labels: w("issue"),
  update_issue_milestone: w("issue"),
  update_issue_type: w("issue"),
  update_issue_state: w("issue"),
  add_sub_issue: w("issue"),
  remove_sub_issue: w("issue"),
  reprioritize_sub_issue: w("issue"),
  set_issue_fields: w("issue"),

  // pull_requests
  pull_request_read: r("pr"),
  list_pull_requests: r("pr"),
  search_pull_requests: r("pr", "flex"),
  create_pull_request: w("pr"),
  update_pull_request: w("pr"),
  update_pull_request_branch: w("pr"),
  pull_request_review_write: w("pr"),
  add_comment_to_pending_review: w("pr"),
  add_reply_to_pull_request_comment: w("pr"),
  merge_pull_request: { action: "deploy", kind: "pr", scope: "repo" },
  update_pull_request_title: w("pr"),
  update_pull_request_body: w("pr"),
  update_pull_request_state: w("pr"),
  update_pull_request_draft_state: w("pr"),
  request_pull_request_reviewers: w("pr"),
  create_pull_request_review: w("pr"),
  submit_pending_pull_request_review: w("pr"),
  delete_pending_pull_request_review: w("pr"),
  add_pull_request_review_comment: w("pr"),

  // actions
  actions_list: r("workflow"),
  actions_get: r("workflow"),
  get_job_logs: r("workflow"),
  actions_run_trigger: {
    action: "mm", kind: "workflow", scope: "repo",
    methods: {
      run_workflow: "execute",
      rerun_workflow_run: "execute",
      rerun_failed_jobs: "execute",
      cancel_workflow_run: "write",
      delete_workflow_run_logs: "delete",
    },
  },
  // deprecated workflow read aliases
  list_workflows: r("workflow"),
  list_workflow_runs: r("workflow"),
  list_workflow_jobs: r("workflow"),
  list_workflow_run_artifacts: r("workflow"),
  get_workflow: r("workflow"),
  get_workflow_run: r("workflow"),
  get_workflow_job: r("workflow"),
  get_workflow_run_usage: r("workflow"),
  get_workflow_run_logs: r("workflow"),
  get_workflow_job_logs: r("workflow"),
  download_workflow_run_artifact: r("workflow"),
  // deprecated workflow action aliases (single-purpose)
  run_workflow: { action: "execute", kind: "workflow", scope: "repo" },
  rerun_workflow_run: { action: "execute", kind: "workflow", scope: "repo" },
  rerun_failed_jobs: { action: "execute", kind: "workflow", scope: "repo" },
  cancel_workflow_run: { action: "write", kind: "workflow", scope: "repo" },
  delete_workflow_run_logs: { action: "delete", kind: "workflow", scope: "repo" },

  // code_security / dependabot
  get_code_scanning_alert: r("security"),
  list_code_scanning_alerts: r("security"),
  get_dependabot_alert: r("security"),
  list_dependabot_alerts: r("security"),

  // secret_protection → secret/gh
  get_secret_scanning_alert: { action: "read", secret: true },
  list_secret_scanning_alerts: { action: "read", secret: true },
};

function strField(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 && !v.includes("\0") ? v : undefined;
}

export function githubClassifier(tool: string, input: Record<string, unknown>): ClassifierResult {
  const desc = TOOL_TABLE[tool];
  if (!desc) return RBU; // unknown / out-of-scope tool on a known server

  let action: Action;
  if (desc.action === "mm") {
    const method = strField(input.method);
    if (!method) return RBU;
    const a = desc.methods![method];
    if (!a) return RBU;
    action = a;
  } else {
    action = desc.action;
  }

  if (desc.secret) return { kind: "Mapped", action, resource: "secret/gh" };

  const owner = strField(input.owner);
  const repo = strField(input.repo);
  const kind = desc.kind!;
  const isRead = action === "read";

  let resource: string;
  switch (desc.scope) {
    case "global":
      resource = `github/_/${kind}`;
      break;
    case "owner":
      if (owner) resource = `github/${owner}/_/${kind}`;
      else if (isRead) resource = `github/_/${kind}`;
      else return RBU;
      break;
    case "flex":
      resource = owner && repo ? `github/${owner}/${repo}/${kind}`
        : owner ? `github/${owner}/_/${kind}`
          : `github/_/${kind}`;
      break;
    case "repo":
    default:
      if (owner && repo) resource = `github/${owner}/${repo}/${kind}`;
      else if (isRead) resource = owner ? `github/${owner}/_/${kind}` : `github/_/${kind}`;
      else return RBU; // never mutate an ambiguous target
      break;
  }

  return { kind: "Mapped", action, resource };
}
```

- [ ] **Step 4: Run `npm test`** — expect PASS: all github cases green; full suite green.

- [ ] **Step 5: Commit**

```bash
git add src/classifiers/mcp/github.ts test/classifiers/mcp/github.test.ts
git commit -m "feat: github MCP classifier (common toolsets)"
```

---

## Task 2: register github in the MCP registry + integration tests

**Files:** Modify `src/classifiers/index.ts`; append tests to `test/classifiers/mcp/github.test.ts`.

- [ ] **Step 1: Write the failing test** — append to `test/classifiers/mcp/github.test.ts`

Add to the imports at the top of the file:
```ts
import { dispatchMcpClassifier } from "../../../src/classifiers/index.js";
import { resolve } from "../../../src/mapping.js";
import type { MCPParsed } from "../../../src/types.js";
```
Append at the bottom:
```ts
const ghEvent = (toolName: string, toolInput: Record<string, unknown>): MCPParsed =>
  ({ tool: toolName as `mcp__${string}__${string}`, toolName, toolInput });

describe("github dispatch + resolve integration", () => {
  it("dispatchMcpClassifier routes mcp__github__<tool> to githubClassifier", () => {
    assert.deepEqual(
      dispatchMcpClassifier(ghEvent("mcp__github__get_me", {})),
      { kind: "Mapped", action: "read", resource: "github/_/context" });
  });
  it("resolve maps an mcp__github mutation via the classifier", () => {
    const r = resolve(ghEvent("mcp__github__create_or_update_file",
      { owner: "acme", repo: "api", path: "a", content: "x", message: "m", branch: "main" }) as any,
      { version: 1, rules: [] });
    assert.deepEqual(r, { kind: "Mapped", action: "write", resource: "github/acme/api/file", source: "classifier" });
  });
  it("operator config overrides the github classifier", () => {
    const config = { version: 1 as const, rules: [
      { tool: "mcp__github__get_me" as const, matchType: "exact" as const,
        pattern: "mcp__github__get_me", action: "read" as const, resource: "github/override" },
    ]};
    const r = resolve(ghEvent("mcp__github__get_me", {}) as any, config);
    assert.equal(r.kind, "Mapped");
    if (r.kind === "Mapped") { assert.equal(r.resource, "github/override"); assert.equal(r.source, "config"); }
  });
  it("out-of-scope github tool → Unmapped (ask)", () => {
    assert.deepEqual(
      resolve(ghEvent("mcp__github__create_gist", { filename: "x", content: "y" }) as any, { version: 1, rules: [] }),
      { kind: "Unmapped" });
  });
});
```

- [ ] **Step 2: Run `npm test`** — expect FAIL: `dispatchMcpClassifier(mcp__github__get_me)` returns `NotApplicable` (github not registered), so the first assertion fails. RED.

- [ ] **Step 3: Register github** — in `src/classifiers/index.ts`, add the import and the registry entry. Find the existing `import { filesystemClassifier } from "./mcp/filesystem.js";` and add below it:
```ts
import { githubClassifier } from "./mcp/github.js";
```
Find the existing `MCP_REGISTRY` and add the `github` entry so it reads:
```ts
const MCP_REGISTRY: Record<string, McpClassifierFn> = {
  filesystem: filesystemClassifier,
  github: githubClassifier,
};
```

- [ ] **Step 4: Run `npm test`** — expect PASS: dispatch + resolve integration green; full suite green.

- [ ] **Step 5: Commit**

```bash
git add src/classifiers/index.ts test/classifiers/mcp/github.test.ts
git commit -m "feat: register github classifier in the MCP registry"
```

---

## Task 3: version bump + README coverage

**Files:** Modify `package.json`, `package-lock.json`, `README.md`. (Config/docs — TDD exception; suite must stay green.)

- [ ] **Step 1: Bump version** — set `package.json` `"version": "0.3.0-preview.2"`, then `npm install --package-lock-only` (lockfile records it in two places).

- [ ] **Step 2: Update README** — read the Tool Coverage section. Replace the `mcp__<server>__<tool>` row with:
```markdown
| `mcp__<server>__<tool>` | filesystem & github: full; others: matcher only | `filesystem` and `github` servers have built-in classifiers; other servers and unmapped/niche tools require operator config, otherwise `ask`. |
```
And replace the note under the table with:
```markdown
> v0.3.0 ships built-in classifiers for the `filesystem` and `github` MCP servers (github covers the common toolsets — repos/issues/PRs/actions/security/users/search; secret-scanning maps to `secret/gh`). Other MCP servers and niche github toolsets remain operator-config-only.
```

- [ ] **Step 3: Run `npm test` and `npm run build`** — full suite green (no new tests this task); build clean.

- [ ] **Step 4: Commit**

```bash
git add package.json package-lock.json README.md
git commit -m "chore: bump to 0.3.0-preview.2 and document github MCP coverage"
```

---

## Self-Review (run before execution)

**Spec coverage:** §4 actions + §5 tool table → Task 1 `TOOL_TABLE`. §6 algorithm → Task 1 `githubClassifier`. §3 resource scheme (repo/owner/global/flex + secret/gh) → Task 1 switch. §7 edge states → Task 1 tests. §8 registry → Task 2. §11 version/README → Task 3. Out-of-scope tools (§1.2) are covered implicitly by the `if (!desc) return RBU` default + the `create_gist`/`resolve_review_thread` tests.

**Placeholder scan:** No TBD/TODO; complete code in every code step.

**Type consistency:** `githubClassifier(tool: string, input: Record<string, unknown>): ClassifierResult` defined in Task 1, dispatched (same signature as `McpClassifierFn` in index.ts) in Task 2. `Desc.action: Action | "mm"` narrows correctly. `MCP_REGISTRY` entry matches the existing `McpClassifierFn` type. Resource strings (`github/<o>/<r>/<kind>`, `github/_/<kind>`, `secret/gh`) consistent between table, algorithm, and tests.
