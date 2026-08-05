import type { ClassifierResult } from "../types.js";
import { normalizePathToken, classifySensitivePath } from "./sensitive-paths.js";

export const rmFamilies = ["rm", "rmdir"] as const;

// Canon: rm / rmdir → delete:fs/<path>, with the shared sensitive-path
// overlay (secret/<kind>) applied exactly as the filesystem MCP classifier
// does. Fail-closed rules:
// - multiple path arguments have no single (action, resource) → RBU
// - tokens the shell would expand (globs, variables, quotes, ~user) never
//   become resources → RBU (a `*` in a resource would read as a scope
//   wildcard downstream). The shell, not this classifier, decides what those
//   name, so which file is deleted is genuinely unknown here.
const SAFE_PATH = /^[A-Za-z0-9_@%+=:,./-]+$/;

export function rmClassifier(normalizedCommand: string): ClassifierResult {
  const tokens = normalizedCommand.split(" ");
  const head = tokens[0];
  if (head !== "rm" && head !== "rmdir") return { kind: "NotApplicable" };

  const positionals = tokens.slice(1).filter((t) => !t.startsWith("-"));
  if (positionals.length !== 1) return { kind: "RecognizedButUnclassified" };
  const raw = positionals[0]!;
  if (!SAFE_PATH.test(raw)) return { kind: "RecognizedButUnclassified" };

  // PKA-157/190. `.`/`..` segments used to land here as RBU, which was wrong at
  // BOTH ends. `rm a/../b` deletes a/b and was sent to the user as
  // unclassifiable; `rm /a/../../etc/passwd` — a deletion outside the root —
  // took the same exit, and RBU becomes `ask`, which
  // `--dangerously-skip-permissions` auto-approves. Now the first folds to a
  // real resource and the second is a hard deny: the target is not expressible,
  // and that is a parse failure, not a tool this classifier fails to recognise.
  const norm = normalizePathToken(raw);
  if (norm === null) return { kind: "ParseUnsafe" };
  const secret = classifySensitivePath(norm);
  return { kind: "Mapped", action: "delete", resource: secret ?? `fs/${norm}` };
}
