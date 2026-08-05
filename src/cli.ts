#!/usr/bin/env node
import { handleEvent } from "./hook.js";
import { allow, denyFor } from "./output.js";
import { ActionDeniedError, HookError, MalformedPayloadError } from "./errors.js";
import { enforce } from "./enforce-client.js";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { runValidate } from "./commands/validate.js";
import { runExplain } from "./commands/explain.js";
import { runListDefaults } from "./commands/list-defaults.js";
import { runDoctor, type DoctorInput, type PdpProbeResult } from "./commands/doctor.js";
import { renderValidateText, renderExplainText, renderListDefaultsText, renderDoctorText } from "./commands/render.js";

export type CliDeps = {
  stdin: string;
  stdout: (s: string) => void;
  env: Record<string, string | undefined>;
  configPath: string;
  fetchFn: typeof fetch;
  stderr?: (s: string) => void;
};

/** Read the package version at runtime from package.json (no hardcoded duplicate). */
function getPackageVersion(): string {
  try {
    const require = createRequire(import.meta.url);
    // Resolve relative to this file: dist/src/cli.js -> ../../package.json
    const pkg = require("../../package.json") as { version?: string };
    return pkg.version ?? "unknown";
  } catch {
    return "unknown";
  }
}

/** Best-effort endpoint reachability: any HTTP answer = reachable; no auth sent. */
async function probeEndpoint(endpoint: string | undefined, fetchFn: typeof fetch): Promise<boolean | null> {
  if (endpoint === undefined || endpoint === "") return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);
  try {
    await fetchFn(endpoint, { method: "HEAD", signal: controller.signal });
    return true; // TCP + HTTP answered (even 4xx/5xx counts as reachable)
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * PKA-214: doctor's negative control.
 *
 * Ask the configured endpoint to authorize a `delete` on a resource reserved for
 * this probe. A Vinctor PDP denies it — no grant names it, and the random suffix
 * means no grant can have been written for it in advance. A permit-everything
 * stub permits it, which is precisely what `doctor` must catch.
 *
 * Deliberately routed through the SAME `enforce` client the hook uses, so the
 * probe exercises the real verdict path — a permit is only a permit if the body
 * says so (D-8), a 403 is a verdict, and anything else is not an answer at all.
 * A separate hand-rolled request could pass while the hook's path was broken.
 *
 * The call leaves a denied audit record. That is correct: doctor's probe should
 * be as visible as any other authorization decision.
 */
const DOCTOR_DENY_PROBE_TIMEOUT_MS = 2000;

async function probePdpDenies(
  env: Record<string, string | undefined>,
  fetchFn: typeof fetch,
): Promise<PdpProbeResult> {
  const endpoint = env.VINCTOR_ENDPOINT;
  if (!endpoint) return { kind: "not_configured" };
  const missing = (["VINCTOR_AGENT_KEY", "VINCTOR_GRANT_REF"] as const).filter((k) => !env[k]);
  if (missing.length > 0) return { kind: "incomplete", missing };

  const resource = `vinctor/doctor/deny-probe/${randomUUID()}`;
  try {
    await enforce(
      { action: "delete", resource },
      {
        VINCTOR_ENDPOINT: endpoint,
        VINCTOR_AGENT_KEY: env.VINCTOR_AGENT_KEY!,
        VINCTOR_GRANT_REF: env.VINCTOR_GRANT_REF!,
        VINCTOR_BOUNDARY_ID: env.VINCTOR_BOUNDARY_ID,
      },
      fetchFn,
      DOCTOR_DENY_PROBE_TIMEOUT_MS,
    );
    // `enforce` resolving means the endpoint returned a verifiable permit.
    return { kind: "permitted" };
  } catch (e) {
    if (e instanceof ActionDeniedError) return { kind: "denied" };
    if (e instanceof HookError) {
      // A grant that is revoked/expired/not-active is a real deny code, but it
      // is NOT evidence of enforcement — it denies everything, including calls
      // that should be permitted. Reported as its own failure, not as a pass.
      if (e.code === "grant_revoked" || e.code === "grant_expired" || e.code === "grant_not_active") {
        return { kind: "grant_problem", code: e.code };
      }
      // service_unavailable covers a dead endpoint, a 401 from a wrong key, a
      // 5xx, and a 200 whose body is not a verifiable permit.
      return { kind: "error", detail: e.code };
    }
    return { kind: "error", detail: "unexpected failure" };
  }
}

/** Read a file, returning null instead of throwing (doctor best-effort reads). */
function safeRead(readFile: (p: string) => string, path: string): string | null {
  try {
    return readFile(path);
  } catch {
    return null;
  }
}

/**
 * Handle --version/-v and --help/-h flags.
 * Returns true if a flag was handled (caller should exit 0), false otherwise.
 *
 * Exported for unit testing. Does NOT call process.exit itself.
 */
export function handleCliFlags(
  argv: string[],
  stdout: (s: string) => void,
): boolean {
  const args = argv.slice(2); // strip "node" and script path
  if (args.includes("--version") || args.includes("-v")) {
    stdout(getPackageVersion());
    return true;
  }
  if (args.includes("--help") || args.includes("-h")) {
    const version = getPackageVersion();
    stdout([
      `vinctor-claude-hook ${version}`,
      "",
      "Hook mode (default): reads a PreToolUse JSON event on stdin, writes a",
      "permission decision JSON object on stdout.",
      "",
      "Usage:",
      "  vinctor-claude-hook                      Hook mode (reads stdin)",
      "  vinctor-claude-hook validate [PATH]      Lint a config file [--json]",
      "  vinctor-claude-hook explain [EVENT]      Show how an event maps; EVENT is a",
      "                                           file path, or pipe JSON on stdin [--json]",
      "  vinctor-claude-hook list-defaults        List the built-in coverage catalog [--json]",
      "  vinctor-claude-hook doctor               Self-check install + wiring, and verify",
      "                                           the endpoint denies a call it must deny",
      "                                           (sends one /v1/enforce request) [--json]",
      "  vinctor-claude-hook --version | --help",
      "",
      "Environment variables:",
      "  VINCTOR_ENDPOINT                    Authorization service base URL",
      "  VINCTOR_AGENT_KEY                   Agent API key (aak_...)",
      "  VINCTOR_GRANT_REF                   Grant reference (grt_...)",
      "  VINCTOR_ENFORCEMENT_MODE            enforce (default), simulate, or observe",
      "  VINCTOR_ENFORCE_TOOLS               Comma-separated tools promoted while simulating",
      "  VINCTOR_CLAUDE_CODE_HOOK_CONFIG     Path to hook config JSON",
      "                                      (default: .vinctor/claude-code-hook.json)",
    ].join("\n"));
    return true;
  }
  return false;
}

export async function runCli(deps: CliDeps): Promise<void> {
  let input: unknown;
  try {
    input = JSON.parse(deps.stdin);
  } catch {
    const output = deps.env.VINCTOR_ENFORCEMENT_MODE === "observe" ||
      deps.env.VINCTOR_ENFORCEMENT_MODE === "simulate"
      ? allow()
      : denyFor(new MalformedPayloadError("stdin is not JSON"));
    deps.stdout(JSON.stringify(output));
    return;
  }
  const out = await handleEvent(input, {
    env: deps.env,
    fetchFn: deps.fetchFn,
    configPath: deps.configPath,
    stderr: deps.stderr,
  });
  deps.stdout(JSON.stringify(out));
}

export type DispatchDeps = {
  argv: string[];
  stdout: (s: string) => void;
  env: Record<string, string | undefined>;
  readFile: (path: string) => string;
  exists: (path: string) => boolean;
  readStdin: () => Promise<string>;
  fetchFn: typeof fetch;
  // Optional diagnostic channel. Used only for the VINCTOR_HOOK_DEBUG line in
  // hook mode; defaults to a no-op so the hook protocol (stdout) is unaffected.
  stderr?: (s: string) => void;
  // Doctor-only runtime facts (supplied by the real entrypoint; optional so
  // existing callers/tests are unaffected — doctor falls back to process.*).
  binPath?: string | null;
  nodeVersion?: string;
};

const DEFAULT_CONFIG = ".vinctor/claude-code-hook.json";

/** The config path from a non-empty env override, else the default. */
function configPathFromEnv(env: Record<string, string | undefined>): string {
  const override = env.VINCTOR_CLAUDE_CODE_HOOK_CONFIG;
  return override && override.length > 0 ? override : DEFAULT_CONFIG;
}

export async function dispatchCli(deps: DispatchDeps): Promise<number> {
  const sub = deps.argv[2];
  const json = deps.argv.includes("--json");
  const positional = deps.argv.slice(3).filter((a) => !a.startsWith("-"));

  if (sub === "validate") {
    const configPath = positional[0] ?? configPathFromEnv(deps.env);
    // The CLI owns the filesystem: absent (exists=false) → raw null; present but
    // unreadable → exit 2; present → pass the contents to the pure runValidate.
    let raw: string | null;
    try {
      raw = deps.exists(configPath) ? deps.readFile(configPath) : null;
    } catch (e) {
      const msg = `could not read ${configPath}: ${(e as Error).message}`;
      deps.stdout(json
        ? JSON.stringify({ command: "validate", configPath, ok: false, ruleCount: 0, errors: [{ ruleIndex: null, field: null, message: msg }] })
        : `✗ ${msg}`);
      return 2;
    }
    const res = runValidate({ configPath, raw });
    deps.stdout(json ? JSON.stringify(res) : renderValidateText(res));
    return res.ok ? 0 : 1;
  }

  if (sub === "explain") {
    const eventPath = positional[0];
    // No file path → read the event from stdin (consistent with hook mode), so an
    // agent can pipe a PreToolUse event the same way it feeds the hook.
    let eventRaw: string | undefined;
    if (!eventPath) {
      const stdin = await deps.readStdin();
      if (stdin.trim() === "") {
        const msg = "explain requires an event: pass a file path or pipe a PreToolUse JSON event on stdin";
        deps.stdout(json ? JSON.stringify({ command: "explain", decision: "usage_error", message: msg }) : msg);
        return 2;
      }
      eventRaw = stdin;
    }
    try {
      const res = runExplain({
        eventPath,
        eventRaw,
        configPath: DEFAULT_CONFIG,
        env: deps.env,
        readFile: deps.readFile,
      });
      deps.stdout(json ? JSON.stringify(res) : renderExplainText(res));
      if (res.decision === "parse_error") return 2;
      if (res.decision === "config_error") return 1;
      return 0;
    } catch (e) {
      deps.stdout(json ? JSON.stringify({ command: "explain", decision: "usage_error", message: (e as Error).message }) : `Could not read event file: ${(e as Error).message}`);
      return 2;
    }
  }

  if (sub === "list-defaults") {
    const res = runListDefaults();
    deps.stdout(json ? JSON.stringify(res) : renderListDefaultsText(res));
    return 0;
  }

  if (sub === "doctor") {
    // The CLI owns the impure inputs; runDoctor is pure over the collected data.
    // Claude Code wires hooks in settings.json under hooks.PreToolUse.
    const home = deps.env.HOME ?? deps.env.USERPROFILE;
    const candidatePaths = [
      ...(home ? [`${home}/.claude/settings.json`, `${home}/.claude/settings.local.json`] : []),
      ".claude/settings.json",
      ".claude/settings.local.json",
    ];
    const configCandidates = candidatePaths.map((path) => ({
      path,
      raw: deps.exists(path) ? safeRead(deps.readFile, path) : null,
    }));
    const endpointReachable = await probeEndpoint(deps.env.VINCTOR_ENDPOINT, deps.fetchFn);
    const pdpProbe = await probePdpDenies(deps.env, deps.fetchFn);
    const inp: DoctorInput = {
      binPath: deps.binPath ?? null,
      nodeVersion: deps.nodeVersion ?? process.version,
      packageVersion: getPackageVersion(),
      env: deps.env,
      configCandidates,
      endpointReachable,
      pdpProbe,
    };
    const report = runDoctor(inp);
    deps.stdout(json ? JSON.stringify(report) : renderDoctorText(report));
    return report.ok ? 0 : 1;
  }

  // A bare token in argv[2] that isn't a known subcommand (and isn't a flag) is a
  // mistake — a typo or a command that doesn't exist (e.g. `lint`). Do NOT silently
  // fall into hook mode: that would read stdin and emit a confusing
  // malformed_payload decision. Fail fast with a helpful message and exit 2.
  if (sub !== undefined && !sub.startsWith("-")) {
    if (deps.stderr) {
      deps.stderr(`vinctor-claude-hook: unknown command "${sub}".`);
      deps.stderr(`Valid commands: validate [PATH] [--json], explain [EVENT] [--json], list-defaults [--json], --version, --help.`);
      deps.stderr(`Run with no command to act as a Claude Code PreToolUse hook (reads stdin).`);
    }
    return 2;
  }

  // No subcommand → hook mode.
  const configPath = configPathFromEnv(deps.env);
  // Optional, opt-in diagnostic: when VINCTOR_HOOK_DEBUG is set, write one line
  // to stderr naming the resolved config path and whether it was found. This is
  // gated behind a flag (not emitted on every event) and goes to stderr only, so
  // the stdout hook protocol is byte-identical. It never echoes secret env values.
  if (isTruthy(deps.env.VINCTOR_HOOK_DEBUG) && deps.stderr) {
    const found = deps.exists(configPath) ? "found" : "absent";
    deps.stderr(`vinctor-claude-hook: config path "${configPath}" (${found})`);
  }
  const stdin = await deps.readStdin();
  await runCli({
    stdin,
    stdout: deps.stdout,
    env: deps.env,
    configPath,
    fetchFn: deps.fetchFn,
    stderr: deps.stderr,
  });
  return 0;
}

function isTruthy(v: string | undefined): boolean {
  return v !== undefined && v !== "" && v !== "0" && v.toLowerCase() !== "false";
}

async function readStdin(): Promise<string> {
  let data = "";
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

// Run as a CLI when invoked directly OR via a bin symlink (npm installs the
// bin as a symlink, so argv[1] must be realpath'd before comparing — a naive
// `file://${argv[1]}` guard silently no-ops the published binary, which for a
// fail-closed hook would be a fail-OPEN).
const invokedAsMain = (() => {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
})();

if (invokedAsMain) {
  // --version / --help still short-circuit (no subcommand semantics).
  if (handleCliFlags(process.argv, (s) => process.stdout.write(s + "\n"))) {
    process.exit(0);
  }
  const code = await dispatchCli({
    argv: process.argv,
    stdout: (s) => process.stdout.write(s),
    stderr: (s) => process.stderr.write(s + "\n"),
    env: process.env,
    readFile: (p) => readFileSync(p, "utf8"),
    exists: (p) => existsSync(p),
    readStdin,
    fetchFn: fetch,
    binPath: (() => {
      try {
        return process.argv[1] ? realpathSync(process.argv[1]) : null;
      } catch {
        return null;
      }
    })(),
    nodeVersion: process.version,
  });
  process.exit(code);
}
