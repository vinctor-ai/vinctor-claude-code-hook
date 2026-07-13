import type { ClassifierResult } from "../types.js";
import { parseGithubRemote } from "./github-target.js";

export const gitFamily = "git" as const;

// Canon (vinctor-conformance): local git operations classify over shell/git;
// `git push` classifies over the push remote's repo — write
// github/<owner>/<repo>/contents, or delete for the --force spellings (force
// push destroys the remote ref's previous history).
const READ_ONLY = new Set(["status", "log", "show", "diff", "fetch", "blame", "describe", "rev-parse"]);
const WRITE_LOCAL = new Set(["add", "commit", "stash", "pull", "clone"]);

export function gitClassifier(normalizedCommand: string): ClassifierResult {
  const tokens = normalizedCommand.split(" ");
  if (tokens[0] !== "git") return { kind: "NotApplicable" };
  const sub = tokens[1] ?? "";
  if (READ_ONLY.has(sub)) return { kind: "Mapped", action: "read", resource: "shell/git" };
  if (WRITE_LOCAL.has(sub)) return { kind: "Mapped", action: "write", resource: "shell/git" };

  if (sub === "push") {
    const rest = tokens.slice(2);
    const force = rest.some(
      (t) => t === "--force" || t === "-f" || t === "--force-with-lease" || t.startsWith("--force-with-lease="),
    );
    // The push remote must be resolvable from the command text alone. Only an
    // explicit github URL carries owner/repo; a bare remote NAME (origin, …)
    // needs repo config we do not read — never mutate an ambiguous target.
    const remoteToken = rest.find((t) => !t.startsWith("-"));
    const remote = remoteToken ? parseGithubRemote(remoteToken) : null;
    if (!remote) return { kind: "RecognizedButUnclassified" };
    return {
      kind: "Mapped",
      action: force ? "delete" : "write",
      resource: `github/${remote.owner}/${remote.repo}/contents`,
    };
  }
  if (sub === "reset" && tokens.includes("--hard")) {
    return { kind: "Mapped", action: "delete", resource: "shell/git" };
  }
  if (sub === "branch" && tokens.includes("-D")) {
    return { kind: "Mapped", action: "delete", resource: "shell/git" };
  }
  if (sub === "clean" && tokens.some((t) => t === "-f" || t === "-fd" || t === "-df")) {
    return { kind: "Mapped", action: "delete", resource: "shell/git" };
  }
  // Other git subcommands we don't have a specific classifier for: NotApplicable so defaults can match.
  return { kind: "NotApplicable" };
}
