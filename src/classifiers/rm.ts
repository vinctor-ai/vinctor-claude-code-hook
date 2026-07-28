import type { ClassifierResult } from "../types.js";
import { normalizePathToken, classifySensitivePath } from "./sensitive-paths.js";

export const rmFamilies = ["rm", "rmdir"] as const;

// Canon: rm / rmdir → delete:fs/<path>, with the shared sensitive-path
// overlay (secret/<kind>) applied exactly as the filesystem MCP classifier
// does. Fail-closed rules:
// - multiple path arguments have no single (action, resource) → RBU
// - tokens the shell would expand (globs, variables, quotes, ~user) or that
//   contain `.`/`..` segments never become resources → RBU
//   (a `*` in a resource would read as a scope wildcard downstream).
const SAFE_PATH = /^[A-Za-z0-9_@%+=:,./-]+$/;

function hasDotSegments(p: string): boolean {
  return p.split("/").some((seg) => seg === "." || seg === "..");
}

export function rmClassifier(normalizedCommand: string): ClassifierResult {
  const tokens = normalizedCommand.split(" ");
  const head = tokens[0];
  if (head !== "rm" && head !== "rmdir") return { kind: "NotApplicable" };

  const positionals = tokens.slice(1).filter((t) => !t.startsWith("-"));
  if (positionals.length !== 1) return { kind: "RecognizedButUnclassified" };
  const raw = positionals[0]!;
  if (!SAFE_PATH.test(raw)) return { kind: "RecognizedButUnclassified" };

  const norm = normalizePathToken(raw);
  if (norm.length === 0 || hasDotSegments(norm)) return { kind: "RecognizedButUnclassified" };
  const secret = classifySensitivePath(norm);
  return { kind: "Mapped", action: "delete", resource: secret ?? `fs/${norm}` };
}
