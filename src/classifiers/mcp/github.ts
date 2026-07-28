import type { Action, ClassifierResult, Requirement } from "../../types.js";

// Canon kinds (vinctor-conformance): pr, issue, workflow, release, contents,
// secret — the canon collapses file/code/branch into `contents`. The kinds
// beyond the canon (collaborator, repo, fork, security, context) cover
// operations the v1 canon deliberately omits; they remain adapter policy.
type Kind =
  | "contents" | "release" | "collaborator" | "repo"
  | "fork" | "issue" | "pr" | "workflow" | "security" | "secret" | "context";
// PKA-150: `namespace` is a write INTO a namespace (create a repo there),
// resource github/<owner>/_/repo — the 4-segment form with the repo slot set to
// the `_` sentinel and the `repo` kind. Its owner comes from the tool's
// `organization` arg, not a repo.
type Scope = "repo" | "owner" | "global" | "flex" | "namespace";

type Desc = {
  action: Action | "mm";
  kind?: Kind;
  scope?: Scope;
  methods?: Record<string, Action>;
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
  search_code: r("contents", "global"),
  search_commits: r("contents", "global"),

  // repos / git — the canon collapses file/code/branch kinds into `contents`
  get_file_contents: r("contents"),
  get_repository_tree: r("contents"),
  list_commits: r("contents"),
  get_commit: r("contents"),
  list_branches: r("contents"),
  list_tags: r("contents"),
  get_tag: r("contents"),
  list_releases: r("release"),
  get_latest_release: r("release"),
  get_release_by_tag: r("release"),
  get_release: r("release"), // canon name (classic server)
  list_repository_collaborators: r("collaborator"),
  create_or_update_file: w("contents"),
  push_files: w("contents"),
  create_branch: w("contents"),
  delete_file: d("contents"),
  // PKA-150: creating a repository is a write into a NAMESPACE, not the old
  // namespace-less global github/_/repo. Owner comes from `organization`.
  create_repository: w("repo", "namespace"),
  // PKA-149: fork_repository is multi-effect — see the special case in
  // githubClassifier. The descriptor names its PRIMARY pair (the source fork).
  fork_repository: w("fork"),

  // releases — publishing is externally effective → deploy (canon)
  create_release: { action: "deploy", kind: "release", scope: "repo" },
  publish_release: { action: "deploy", kind: "release", scope: "repo" },

  // issues
  issue_read: r("issue"),
  get_issue: r("issue"), // canon name (classic server)
  list_issues: r("issue"),
  search_issues: r("issue", "flex"),
  list_issue_types: r("issue", "owner"),
  issue_write: w("issue"),
  update_issue: w("issue"), // canon name (classic server)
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
  get_pull_request: r("pr"), // canon name (classic server)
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

  // secret_protection — canon kind `secret` under the repo scope
  get_secret_scanning_alert: r("secret"),
  list_secret_scanning_alerts: r("secret"),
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

  const owner = strField(input.owner);
  const repo = strField(input.repo);
  const kind = desc.kind!;
  const isRead = action === "read";

  let resource: string;
  switch (desc.scope) {
    case "global":
      resource = `github/_/${kind}`;
      break;
    case "namespace":
      // PKA-150: a write INTO a namespace. Owner from `organization` (the repo
      // is being CREATED, so there is no repo arg); degrades to the coarse
      // github/_/_/repo when the namespace is unknown, never to nothing — a
      // create that maps to no owner still creates a repo SOMEWHERE.
      resource = `github/${destinationNamespace(input)}/_/${kind}`;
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

  // PKA-149: fork_repository is three effects, not one. The primary pair above
  // is the source fork (unchanged, so existing fork grants keep working), but a
  // fork ALSO reads the source repo's contents (it copies them) and writes a NEW
  // repository into the destination namespace named by `organization`. Charging
  // only the source fork let a fork grant on acme/api create a repository — and a
  // copy of acme/api's contents — inside an org the operator never authorized.
  // The destination write uses the github/<owner>/_/repo namespace form (PKA-150)
  // and the hook denies unless ALL of them permit.
  if (tool === "fork_repository") {
    const alsoRequires: Requirement[] = [
      { action: "read", resource: `github/${owner}/${repo}/contents` },
      { action: "write", resource: `github/${destinationNamespace(input)}/_/repo` },
    ];
    return { kind: "Mapped", action, resource, alsoRequires };
  }

  return { kind: "Mapped", action, resource };
}

/**
 * The owner segment of a namespace-write resource (github/<owner>/_/repo): the
 * tool's `organization` arg. Absent means the caller's own account, which the
 * hook cannot name, so it degrades to the deliberately-coarse `_` — an operator
 * who wants to allow that grants github/_/_/repo explicitly. Never guessed from
 * the source owner: a fork into acme/api's own org is a different grant from a
 * fork into the agent's account.
 */
function destinationNamespace(input: Record<string, unknown>): string {
  return strField(input.organization) ?? "_";
}

/** Tool names this classifier recognizes (for the built-in coverage catalog). */
export const githubTools = Object.keys(TOOL_TABLE).sort();

/** A probe's known identifiers, used to render a tool's declared effect set. */
export type GithubProbe = {
  readonly owner: string;
  readonly repo: string;
  readonly organization: string;
};

/**
 * PKA-149 — the github multi-effect contract, declared as the COMPLETE
 * (action, resource) set each multi-effect tool must charge, rendered over a
 * probe's known identifiers. github operations are not path-shaped, so this is
 * the github analogue of FILESYSTEM_TOOL_PATH_PARAMS: a declaration the
 * classifier is proven to match.
 *
 * `test/classifiers/mcp/github-structural.test.ts` asserts that resolve()'s
 * enforcement plan for each tool here equals this set EXACTLY — full
 * (action, resource) pairs, so a dropped effect OR a dropped verb on a resource
 * that is otherwise present both fail — and that every OTHER mapped github tool
 * charges exactly one pair. So a new multi-effect github tool cannot ship
 * without either declaring its set here or being caught as a silent
 * multi-charger.
 *
 * The PKA-145 predecessor (GITHUB_SECOND_EFFECT_TOOLS + an
 * UNDER_DECLARED_BY_DESIGN exemption) only asserted "is/eventually-will-be
 * multi-effect" and let fork_repository sit exempt because the destination
 * namespace had no canon form. PKA-150 gave it github/<owner>/_/repo, so the
 * exemption is gone and the contract is now the full set, positively stated.
 */
export const GITHUB_MULTI_EFFECT: Readonly<
  Record<string, (p: GithubProbe) => readonly Requirement[]>
> = {
  fork_repository: (p) => [
    // primary: the fork action on the SOURCE (unchanged from before PKA-149)
    { action: "write", resource: `github/${p.owner}/${p.repo}/fork` },
    // a fork COPIES the source, so it reads its contents
    { action: "read", resource: `github/${p.owner}/${p.repo}/contents` },
    // and CREATES a repository in the destination namespace (PKA-150 form)
    { action: "write", resource: `github/${p.organization}/_/repo` },
  ],
};
