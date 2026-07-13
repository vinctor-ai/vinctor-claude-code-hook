import { parseEvent } from "../parser.js";
import { resolve } from "../mapping.js";
import type { HookConfig } from "../types.js";

/**
 * `doctor` — installation/wiring self-check. It verifies everything checkable
 * from OUTSIDE a live Claude Code session (resolved bin, node, a discovered
 * settings.json hook entry, VINCTOR_* env, endpoint reachability, and a
 * classifier smoke) and states clearly what it CANNOT prove: that Claude Code is
 * actually invoking the hook — only running a mapped tool call and watching the
 * PreToolUse hook fire can confirm that.
 *
 * runDoctor is pure: the CLI layer reads the filesystem / probes the network and
 * passes the results in.
 */

export type CheckStatus = "pass" | "warn" | "fail";
export type DoctorCheck = { name: string; status: CheckStatus; detail: string };

export type DoctorInput = {
  /** Absolute realpath of this CLI bin (for pasting into settings.json), or null. */
  binPath: string | null;
  /** process.version, e.g. "v20.11.0". */
  nodeVersion: string;
  /** package.json version. */
  packageVersion: string;
  env: Record<string, string | undefined>;
  /** Known Claude Code settings.json locations and their contents (raw null = absent). */
  configCandidates: Array<{ path: string; raw: string | null }>;
  /** Endpoint reachability: true/false when probed, null when unset/not probed. */
  endpointReachable: boolean | null;
};

export type DoctorReport = {
  command: "doctor";
  checks: DoctorCheck[];
  ok: boolean;
  caveat: string;
};

const CAVEAT =
  "doctor cannot prove Claude Code is invoking the hook. Confirm by running one " +
  "mapped tool call in Claude Code and watching the PreToolUse hook fire — a hook " +
  "wired in settings.json but with the wrong command path silently does nothing.";

const REQUIRED_ENV = ["VINCTOR_ENDPOINT", "VINCTOR_AGENT_KEY", "VINCTOR_GRANT_REF"] as const;
const DOCUMENTED_MATCHER = "Bash|Read|Write|Edit|MultiEdit|WebFetch|WebSearch|mcp__.*";

export function runDoctor(inp: DoctorInput): DoctorReport {
  const checks: DoctorCheck[] = [
    checkCli(inp),
    checkNode(inp),
    checkHookConfig(inp),
    checkEnv(inp),
    checkService(inp),
    checkClassifierSmoke(),
  ];
  const ok = checks.every((c) => c.status !== "fail");
  return { command: "doctor", checks, ok, caveat: CAVEAT };
}

function checkCli(inp: DoctorInput): DoctorCheck {
  if (inp.binPath) {
    return { name: "cli-resolved", status: "pass", detail: `hook command: ${inp.binPath} (v${inp.packageVersion})` };
  }
  return { name: "cli-resolved", status: "warn", detail: "could not resolve the bin path" };
}

function checkNode(inp: DoctorInput): DoctorCheck {
  const major = Number.parseInt(inp.nodeVersion.replace(/^v/, "").split(".")[0] ?? "", 10);
  if (Number.isFinite(major) && major >= 20) {
    return { name: "node-version", status: "pass", detail: `${inp.nodeVersion} (>= 20)` };
  }
  return { name: "node-version", status: "fail", detail: `${inp.nodeVersion} (requires >= 20)` };
}

function checkHookConfig(inp: DoctorInput): DoctorCheck {
  for (const cand of inp.configCandidates) {
    if (cand.raw === null) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(cand.raw);
    } catch {
      return { name: "hook-config", status: "warn", detail: `settings at ${cand.path} is not valid JSON` };
    }
    const matcher = findHookMatcher(parsed, inp.binPath);
    if (matcher === null) continue;
    if (matcher.trim() === ".*") {
      return {
        name: "hook-config",
        status: "warn",
        detail:
          `${cand.path} wires the hook but the matcher is \`.*\` — that routes every ` +
          `unrecognized/future tool through the hook (unmapped calls return "ask"). ` +
          `Prefer \`${DOCUMENTED_MATCHER}\`.`,
      };
    }
    if (!matcher.includes("Bash")) {
      return {
        name: "hook-config",
        status: "warn",
        detail: `${cand.path} wires the hook but the matcher (${matcher}) omits Bash`,
      };
    }
    return { name: "hook-config", status: "pass", detail: `wired in ${cand.path} (matcher: ${matcher})` };
  }
  return {
    name: "hook-config",
    status: "warn",
    detail:
      "no ~/.claude/settings.json or ./.claude/settings.json PreToolUse entry references this hook. " +
      "If your Claude Code settings live elsewhere, wire the hook there — then confirm it fires " +
      "on a mapped tool call.",
  };
}

/**
 * Return the PreToolUse matcher of the settings.json hook entry whose command
 * references this hook (by bin basename, the resolved bin path, or the built
 * dist/src/cli.js), or null if no entry references it. Matches Claude Code's
 * `hooks.PreToolUse[].hooks[].command` shape.
 */
function findHookMatcher(parsed: unknown, binPath: string | null): string | null {
  if (typeof parsed !== "object" || parsed === null) return null;
  const hooks = (parsed as { hooks?: unknown }).hooks;
  if (typeof hooks !== "object" || hooks === null) return null;
  const pre = (hooks as { PreToolUse?: unknown }).PreToolUse;
  if (!Array.isArray(pre)) return null;
  for (const entry of pre) {
    if (typeof entry !== "object" || entry === null) continue;
    const inner = (entry as { hooks?: unknown }).hooks;
    if (!Array.isArray(inner)) continue;
    const refsHook = inner.some((h) => {
      const cmd = typeof h === "object" && h !== null ? (h as { command?: unknown }).command : undefined;
      if (typeof cmd !== "string") return false;
      return (
        cmd.includes("vinctor-claude-hook") ||
        cmd.endsWith("dist/src/cli.js") ||
        (binPath !== null && cmd.includes(binPath))
      );
    });
    if (!refsHook) continue;
    const matcher = (entry as { matcher?: unknown }).matcher;
    return typeof matcher === "string" ? matcher : "";
  }
  return null;
}

function checkEnv(inp: DoctorInput): DoctorCheck {
  // Presence only — values are NEVER read into the report.
  const missing = REQUIRED_ENV.filter((k) => {
    const v = inp.env[k];
    return v === undefined || v === "";
  });
  if (missing.length === 0) {
    return { name: "vinctor-env", status: "pass", detail: "VINCTOR_ENDPOINT, VINCTOR_AGENT_KEY, VINCTOR_GRANT_REF all set" };
  }
  return {
    name: "vinctor-env",
    status: "warn",
    detail: `missing: ${missing.join(", ")} — the hook fail-closes (denies mapped calls) until these are set`,
  };
}

function checkService(inp: DoctorInput): DoctorCheck {
  if (inp.endpointReachable === null) {
    return { name: "service-reachable", status: "warn", detail: "VINCTOR_ENDPOINT not set — skipped" };
  }
  if (inp.endpointReachable) {
    return { name: "service-reachable", status: "pass", detail: "endpoint answered a request" };
  }
  return {
    name: "service-reachable",
    status: "warn",
    detail: "endpoint is set but did not answer — mapped calls will fail-closed until it is reachable",
  };
}

function checkClassifierSmoke(): DoctorCheck {
  // Prove the classifier maps a known command WITHOUT needing Claude Code or a
  // service. The probe must classify context-free (npm publish now resolves
  // the package name from the cwd, so it is unsuitable as a smoke probe).
  const builtInsOnly: HookConfig = { version: 1, rules: [] };
  const probe = "docker push docker.io/acme/api:1.4.2";
  try {
    const parsed = parseEvent({
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: probe },
    });
    const mapping = resolve(parsed, builtInsOnly);
    if (mapping.kind === "Mapped") {
      return { name: "classifier-smoke", status: "pass", detail: `${probe} -> ${mapping.action}:${mapping.resource}` };
    }
    return { name: "classifier-smoke", status: "fail", detail: `${probe} did not map (classifier broken)` };
  } catch (e) {
    return { name: "classifier-smoke", status: "fail", detail: `classifier threw: ${(e as Error).message}` };
  }
}
