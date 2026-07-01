#!/usr/bin/env node
import { handleEvent } from "./hook.js";
import { denyFor } from "./output.js";
import { MalformedPayloadError } from "./errors.js";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { runValidate } from "./commands/validate.js";
import { runExplain } from "./commands/explain.js";
import { runListDefaults } from "./commands/list-defaults.js";
import { renderValidateText, renderExplainText, renderListDefaultsText } from "./commands/render.js";

export type CliDeps = {
  stdin: string;
  stdout: (s: string) => void;
  env: Record<string, string | undefined>;
  configPath: string;
  fetchFn: typeof fetch;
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
      "  vinctor-claude-hook --version | --help",
      "",
      "Environment variables:",
      "  VINCTOR_ENDPOINT                    Authorization service base URL",
      "  VINCTOR_AGENT_KEY                   Agent API key (aak_...)",
      "  VINCTOR_GRANT_REF                   Grant reference (grt_...)",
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
    deps.stdout(JSON.stringify(denyFor(new MalformedPayloadError("stdin is not JSON"))));
    return;
  }
  const out = await handleEvent(input, {
    env: deps.env,
    fetchFn: deps.fetchFn,
    configPath: deps.configPath,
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

if (import.meta.url === `file://${process.argv[1]}`) {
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
  });
  process.exit(code);
}
