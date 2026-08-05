import type { Action, ClassifierResult } from "../types.js";
import { parseRepoFlag } from "./github-target.js";

export const ghFamily = "gh" as const;

// Canon: gh subcommands are CLI analogs of the GitHub API operations and
// classify identically over github/<owner>/<repo>/<kind>. The target repo is
// taken from the --repo/-R flag only; without it gh resolves the repo from
// local git config this classifier does not read → RecognizedButUnclassified
// (never mutate an ambiguous target; the hook asks).
const SUBCOMMANDS: Record<string, { action: Action; kind: string }> = {
  "pr merge": { action: "deploy", kind: "pr" },          // analog of merge_pull_request
  "release create": { action: "deploy", kind: "release" }, // analog of create_release
  "secret set": { action: "write", kind: "secret" },       // manage-secret over the repo's secret kind
};

export function ghClassifier(normalizedCommand: string): ClassifierResult {
  const tokens = normalizedCommand.split(" ");
  if (tokens[0] !== "gh") return { kind: "NotApplicable" };
  const desc = SUBCOMMANDS[`${tokens[1] ?? ""} ${tokens[2] ?? ""}`];
  if (!desc) return { kind: "NotApplicable" };
  const repo = parseRepoFlag(tokens.slice(3));
  if (!repo) return { kind: "RecognizedButUnclassified" };
  return {
    kind: "Mapped",
    action: desc.action,
    resource: `github/${repo.owner}/${repo.repo}/${desc.kind}`,
  };
}
