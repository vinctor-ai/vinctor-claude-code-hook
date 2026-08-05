import type { ClassifierResult } from "../types.js";
import { parseGithubRemote } from "./github-target.js";
import { scanStaticShellWords } from "./shell-words.js";

export const gitFamily = "git" as const;

// Canon (vinctor-conformance): local git operations classify over shell/git;
// `git push` classifies over the push remote's repo — write
// github/<owner>/<repo>/contents, or delete for the --force spellings (force
// push destroys the remote ref's previous history).
const READ_ONLY = new Set(["status", "log", "show", "diff", "fetch", "blame", "describe", "rev-parse"]);
const WRITE_LOCAL = new Set(["add", "commit", "stash", "pull", "clone"]);

const UNSAFE_GIT_GLOBAL_VALUE_OPTIONS = new Set(["-c", "--config-env"]);
const GIT_GLOBAL_FLAG_OPTIONS = new Set([
  "-p",
  "--paginate",
  "-P",
  "--no-pager",
  "--no-replace-objects",
  "--bare",
  "--literal-pathspecs",
  "--glob-pathspecs",
  "--noglob-pathspecs",
  "--icase-pathspecs",
  "--no-optional-locks",
  "--no-lazy-fetch",
  "--no-advice",
]);

export type StaticGitInvocation =
  | { kind: "NotGit" }
  | { kind: "Unsafe" }
  | { kind: "Command"; words: readonly string[] };

const basename = (word: string): string => word.slice(word.lastIndexOf("/") + 1);
const TRUSTED_GIT_EXECUTABLES = new Set(["git", "/bin/git", "/usr/bin/git", "/usr/local/bin/git", "/opt/homebrew/bin/git"]);
const GIT_PREFIX_WRAPPERS = new Set(["command", "env"]);
const STANDARD_GIT_SCHEMES = new Set(["file", "git", "http", "https", "ssh"]);

function isForceWithLease(token: string): boolean {
  const option = token.split("=", 1)[0]!;
  return option.startsWith("--force-w") && "--force-with-lease".startsWith(option);
}

function isDestructivePushArgument(token: string): boolean {
  const option = token.split("=", 1)[0]!;
  return (
    token === "--force" ||
    token === "-f" ||
    isForceWithLease(token) ||
    (option.startsWith("--de") && "--delete".startsWith(option)) ||
    (option.startsWith("--m") && "--mirror".startsWith(option)) ||
    (option.startsWith("--pru") && "--prune".startsWith(option)) ||
    /^-[dfu]*[df][dfu]*$/.test(token) ||
    (token.startsWith(":") && token.length > 1) ||
    (token.startsWith("+") && token.length > 1)
  );
}

function isAllowedPushOption(token: string): boolean {
  return (
    isDestructivePushArgument(token) ||
    token === "-u" ||
    token === "--set-upstream" ||
    token === "--tags"
  );
}

function isExplicitSafeRemote(token: string): boolean {
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(token)?.[1]?.toLowerCase();
  if (scheme !== undefined) return STANDARD_GIT_SCHEMES.has(scheme);
  if (/^(?:[^/@\s]+@)?[^:/\s]+:.+/.test(token)) return true;
  return token === "." || token === ".." || token.startsWith("/") || token.startsWith("./") || token.startsWith("../");
}

function unsafeGitExecutionOptions(words: readonly string[]): boolean {
  const subcommand = words[1] ?? "";
  const args = words.slice(2);
  if (args.some((token) => {
    const option = token.split("=", 1)[0]!;
    const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(token)?.[1]?.toLowerCase();
    if (
      ["fetch", "pull", "clone", "push"].includes(subcommand) &&
      scheme !== undefined &&
      !STANDARD_GIT_SCHEMES.has(scheme)
    ) return true;
    if (
      option === "--ext-diff" ||
      (option.startsWith("--ext-d") && "--ext-diff".startsWith(option)) ||
      option === "--textconv" ||
      (option.startsWith("--textc") && "--textconv".startsWith(option))
    ) return true;
    if (
      ["fetch", "pull", "clone"].includes(subcommand) &&
      (((subcommand === "clone" ? option.startsWith("--u") : option.startsWith("--upl")) &&
        "--upload-pack".startsWith(option)) ||
        ((subcommand === "clone" ? option.startsWith("--no-u") : option.startsWith("--no-upl")) &&
          "--no-upload-pack".startsWith(option)))
    ) return true;
    if (subcommand === "clone" && /^-[^-]*u/.test(token)) return true;
    return (
      subcommand === "push" &&
      ((option.startsWith("--rece") && "--receive-pack".startsWith(option)) ||
        (option.startsWith("--no-rece") && "--no-receive-pack".startsWith(option)) ||
        (option.startsWith("--e") && "--exec".startsWith(option)) ||
        (option.startsWith("--no-e") && "--no-exec".startsWith(option)))
    );
  })) return true;
  if (
    ["fetch", "pull"].includes(subcommand) && args.some((token) => token.startsWith("-"))
  ) return true;
  if (
    subcommand === "push" &&
    args.some((token) => token.startsWith("-") && !isAllowedPushOption(token))
  ) return true;
  if (
    ["fetch", "pull"].includes(subcommand) ||
    (subcommand === "push" && !args.some(isDestructivePushArgument))
  ) {
    const target = args.find((token) => !token.startsWith("-"));
    return target === undefined || !isExplicitSafeRemote(target);
  }
  return false;
}

export function resolveStaticGitInvocation(words: readonly string[]): StaticGitInvocation {
  let gitIndex = words[0] === "!" ? 1 : 0;
  while (GIT_PREFIX_WRAPPERS.has(words[gitIndex] ?? "")) gitIndex += 1;

  const executable = words[gitIndex];
  if (executable === undefined || !TRUSTED_GIT_EXECUTABLES.has(executable)) {
    return words.slice(gitIndex).some((word) => basename(word) === "git")
      ? { kind: "Unsafe" }
      : { kind: "NotGit" };
  }

  let cursor = gitIndex + 1;
  while (cursor < words.length) {
    const token = words[cursor]!;
    if (!token.startsWith("-")) {
      const commandWords = ["git", ...words.slice(cursor)];
      return unsafeGitExecutionOptions(commandWords) ||
        (["fetch", "pull", "clone", "push"].includes(commandWords[1] ?? "") &&
          commandWords.slice(2).some((word) => word.includes("::")))
        ? { kind: "Unsafe" }
        : { kind: "Command", words: commandWords };
    }
    if (
      UNSAFE_GIT_GLOBAL_VALUE_OPTIONS.has(token) ||
      [...UNSAFE_GIT_GLOBAL_VALUE_OPTIONS].some((option) => token.startsWith(`${option}=`))
    ) return { kind: "Unsafe" };
    if (GIT_GLOBAL_FLAG_OPTIONS.has(token)) {
      cursor += 1;
      continue;
    }
    return { kind: "Unsafe" };
  }
  return { kind: "Unsafe" };
}

export function gitClassifier(normalizedCommand: string): ClassifierResult {
  const scanned = scanStaticShellWords(normalizedCommand);
  if (!scanned.safe) return { kind: "RecognizedButUnclassified" };
  const invocation = resolveStaticGitInvocation(scanned.words);
  switch (invocation.kind) {
    case "NotGit":
      return { kind: "NotApplicable" };
    case "Unsafe":
      return { kind: "RecognizedButUnclassified" };
    case "Command":
      return gitClassifierWords(invocation.words);
  }
}

export function gitClassifierWords(tokens: readonly string[]): ClassifierResult {
  const sub = tokens[1] ?? "";
  if (READ_ONLY.has(sub)) return { kind: "Mapped", action: "read", resource: "shell/git" };
  if (WRITE_LOCAL.has(sub)) return { kind: "Mapped", action: "write", resource: "shell/git" };

  if (sub === "push") {
    const rest = tokens.slice(2);
    if (rest.some((token) => token.startsWith("-") && !isAllowedPushOption(token))) {
      return { kind: "RecognizedButUnclassified" };
    }
    const destructive = rest.some(isDestructivePushArgument);
    // A non-force push needs an explicit GitHub URL because a named remote's
    // target is unavailable here. Force spellings can still be classified
    // conservatively as delete:shell/git without guessing that target.
    const remoteToken = rest.find((t) => !t.startsWith("-"));
    const remote = remoteToken ? parseGithubRemote(remoteToken) : null;
    if (!remote) {
      return destructive
        ? { kind: "Mapped", action: "delete", resource: "shell/git" }
        : { kind: "RecognizedButUnclassified" };
    }
    return {
      kind: "Mapped",
      action: destructive ? "delete" : "write",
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
