import type { ClassifierResult } from "../types.js";

// Canon: piped execution of streamed content (`curl … | sh`) is its own
// operation — execute:shell/<first-token>. The resource is the opaque first
// token; deobfuscating what actually runs is the authorization service's
// job, not the taxonomy's. This check runs before the per-command
// classifiers: execute over the piped source outranks the source command's
// own class (e.g. `git show … | sh` is a pipe-to-shell, not a git read).

// Shell interpreters whose stdin is executed as a program. Matched by
// basename so a path-prefixed interpreter (`/bin/sh`) counts too — otherwise a
// read-mapped producer (`git show … | /bin/sh`) would launder arbitrary
// execution through a read:shell/git grant.
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
const basename = (t: string): string => t.slice(t.lastIndexOf("/") + 1);
const SAFE_FIRST_TOKEN = /^[A-Za-z0-9._-]+$/;

export function pipeToShellClassifier(normalizedCommand: string): ClassifierResult {
  const tokens = normalizedCommand.split(" ");
  for (let i = 1; i < tokens.length - 1; i++) {
    // A real pipe token (not `||`), optionally `|&`.
    if (tokens[i] !== "|" && tokens[i] !== "|&") continue;
    let j = i + 1;
    // Step over a single sudo/env wrapper word (`| sudo bash`, `| env sh`).
    if (tokens[j] === "sudo" || tokens[j] === "env") j += 1;
    const target = tokens[j];
    if (target === undefined || !SHELLS.has(basename(target))) continue;
    // Producer token guarded as before: an unsafe/expandable first token fails
    // closed rather than emitting a shell-metacharacter resource.
    const first = tokens[0] ?? "";
    if (!SAFE_FIRST_TOKEN.test(first)) return { kind: "RecognizedButUnclassified" };
    return { kind: "Mapped", action: "execute", resource: `shell/${first}` };
  }
  return { kind: "NotApplicable" };
}
