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
// Wrapper words stepped over before the interpreter — matched by basename like
// the interpreter itself, so `| /usr/bin/env bash` can't slip past the skip.
const WRAPPERS = new Set(["sudo", "env"]);
const basename = (t: string): string => t.slice(t.lastIndexOf("/") + 1);
const SAFE_FIRST_TOKEN = /^[A-Za-z0-9._-]+$/;

type ShellControlScan = { unsupported: boolean; pipeCount: number };

export function scanShellControls(rawCommand: string): ShellControlScan {
  let quote: "single" | "double" | null = null;
  let pipeCount = 0;

  for (let i = 0; i < rawCommand.length; i += 1) {
    const current = rawCommand[i]!;
    const next = rawCommand[i + 1];

    if (current === "\n" || current === "\r") return { unsupported: true, pipeCount };
    if (quote === "single") {
      if (current === "'") quote = null;
      continue;
    }
    if (current === "\\") {
      if (next === undefined || next === "\n" || next === "\r") return { unsupported: true, pipeCount };
      i += 1;
      continue;
    }
    if (current === "'") {
      if (quote === null) quote = "single";
      continue;
    }
    if (current === "\"") {
      quote = quote === "double" ? null : "double";
      continue;
    }
    if (current === "`" || (current === "$" && next === "(")) {
      return { unsupported: true, pipeCount };
    }
    if (quote === "double") continue;
    if (current === "|") {
      if (next === "|") return { unsupported: true, pipeCount };
      pipeCount += 1;
      if (next === "&") i += 1;
      continue;
    }
    if (current === ";" || current === "&" || current === "<" || current === ">" || current === "(" || current === ")") {
      return { unsupported: true, pipeCount };
    }
  }

  return { unsupported: quote !== null, pipeCount };
}

export function pipeToShellClassifier(normalizedCommand: string): ClassifierResult {
  const scan = scanShellControls(normalizedCommand);
  if (scan.unsupported || scan.pipeCount > 1) return { kind: "RecognizedButUnclassified" };
  if (scan.pipeCount === 0) return { kind: "NotApplicable" };

  const tokens = normalizedCommand.split(" ");
  for (let i = 1; i < tokens.length - 1; i++) {
    // A real pipe token (not `||`), optionally `|&`.
    if (tokens[i] !== "|" && tokens[i] !== "|&") continue;
    let j = i + 1;
    // Step over sudo/env wrapper words by basename (`| sudo bash`,
    // `| /usr/bin/env bash`, `| sudo env sh`).
    while (WRAPPERS.has(basename(tokens[j] ?? ""))) j += 1;
    const target = tokens[j];
    if (target === undefined || !SHELLS.has(basename(target))) continue;
    // Producer token guarded as before: an unsafe/expandable first token fails
    // closed rather than emitting a shell-metacharacter resource.
    const first = basename(tokens[0] ?? "");
    if (!SAFE_FIRST_TOKEN.test(first)) return { kind: "RecognizedButUnclassified" };
    return { kind: "Mapped", action: "execute", resource: `shell/${first}` };
  }
  return { kind: "NotApplicable" };
}
