import type { Action, ClassifierResult } from "../types.js";
import { validSegment } from "./github-target.js";

export const dockerFamily = "docker" as const;

const RBU: ClassifierResult = { kind: "RecognizedButUnclassified" };

// Canon grammar: container/<registry>/<image>. Unqualified refs bind docker's
// default registry (docker.io); the tag/digest is not part of the resource.
function parseImageRef(token: string): { registry: string; image: string } | null {
  let ref = token.split("@")[0]!; // strip digest
  const slash = ref.lastIndexOf("/");
  const colon = ref.lastIndexOf(":");
  if (colon > slash) ref = ref.slice(0, colon); // strip tag (not a registry port)
  if (ref.length === 0) return null;

  const parts = ref.split("/");
  let registry = "docker.io";
  let imageParts = parts;
  if (parts.length >= 2 && (parts[0]!.includes(".") || parts[0]!.includes(":") || parts[0] === "localhost")) {
    registry = parts[0]!;
    imageParts = parts.slice(1);
  }
  if (imageParts.length === 0) return null;
  // registry may carry a :port; image segments must be clean path segments.
  const registryHost = registry.split(":")[0]!;
  if (!validSegment(registryHost)) return null;
  if (!imageParts.every((s) => validSegment(s))) return null;
  return { registry, image: imageParts.join("/") };
}

function mapped(action: Action, ref: { registry: string; image: string }): ClassifierResult {
  return { kind: "Mapped", action, resource: `container/${ref.registry}/${ref.image}` };
}

// docker-run flags we can safely step over when locating the image token.
// Anything dash-prefixed outside these sets (and not --flag=value form) makes
// the image position ambiguous → RBU, never a guessed resource.
const RUN_BOOL_FLAGS = new Set([
  "-d", "--detach", "--rm", "-i", "--interactive", "-t", "--tty", "-it", "-ti",
  "--init", "--privileged", "-P", "--publish-all", "--read-only", "--no-healthcheck",
]);
const RUN_VALUE_FLAGS = new Set([
  "-e", "--env", "-v", "--volume", "-p", "--publish", "--name", "--network", "--net",
  "-w", "--workdir", "-u", "--user", "--entrypoint", "-l", "--label", "--mount",
  "--add-host", "--dns", "-m", "--memory", "--cpus", "--restart", "--platform",
  "--pull", "-h", "--hostname", "--env-file",
]);

function findRunImage(rest: string[]): string | null {
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i]!;
    if (t.startsWith("-")) {
      if (t.includes("=")) continue;
      if (RUN_BOOL_FLAGS.has(t)) continue;
      if (RUN_VALUE_FLAGS.has(t)) { i++; continue; }
      return null; // unknown flag: the next token may be its value — ambiguous
    }
    return t;
  }
  return null;
}

function findTagFlag(rest: string[]): string | null {
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i]!;
    if (t === "-t" || t === "--tag") return rest[i + 1] ?? null;
    if (t.startsWith("--tag=")) return t.slice("--tag=".length);
  }
  return null;
}

export function dockerClassifier(normalizedCommand: string): ClassifierResult {
  const tokens = normalizedCommand.split(" ");
  if (tokens[0] !== "docker") return { kind: "NotApplicable" };
  const sub = tokens[1];
  const rest = tokens.slice(2);

  if (sub === "push" || sub === "rmi") {
    const positionals = rest.filter((t) => !t.startsWith("-"));
    if (positionals.length !== 1) return RBU; // none: ambiguous; several: multi-target (adapter policy)
    const ref = parseImageRef(positionals[0]!);
    if (!ref) return RBU;
    return mapped(sub === "push" ? "deploy" : "delete", ref);
  }
  if (sub === "build") {
    const tag = findTagFlag(rest);
    const ref = tag ? parseImageRef(tag) : null;
    if (!ref) return RBU; // untagged build has no canon resource to bind
    return mapped("execute", ref);
  }
  if (sub === "run") {
    const imageToken = findRunImage(rest);
    const ref = imageToken ? parseImageRef(imageToken) : null;
    if (!ref) return RBU;
    return mapped("execute", ref);
  }
  return { kind: "NotApplicable" };
}
