# Vinctor Claude Code Hook — github MCP classifier Design Spec

> **Status:** Boundary Preview (continued)
> **Date:** 2026-06-10
> **Builds on:** `2026-06-10-vinctor-claude-code-hook-v0.3.0-design.md` (filesystem MCP classifier)
> **Authoritative for:** a built-in classifier for the `github` MCP server, covering the common toolsets. Version label `0.3.0-preview.2`.
>
> **⚠️ PARTIALLY SUPERSEDED (2026-07-28).** This is the design record for the
> 0.3.0-preview.2 increment, kept as history. Two mappings below no longer
> describe the shipped classifier:
> - `create_repository` maps to **`github/{owner}/_/repo`** (owner from the
>   `organization` argument, degrading to `github/_/_/repo`), not the
>   namespace-less `github/_/repo` — PKA-150 added a namespace-write form so an
>   operator can grant "create a repository under THIS org". Existing
>   `github/_/repo` grants no longer match and must be re-issued.
> - `fork_repository` is multi-effect: source fork **+** source contents read
>   **+** destination namespace write — PKA-149.
>
> `search_repositories` → `github/_/repo` is unchanged and still correct: that
> is a global *search* over repos, not a namespace write.

---

## 1. Scope

The MCP-server dispatch infrastructure already exists (from the filesystem
increment): `dispatchMcpClassifier`, `MCP_REGISTRY`, and the `resolve()` MCP
branch. This increment adds one entry — `github` → `githubClassifier` — plus the
classifier and its tests. **No changes to `mapping.ts`, `index.ts`'s dispatch
logic (only a registry entry), or any other infrastructure.**

### 1.1 In scope (mapped toolsets)
`context`, `repos`, `git`, `issues`, `pull_requests`, `actions`, `code_security`,
`secret_protection` (read-only alerts), `dependabot`, `users`, `search`. Plus the
deprecated `actions`/workflow tool aliases the current server still accepts.

### 1.2 Out of scope this increment (→ `RecognizedButUnclassified` → ask)
`gists`, `projects`, `discussions`, `labels`, `notifications`, `stargazers`
(`star_repository`/`unstar_repository`/`list_starred_repositories`),
`security_advisories`, `copilot` (`assign_copilot_to_issue`,
`request_copilot_review`). These are recognized as `github` tools the classifier
doesn't map yet, so they return `RecognizedButUnclassified` and resolve to `ask`.
A later increment can add them. (This is the safe default for the whole long tail,
including future/unknown github tools.)

### 1.3 Preserved
Operator config always wins (evaluated before the classifier). The classifier only
produces `(action, resource)` — no reason strings, no `/v1/enforce` body change.
All five invariant ratchets unchanged. Boundary self-consistency: github secret
data maps to `secret/gh`, matching the existing `gh secret set` Bash classifier.

---

## 2. Server source

Canonical server: **`github/github-mcp-server`** (GitHub-maintained, Go), tool set
as of v1.2.0 (June 2025). Its tools are organized into opt-in *toolsets* and it
accepts a set of *deprecated aliases* for older workflow/actions tool names. The
classifier maps by **tool name only** and does not gate on toolset configuration
(a tool from a non-default toolset is still classified by name).

---

## 3. Resource scheme

```
github/<owner>/<repo>/<kind>     repo-scoped
github/<owner>/_/<kind>          owner-scoped (owner present, repo absent)
github/_/<kind>                  global (no owner/repo)
secret/gh                        any secret-scanning tool (consistency w/ gh CLI)
```

- `<owner>` / `<repo>` come from the `input.owner` / `input.repo` fields
  specifically, when each is a non-empty string without a null byte; otherwise
  treated as absent. A few read tools scope on a differently-named field (e.g.
  `get_team_members` uses `org`/`team_slug`); since those carry no `owner`/`repo`,
  they fall back to the global resource form (`github/_/<kind>`). That is an
  accepted fidelity trade-off for low-risk reads, not a correctness issue (the
  classifier never needs owner/repo to be safe for a read).
- `<kind>` is fixed per tool (see §5): `file`, `code`, `branch`, `release`,
  `collaborator`, `repo`, `fork`, `issue`, `pr`, `workflow`, `security`, `context`.
- The richer per-repo scheme (vs. the gh CLI classifier's coarse `gh/<kind>`) is
  intentional: it lets operator policy scope authorization per repository. Only
  secret data is unified to `secret/gh` for cross-surface consistency, because
  that is the cross-tool resource an operator most needs to govern uniformly.

---

## 4. Action vocabulary mapping

From the fixed verbs `read | write | execute | deploy | delete`:

- **read** — every `get_*` / `list_*` / `search_*`, `issue_read`,
  `pull_request_read`, `actions_list`, `actions_get`, `get_job_logs`,
  `get_repository_tree`, and all alert getters.
- **write** — content/metadata mutations: `create_or_update_file`, `push_files`,
  `create_branch`, `create_repository`, `fork_repository`, `issue_write`,
  `add_issue_comment`, `sub_issue_write`, the granular `create_issue` /
  `update_issue_*` tools, `create_pull_request`, `update_pull_request`,
  `update_pull_request_branch`, `pull_request_review_write`, the granular
  `update_pull_request_*` / review tools, and `actions_run_trigger`'s
  `cancel_workflow_run` method (+ its alias).
- **deploy** — `merge_pull_request` (merging is the change-introducing event;
  consistent with `gh release create` → deploy). Granular `merge_pull_request`
  has no alias.
- **execute** — `actions_run_trigger` methods `run_workflow`, `rerun_workflow_run`,
  `rerun_failed_jobs` (+ their deprecated single-purpose aliases `run_workflow`,
  `rerun_workflow_run`, `rerun_failed_jobs`). Running a CI/CD workflow is an
  execution whose effect the classifier can't know; `execute` is the precise verb.
- **delete** — `delete_file`, and `actions_run_trigger`'s `delete_workflow_run_logs`
  method (+ its alias).

`create_pull_request` is **write**, not deploy (a PR is a proposal; the merge is
the deploy gate).

---

## 5. Tool table (in-scope)

`scope`: `repo` (owner+repo), `owner` (owner only), `global` (neither), `flex`
(repo optional — search). `mm` marks a multi-method tool (action from `method`).

### context / users / search (read)
| tool | action | kind | scope |
|---|---|---|---|
| `get_me` | read | context | global |
| `get_teams` | read | context | global |
| `get_team_members` | read | context | owner |
| `search_users` | read | context | global |
| `search_repositories` | read | repo | global |
| `search_code` | read | code | global |
| `search_commits` | read | code | global |

### repos / git
| tool | action | kind | scope |
|---|---|---|---|
| `get_file_contents` | read | file | repo |
| `get_repository_tree` | read | file | repo |
| `list_commits` | read | code | repo |
| `get_commit` | read | code | repo |
| `list_branches` | read | branch | repo |
| `list_tags` | read | branch | repo |
| `get_tag` | read | branch | repo |
| `list_releases` | read | release | repo |
| `get_latest_release` | read | release | repo |
| `get_release_by_tag` | read | release | repo |
| `list_repository_collaborators` | read | collaborator | repo |
| `create_or_update_file` | write | file | repo |
| `push_files` | write | code | repo |
| `create_branch` | write | branch | repo |
| `delete_file` | delete | file | repo |
| `create_repository` | write | repo | global |
| `fork_repository` | write | fork | repo |

### issues
| tool | action | kind | scope |
|---|---|---|---|
| `issue_read` | read | issue | repo |
| `list_issues` | read | issue | repo |
| `search_issues` | read | issue | flex |
| `list_issue_types` | read | issue | owner |
| `issue_write` | write | issue | repo |
| `add_issue_comment` | write | issue | repo |
| `sub_issue_write` | write | issue | repo |
| granular: `create_issue`, `update_issue_title`, `update_issue_body`, `update_issue_assignees`, `update_issue_labels`, `update_issue_milestone`, `update_issue_type`, `update_issue_state`, `add_sub_issue`, `remove_sub_issue`, `reprioritize_sub_issue`, `set_issue_fields` | write | issue | repo |

### pull_requests
| tool | action | kind | scope |
|---|---|---|---|
| `pull_request_read` | read | pr | repo |
| `list_pull_requests` | read | pr | repo |
| `search_pull_requests` | read | pr | flex |
| `create_pull_request` | write | pr | repo |
| `update_pull_request` | write | pr | repo |
| `update_pull_request_branch` | write | pr | repo |
| `pull_request_review_write` | write | pr | repo |
| `add_comment_to_pending_review` | write | pr | repo |
| `add_reply_to_pull_request_comment` | write | pr | repo |
| `merge_pull_request` | deploy | pr | repo |
| granular: `update_pull_request_title`, `update_pull_request_body`, `update_pull_request_state`, `update_pull_request_draft_state`, `request_pull_request_reviewers`, `create_pull_request_review`, `submit_pending_pull_request_review`, `delete_pending_pull_request_review`, `add_pull_request_review_comment` | write | pr | repo |

> `resolve_review_thread` / `unresolve_review_thread` (granular, `threadID` only,
> no owner/repo) are NOT mapped — they return `RecognizedButUnclassified` (no
> derivable resource). The consolidated `pull_request_review_write` covers thread
> resolution with owner/repo present.

### actions / workflows
| tool | action | kind | scope |
|---|---|---|---|
| `actions_list` | read | workflow | repo |
| `actions_get` | read | workflow | repo |
| `get_job_logs` | read | workflow | repo |
| `actions_run_trigger` | **mm** | workflow | repo |
| deprecated read aliases: `list_workflows`, `list_workflow_runs`, `list_workflow_jobs`, `list_workflow_run_artifacts`, `get_workflow`, `get_workflow_run`, `get_workflow_job`, `get_workflow_run_usage`, `get_workflow_run_logs`, `get_workflow_job_logs`, `download_workflow_run_artifact` | read | workflow | repo |
| deprecated alias `run_workflow` | execute | workflow | repo |
| deprecated alias `rerun_workflow_run` | execute | workflow | repo |
| deprecated alias `rerun_failed_jobs` | execute | workflow | repo |
| deprecated alias `cancel_workflow_run` | write | workflow | repo |
| deprecated alias `delete_workflow_run_logs` | delete | workflow | repo |

`actions_run_trigger` method → action:
`run_workflow|rerun_workflow_run|rerun_failed_jobs` → **execute**;
`cancel_workflow_run` → **write**; `delete_workflow_run_logs` → **delete**.

### code_security / dependabot (read) and secret_protection (→ secret/gh)
| tool | action | kind/resource | scope |
|---|---|---|---|
| `get_code_scanning_alert` | read | security | repo |
| `list_code_scanning_alerts` | read | security | repo |
| `get_dependabot_alert` | read | security | repo |
| `list_dependabot_alerts` | read | security | repo |
| `get_secret_scanning_alert` | read | → `secret/gh` | (special) |
| `list_secret_scanning_alerts` | read | → `secret/gh` | (special) |

---

## 6. Resolution algorithm (classifier)

```
githubClassifier(tool, input):
  desc = TOOL_TABLE[tool]
  if !desc: return RecognizedButUnclassified        // unknown/out-of-scope tool

  // action
  if desc.action === "mm":
     method = input.method
     if not non-empty string: return RecognizedButUnclassified
     action = desc.methods[method]
     if !action: return RecognizedButUnclassified    // unknown method
  else:
     action = desc.action

  // resource
  if desc.secret: return Mapped{ action, "secret/gh" }

  owner = strField(input.owner); repo = strField(input.repo)   // undefined if not a clean non-empty string
  kind = desc.kind

  switch desc.scope:
    "global": resource = `github/_/${kind}`
    "owner":  resource = owner ? `github/${owner}/_/${kind}`
                               : (isRead(action) ? `github/_/${kind}` : RBU)
    "flex":   resource = owner&&repo ? `github/${owner}/${repo}/${kind}`
                       : owner       ? `github/${owner}/_/${kind}`
                       :               `github/_/${kind}`
    "repo":
       if owner && repo: resource = `github/${owner}/${repo}/${kind}`
       else if isRead(action):                         // reads tolerate missing scope
            resource = owner ? `github/${owner}/_/${kind}` : `github/_/${kind}`
       else: return RecognizedButUnclassified          // never mutate an ambiguous target

  return Mapped{ action, resource }
```

`strField(v)` returns the string iff `v` is a non-empty string without a null
byte, else undefined. `isRead(action)` is `action === "read"`.

---

## 7. Edge cases → state

| Case | State |
|---|---|
| Known read tool, owner+repo present | `Mapped{read, github/<o>/<r>/<kind>}` |
| Known read tool, owner-only / none | `Mapped{read, github/<o>/_/<kind>}` or `github/_/<kind>` |
| Known mutation (write/deploy/delete/execute), repo scope, owner+repo present | `Mapped{action, github/<o>/<r>/<kind>}` |
| Known mutation, repo scope, owner or repo missing | `RecognizedButUnclassified` |
| Secret-scanning tool | `Mapped{read, secret/gh}` |
| `actions_run_trigger` valid method | `Mapped{action-per-method, …/workflow}` |
| `actions_run_trigger` missing/unknown method | `RecognizedButUnclassified` |
| `create_repository` (global, no owner) | `Mapped{write, github/_/repo}` — **superseded, PKA-150:** now `Mapped{write, github/{organization}/_/repo}`, degrading to `github/_/_/repo` |
| `resolve_review_thread` / threadID-only tools | `RecognizedButUnclassified` |
| Unknown or out-of-scope `github` tool | `RecognizedButUnclassified` |
| Non-`github` server | `NotApplicable` (handled by dispatch, not this classifier) |

All non-`Mapped` results resolve to `ask` (no github pattern-defaults). No
implicit deny, ever.

---

## 8. Code organization

### New files
```
src/classifiers/mcp/github.ts          // githubClassifier(tool, input)
test/classifiers/mcp/github.test.ts
```
### Modified
```
src/classifiers/index.ts               // MCP_REGISTRY: add github: githubClassifier
package.json / package-lock.json       // version 0.3.0-preview.2
README.md                              // tool-coverage note: filesystem + github
```
### Unchanged
`mapping.ts` (dispatch already routes any `mcp__*`), `sensitive-paths.ts`,
`filesystem.ts`, `output.ts`, `enforce-client.ts`, `parser.ts`, `config.ts`,
`defaults/**`, all ratchet tests.

---

## 9. Testing (TDD)

`test/classifiers/mcp/github.test.ts` covers, at minimum:
- A representative read per toolset → `read, github/<o>/<r>/<kind>` (and owner-only
  / global resource forms).
- Each high-impact mutation: `create_or_update_file`/`push_files`/`create_branch`
  → write/file|code|branch; `delete_file` → delete; `create_pull_request` → write;
  `merge_pull_request` → **deploy**; `actions_run_trigger` run→**execute**,
  cancel→write, delete_logs→delete; `create_repository` → write global;
  `fork_repository` → write fork.
- Secret-scanning → `secret/gh` (both tools).
- A deprecated alias (`run_workflow` → execute; `get_workflow_run` → read).
- A granular tool (`update_issue_state` → write issue).
- Edge: mutation missing owner/repo → RBU; `actions_run_trigger` missing method →
  RBU; unknown/out-of-scope tool (`create_gist`, `frob_widget`) → RBU;
  `resolve_review_thread` → RBU.
- Dispatch: `dispatchMcpClassifier(mcp__github__…)` routes to the github classifier
  (append to the github test or extend the existing dispatch test).
- `resolve()`: an `mcp__github__create_or_update_file` event with no config →
  Mapped (source classifier); operator config still overrides; out-of-scope github
  tool → Unmapped (ask).

All existing tests stay green (currently 235). Build clean.

---

## 10. Out of scope (this increment)
Niche toolsets (§1.2); per-path file granularity within a repo (resource is the
repo + kind, not the file path); argument-driven severity (e.g. gist `public`,
copilot blast radius) — those are policy-layer concerns; a config toggle to
disable a built-in classifier; `npm publish`.

---

## 11. Acceptance criteria
- `mcp__github__<tool>` for in-scope tools maps per §4–§6; secret-scanning → `secret/gh`.
- Out-of-scope / unknown github tools, ambiguous-target mutations, and bad multi-method
  calls resolve to `ask` (RBU), never an implicit deny.
- Operator config still overrides; non-github MCP servers unaffected.
- `npm test` green (existing + new); `npm run build` clean.
- `package.json` is `0.3.0-preview.2`; README documents filesystem + github coverage.
