import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ClassifierResult } from "../types.js";

export const npmFamilies = ["npm", "pnpm", "yarn", "npx"] as const;

// Canon: package scripts and install lifecycles run arbitrary code →
// execute:shell/<first-token>; npx fetches and runs an arbitrary binary →
// execute:shell/npx; publish ships to the registry → deploy:pkg/npm/<name>.
const EXECUTE_SUBCOMMANDS = new Set(["test", "run", "install", "ci"]);

// Official npm package-name shape (also excludes `.`/`..` and path-unsafe
// segments, so the name is safe to embed in a resource path).
const NPM_NAME = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
const MAX_PACKAGE_JSON_BYTES = 1024 * 1024;

function packageNameFromCwd(cwd: string | undefined): string | null {
  const base = cwd ?? process.cwd();
  try {
    const raw = readFileSync(join(base, "package.json"), { encoding: "utf8" });
    if (raw.length > MAX_PACKAGE_JSON_BYTES) return null;
    const name: unknown = (JSON.parse(raw) as { name?: unknown }).name;
    if (typeof name !== "string" || name.length > 214 || !NPM_NAME.test(name)) return null;
    return name;
  } catch {
    return null;
  }
}

// publish flags that take a separate value token (so the value is not
// mistaken for a positional target).
const PUBLISH_VALUE_FLAGS = new Set(["--tag", "--access", "--otp", "--registry", "--workspace", "-w"]);

function hasPublishPositional(rest: string[]): boolean {
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i]!;
    if (t.startsWith("-")) {
      if (!t.includes("=") && PUBLISH_VALUE_FLAGS.has(t)) i++;
      continue;
    }
    return true;
  }
  return false;
}

export function npmClassifier(normalizedCommand: string, cwd?: string): ClassifierResult {
  const tokens = normalizedCommand.split(" ");
  const head = tokens[0];
  if (!head || !(npmFamilies as readonly string[]).includes(head)) {
    return { kind: "NotApplicable" };
  }
  if (head === "npx") {
    return { kind: "Mapped", action: "execute", resource: "shell/npx" };
  }
  const sub = tokens[1];
  if (sub !== undefined && EXECUTE_SUBCOMMANDS.has(sub)) {
    return { kind: "Mapped", action: "execute", resource: `shell/${head}` };
  }
  if (sub === "publish") {
    // A positional target (folder/tarball) publishes something other than the
    // cwd package — its name is not honestly resolvable from here.
    if (hasPublishPositional(tokens.slice(2))) return { kind: "RecognizedButUnclassified" };
    const name = packageNameFromCwd(cwd);
    if (!name) return { kind: "RecognizedButUnclassified" };
    return { kind: "Mapped", action: "deploy", resource: `pkg/npm/${name}` };
  }
  return { kind: "NotApplicable" };
}
