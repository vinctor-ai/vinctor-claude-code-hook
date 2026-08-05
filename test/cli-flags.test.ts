import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { handleCliFlags } from "../src/cli.js";
import { dispatchCli } from "../src/cli.js";

describe("CLI flag handling", () => {
  it("--version prints a version string and returns true", () => {
    let out = "";
    const handled = handleCliFlags(["node", "cli.js", "--version"], (s) => { out += s; });
    assert.ok(handled, "should return true");
    assert.match(out, /\d+\.\d+\.\d+/, "should contain semver-like version");
    // Must not be hardcoded: version comes from package.json
    assert.ok(out.trim().length > 0, "output must not be empty");
  });

  it("-v alias also prints version and returns true", () => {
    let out = "";
    const handled = handleCliFlags(["node", "cli.js", "-v"], (s) => { out += s; });
    assert.ok(handled);
    assert.match(out, /\d+\.\d+\.\d+/);
  });

  it("--help prints usage block containing env var names and returns true", () => {
    let out = "";
    const handled = handleCliFlags(["node", "cli.js", "--help"], (s) => { out += s; });
    assert.ok(handled, "should return true");
    assert.ok(out.includes("VINCTOR_ENDPOINT"), "should mention VINCTOR_ENDPOINT");
    assert.ok(out.includes("VINCTOR_AGENT_KEY"), "should mention VINCTOR_AGENT_KEY");
    assert.ok(out.includes("VINCTOR_GRANT_REF"), "should mention VINCTOR_GRANT_REF");
    assert.ok(out.includes("VINCTOR_CLAUDE_CODE_HOOK_CONFIG"), "should mention VINCTOR_CLAUDE_CODE_HOOK_CONFIG");
    // Must mention stdin as hook mode
    assert.ok(out.toLowerCase().includes("stdin"), "should mention stdin");
    // Must NOT include hookSpecificOutput JSON
    assert.ok(!out.includes("hookSpecificOutput"), "must not include hookSpecificOutput JSON");
  });

  it("-h alias also prints help and returns true", () => {
    let out = "";
    const handled = handleCliFlags(["node", "cli.js", "-h"], (s) => { out += s; });
    assert.ok(handled);
    assert.ok(out.includes("VINCTOR_ENDPOINT"));
  });

  it("no flags -> returns false (hook mode proceeds)", () => {
    let out = "";
    const handled = handleCliFlags(["node", "cli.js"], (s) => { out += s; });
    assert.ok(!handled, "should return false");
    assert.equal(out, "", "should produce no output");
  });

  it("unknown flag -> returns false (does not intercept)", () => {
    let out = "";
    const handled = handleCliFlags(["node", "cli.js", "--foo"], (s) => { out += s; });
    assert.ok(!handled);
  });

  it("--version does not emit hookSpecificOutput JSON", () => {
    let out = "";
    handleCliFlags(["node", "cli.js", "--version"], (s) => { out += s; });
    assert.ok(!out.includes("hookSpecificOutput"), "must not include hookSpecificOutput JSON");
    assert.ok(!out.includes("permissionDecision"), "must not include permissionDecision JSON");
  });
});

function cap() {
  const out: string[] = [];
  return { out, write: (s: string) => out.push(s) };
}
// In-memory fs: `reader` throws ENOENT for unknown paths; `existsOf` reports
// membership. A path present in `files` exists and reads; a path in `unreadable`
// exists but throws when read (the present-but-unreadable case).
const reader = (files: Record<string, string>, unreadable: string[] = []) => (p: string): string => {
  if (unreadable.includes(p)) { const e = new Error("EACCES") as NodeJS.ErrnoException; e.code = "EACCES"; throw e; }
  if (!(p in files)) { const e = new Error("ENOENT") as NodeJS.ErrnoException; e.code = "ENOENT"; throw e; }
  return files[p]!;
};
const existsOf = (files: Record<string, string>, unreadable: string[] = []) => (p: string): boolean =>
  p in files || unreadable.includes(p);

const baseDeps = (files: Record<string, string>, opts: { unreadable?: string[]; env?: Record<string, string | undefined>; stdin?: string } = {}) => ({
  stdout: undefined as unknown as (s: string) => void, // set per-test
  env: opts.env ?? {},
  readFile: reader(files, opts.unreadable ?? []),
  exists: existsOf(files, opts.unreadable ?? []),
  readStdin: async () => opts.stdin ?? "",
  fetchFn: (async () => new Response("", { status: 200 })) as typeof fetch,
});

describe("dispatchCli — subcommands", () => {
  it("validate valid → exit 0, text output", async () => {
    const o = cap();
    const code = await dispatchCli({ argv: ["node", "cli", "validate", "c.json"], ...baseDeps({ "c.json": JSON.stringify({ version: 1, rules: [] }) }), stdout: o.write });
    assert.equal(code, 0);
    assert.match(o.out.join(""), /✓/);
  });

  it("validate invalid → exit 1", async () => {
    const o = cap();
    const code = await dispatchCli({ argv: ["node", "cli", "validate", "c.json"], ...baseDeps({ "c.json": JSON.stringify({ version: 1, rules: [{ tool: "Bash", matchType: "exact", pattern: "x", action: "yell", resource: "y" }] }) }), stdout: o.write });
    assert.equal(code, 1);
  });

  it("validate present-but-unreadable → exit 2 (G1)", async () => {
    const o = cap();
    const code = await dispatchCli({ argv: ["node", "cli", "validate", "locked.json"], ...baseDeps({}, { unreadable: ["locked.json"] }), stdout: o.write });
    assert.equal(code, 2);
    assert.match(o.out.join(""), /could not read/);
  });

  it("validate absent file → exit 0 with built-ins note", async () => {
    const o = cap();
    const code = await dispatchCli({ argv: ["node", "cli", "validate", "nope.json"], ...baseDeps({}), stdout: o.write });
    assert.equal(code, 0);
    assert.match(o.out.join(""), /built-in defaults only/);
  });

  it("validate --json → exit 1 and output is EXACTLY JSON.stringify(result) (G3)", async () => {
    const o = cap();
    const code = await dispatchCli({ argv: ["node", "cli", "validate", "c.json", "--json"], ...baseDeps({ "c.json": JSON.stringify({ version: 1, rules: [{ tool: "Bash", matchType: "exact", pattern: "x", action: "yell", resource: "y" }] }) }), stdout: o.write });
    assert.equal(code, 1);
    const out = o.out.join("");
    const parsed = JSON.parse(out);
    assert.equal(parsed.command, "validate");
    assert.equal(parsed.ok, false);
    // "and nothing else": the entire stdout is exactly the serialized result.
    assert.equal(out, JSON.stringify(parsed));
  });

  it("explain mapped → exit 0", async () => {
    const o = cap();
    const code = await dispatchCli({ argv: ["node", "cli", "explain", "e.json"], ...baseDeps({ "e.json": JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "docker push docker.io/acme/api:1.4.2" } }) }), stdout: o.write });
    assert.equal(code, 0);
    assert.match(o.out.join(""), /MAPPED/);
  });

  it("explain mapped --json → exit 0, parseable body with decision (G4)", async () => {
    const o = cap();
    const code = await dispatchCli({ argv: ["node", "cli", "explain", "e.json", "--json"], ...baseDeps({ "e.json": JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "docker push docker.io/acme/api:1.4.2" } }) }), stdout: o.write });
    assert.equal(code, 0);
    const parsed = JSON.parse(o.out.join(""));
    assert.equal(parsed.decision, "mapped");
    assert.equal(parsed.resource, "container/docker.io/acme/api");
  });

  it("list-defaults --json → exit 0, parseable catalog", async () => {
    const o = cap();
    const code = await dispatchCli({ argv: ["node", "cli", "list-defaults", "--json"], ...baseDeps({}), stdout: o.write });
    assert.equal(code, 0);
    const parsed = JSON.parse(o.out.join(""));
    assert.equal(parsed.command, "list-defaults");
    assert.ok(parsed.mcpServers.filesystem.length > 0);
    assert.ok(parsed.patternDefaults.length > 0);
  });

  it("list-defaults text → exit 0", async () => {
    const o = cap();
    const code = await dispatchCli({ argv: ["node", "cli", "list-defaults"], ...baseDeps({}), stdout: o.write });
    assert.equal(code, 0);
    assert.match(o.out.join(""), /Built-in coverage/);
  });

  it("explain missing event file → exit 2", async () => {
    const o = cap();
    const code = await dispatchCli({ argv: ["node", "cli", "explain", "missing.json"], ...baseDeps({}), stdout: o.write });
    assert.equal(code, 2);
  });

  it("explain malformed event → exit 2 parse_error (G5)", async () => {
    const o = cap();
    const code = await dispatchCli({ argv: ["node", "cli", "explain", "e.json", "--json"], ...baseDeps({ "e.json": JSON.stringify({ hook_event_name: "PreToolUse" }) }), stdout: o.write });
    assert.equal(code, 2);
    const parsed = JSON.parse(o.out.join(""));
    assert.equal(parsed.decision, "parse_error");
  });

  it("explain no positional event path AND empty stdin → exit 2", async () => {
    const o = cap();
    const code = await dispatchCli({ argv: ["node", "cli", "explain"], ...baseDeps({}), stdout: o.write });
    assert.equal(code, 2);
  });

  it("explain reads the event from stdin when no path is given → exit 0 mapped", async () => {
    const o = cap();
    const code = await dispatchCli({
      argv: ["node", "cli", "explain", "--json"],
      ...baseDeps({}, { stdin: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "docker push docker.io/acme/api:1.4.2" } }) }),
      stdout: o.write,
    });
    assert.equal(code, 0);
    const parsed = JSON.parse(o.out.join(""));
    assert.equal(parsed.decision, "mapped");
    assert.equal(parsed.resource, "container/docker.io/acme/api");
  });

  it("explain invalid config → exit 1 config_error", async () => {
    const o = cap();
    const code = await dispatchCli({
      argv: ["node", "cli", "explain", "e.json"],
      ...baseDeps({
        "e.json": JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "docker push docker.io/acme/api:1.4.2" } }),
        "c.json": JSON.stringify({ version: 1, rules: [{ tool: "Bash", matchType: "exact", pattern: "x", action: "yell", resource: "y" }] }),
      }, { env: { VINCTOR_CLAUDE_CODE_HOOK_CONFIG: "c.json" } }),
      stdout: o.write,
    });
    assert.equal(code, 1);
  });

  it("no subcommand → hook mode (exit 0, unchanged)", async () => {
    const o = cap();
    const code = await dispatchCli({ argv: ["node", "cli"], ...baseDeps({}, { stdin: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } }) }), stdout: o.write });
    assert.equal(code, 0);
    assert.match(o.out.join(""), /permissionDecision/);
  });

  it("unknown subcommand → exit 2 with stderr usage; no hook JSON, no stdin read (M2)", async () => {
    const o = cap();
    const err = cap();
    let stdinRead = false;
    const code = await dispatchCli({
      argv: ["node", "cli", "lint"],
      ...baseDeps({}),
      stdout: o.write,
      stderr: err.write,
      readStdin: async () => { stdinRead = true; return ""; },
    });
    assert.equal(code, 2);
    // helpful stderr naming the unknown subcommand + valid usage
    assert.match(err.out.join(""), /lint/);
    assert.match(err.out.join(""), /validate|explain/);
    // never emits a Claude hook decision, never reads stdin
    assert.doesNotMatch(o.out.join(""), /permissionDecision/);
    assert.equal(stdinRead, false);
  });

  it("a typo'd subcommand also exits 2, not hook mode (M2)", async () => {
    const o = cap();
    const err = cap();
    const code = await dispatchCli({ argv: ["node", "cli", "valdiate"], ...baseDeps({}), stdout: o.write, stderr: err.write });
    assert.equal(code, 2);
    assert.doesNotMatch(o.out.join(""), /permissionDecision/);
  });

  it("hook mode: VINCTOR_HOOK_DEBUG writes a config diagnostic to stderr, not stdout", async () => {
    const o = cap();
    const err = cap();
    const code = await dispatchCli({
      argv: ["node", "cli"],
      ...baseDeps({}, {
        env: { VINCTOR_HOOK_DEBUG: "1", VINCTOR_CLAUDE_CODE_HOOK_CONFIG: "my-config.json" },
        stdin: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } }),
      }),
      stdout: o.write,
      stderr: err.write,
    });
    assert.equal(code, 0);
    // The resolved config path appears on stderr...
    assert.match(err.out.join(""), /my-config\.json/);
    // ...and never on stdout (which carries only the hook decision JSON).
    assert.doesNotMatch(o.out.join(""), /my-config\.json/);
    assert.match(o.out.join(""), /permissionDecision/);
  });

  it("hook mode: no config-path diagnostic when VINCTOR_HOOK_DEBUG is unset", async () => {
    const o = cap();
    const err = cap();
    const code = await dispatchCli({
      argv: ["node", "cli"],
      ...baseDeps({}, { env: { VINCTOR_CLAUDE_CODE_HOOK_CONFIG: "my-config.json" }, stdin: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } }) }),
      stdout: o.write,
      stderr: err.write,
    });
    assert.equal(code, 0);
    // The config-path line is gated behind the flag. Other stderr diagnostics
    // are not: PKA-107 reports an unrecorded audit gap on every blocked
    // unmapped call, and that is deliberately unconditional.
    assert.doesNotMatch(err.out.join(""), /config path/);
    assert.doesNotMatch(err.out.join(""), /my-config\.json/);
  });

  it("hook mode: debug diagnostic never includes secret env values", async () => {
    const o = cap();
    const err = cap();
    await dispatchCli({
      argv: ["node", "cli"],
      ...baseDeps({}, {
        env: { VINCTOR_HOOK_DEBUG: "1", VINCTOR_AGENT_KEY: "aak_PROBE_secret", VINCTOR_GRANT_REF: "grt_PROBE_secret" },
        stdin: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } }),
      }),
      stdout: o.write,
      stderr: err.write,
    });
    const all = err.out.join("") + o.out.join("");
    assert.doesNotMatch(all, /aak_PROBE_secret/);
    assert.doesNotMatch(all, /grt_PROBE_secret/);
  });

  // PKA-214: a stub PDP that DENIES what it is asked to deny — the only shape
  // that should let `doctor` report ok. The old fixture answered every request
  // `200` with an empty body, which is not a PDP at all; it passed because
  // nothing beyond a bare `HEAD /` was ever sent.
  const denyingPdp = (async (_url, init) =>
    init?.method === "POST"
      ? new Response(JSON.stringify({ error: "action_denied" }), { status: 403 })
      : new Response("", { status: 200 })) as typeof fetch;
  const permitEverythingPdp = (async (_url, init) =>
    init?.method === "POST"
      ? new Response(JSON.stringify({ decision: "permit", audit_event_id: "evt_stub_000000" }), { status: 200 })
      : new Response("", { status: 200 })) as typeof fetch;
  const goodSettings = JSON.stringify({
    hooks: { PreToolUse: [{ matcher: "Bash|Read|Write|Edit|MultiEdit|WebFetch|WebSearch|mcp__.*", hooks: [{ type: "command", command: "vinctor-claude-hook" }] }] },
  });
  const doctorDeps = (fetchFn: typeof fetch, env: Record<string, string | undefined>) => ({
    ...baseDeps({ "/home/u/.claude/settings.json": goodSettings }, { env: { HOME: "/home/u", ...env } }),
    fetchFn,
    binPath: "/usr/local/bin/vinctor-claude-hook",
    nodeVersion: "v20.11.0",
  });
  const FULL_ENV = { VINCTOR_ENDPOINT: "http://127.0.0.1:9/", VINCTOR_AGENT_KEY: "aak_decoy", VINCTOR_GRANT_REF: "grt_decoy" };

  it("doctor → runs checks, --json emits a report, exit 0 when healthy", async () => {
    const o = cap();
    const code = await dispatchCli({
      argv: ["node", "cli", "doctor", "--json"],
      ...doctorDeps(denyingPdp, FULL_ENV),
      stdout: o.write,
    });
    assert.equal(code, 0);
    const report = JSON.parse(o.out.join(""));
    assert.equal(report.command, "doctor");
    assert.ok(report.checks.some((c: { name: string }) => c.name === "classifier-smoke"));
    assert.ok(report.checks.some((c: { name: string; status: string }) => c.name === "hook-config" && c.status === "pass"));
    assert.ok(report.checks.some((c: { name: string; status: string }) => c.name === "pdp-enforcing" && c.status === "pass"));
  });

  /**
   * PKA-214. The reported defect, as a test.
   *
   * `doctor` is the command an operator runs to answer "is my authorization
   * working?". Against a permit-everything stub it answered YES — ok:true, and
   * `service-reachable=pass` on top, because reachability was the only thing it
   * ever checked. The stub is trivially built (any HTTP server returning a
   * well-formed permit), so this was not a theoretical hole.
   */
  it("doctor FAILS against a permit-everything stub PDP (PKA-214)", async () => {
    const o = cap();
    const code = await dispatchCli({
      argv: ["node", "cli", "doctor", "--json"],
      ...doctorDeps(permitEverythingPdp, FULL_ENV),
      stdout: o.write,
    });
    assert.equal(code, 1, "a PDP that permits what must be denied must not exit 0");
    const report = JSON.parse(o.out.join(""));
    assert.equal(report.ok, false);
    const check = report.checks.find((c: { name: string }) => c.name === "pdp-enforcing");
    assert.equal(check.status, "fail");
    assert.match(check.detail, /PERMITTED/);
  });

  it("doctor FAILS against a dead endpoint (PKA-214)", async () => {
    const o = cap();
    const dead = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    const code = await dispatchCli({
      argv: ["node", "cli", "doctor", "--json"],
      ...doctorDeps(dead, FULL_ENV),
      stdout: o.write,
    });
    assert.equal(code, 1);
    const report = JSON.parse(o.out.join(""));
    assert.equal(report.checks.find((c: { name: string }) => c.name === "pdp-enforcing").status, "fail");
  });

  // A wrong key is a 401. That is NOT a denial — it is the absence of a verdict,
  // and counting it as one would let a broken key look healthy.
  it("doctor FAILS on a 401 rather than counting it as a denial (PKA-214)", async () => {
    const o = cap();
    const unauthorized = (async (_url, init) =>
      init?.method === "POST" ? new Response("", { status: 401 }) : new Response("", { status: 200 })) as typeof fetch;
    const code = await dispatchCli({
      argv: ["node", "cli", "doctor", "--json"],
      ...doctorDeps(unauthorized, FULL_ENV),
      stdout: o.write,
    });
    assert.equal(code, 1);
    const check = pdpCheck(o);
    assert.equal(check.status, "fail");
    assert.match(check.detail, /service_unavailable/);
  });

  // A revoked/expired grant denies EVERYTHING, so it would satisfy a naive
  // "was it denied?" probe while authorizing nothing at all.
  it("doctor FAILS on a revoked grant rather than reading it as enforcement (PKA-214)", async () => {
    const o = cap();
    const revoked = (async (_url, init) =>
      init?.method === "POST"
        ? new Response(JSON.stringify({ error: "grant_revoked" }), { status: 403 })
        : new Response("", { status: 200 })) as typeof fetch;
    const code = await dispatchCli({
      argv: ["node", "cli", "doctor", "--json"],
      ...doctorDeps(revoked, FULL_ENV),
      stdout: o.write,
    });
    assert.equal(code, 1);
    const check = pdpCheck(o);
    assert.equal(check.status, "fail");
    assert.match(check.detail, /grant_revoked/);
  });

  it("doctor FAILS when the endpoint is set but the key/grant are not (PKA-214)", async () => {
    const o = cap();
    const code = await dispatchCli({
      argv: ["node", "cli", "doctor", "--json"],
      ...doctorDeps(denyingPdp, { VINCTOR_ENDPOINT: "http://127.0.0.1:9/" }),
      stdout: o.write,
    });
    assert.equal(code, 1);
    const check = pdpCheck(o);
    assert.equal(check.status, "fail");
    assert.match(check.detail, /VINCTOR_AGENT_KEY/);
  });

  /**
   * The install-only run. It used to exit 0 — the one command an operator runs
   * to check enforcement said "no blocking problems" while nothing was being
   * authorized at all. A fresh install is exactly when that question gets asked.
   */
  it("doctor FAILS when no endpoint is configured", async () => {
    const o = cap();
    const code = await dispatchCli({
      argv: ["node", "cli", "doctor", "--json"],
      ...doctorDeps(denyingPdp, {}),
      stdout: o.write,
    });
    assert.equal(code, 1);
    const report = JSON.parse(o.out.join(""));
    assert.equal(report.ok, false);
    assert.equal(report.outcome, "not_configured");
    assert.equal(pdpCheck(o).status, "fail");
  });

  // Red, but red for the reason it actually is — and the text surface is where
  // an operator reads that, so it is asserted on the text and not just the JSON.
  it("doctor's unconfigured text says not-configured and gives the next command", async () => {
    const o = cap();
    await dispatchCli({
      argv: ["node", "cli", "doctor"],
      ...doctorDeps(denyingPdp, {}),
      stdout: o.write,
    });
    const text = o.out.join("");
    assert.match(text, /Result: ✗ not configured/);
    assert.match(text, /nothing is being authorized yet/);
    assert.match(text, /Next: run `vinctor local start/);
    assert.doesNotMatch(text, /blocking problem/);
  });

  /**
   * The case that proves the distinction is worth anything: a configured
   * install whose service is down is ALSO red, and must not be filed under "you
   * have not set it up yet" — the operator has, and something is wrong.
   */
  it("doctor's dead-endpoint text does NOT read as unconfigured", async () => {
    const o = cap();
    const dead = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    const code = await dispatchCli({
      argv: ["node", "cli", "doctor"],
      ...doctorDeps(dead, FULL_ENV),
      stdout: o.write,
    });
    assert.equal(code, 1);
    const text = o.out.join("");
    assert.match(text, /Result: ✗ blocking problem\(s\) above\./);
    assert.doesNotMatch(text, /not configured/);
    assert.doesNotMatch(text, /vinctor local start/);
  });

  function pdpCheck(o: ReturnType<typeof cap>): { name: string; status: string; detail: string } {
    return JSON.parse(o.out.join("")).checks.find((c: { name: string }) => c.name === "pdp-enforcing");
  }

  // Fully configured and healthy apart from Node, so the exit 1 is attributable
  // to node-version alone — an unset endpoint now fails too, and this test would
  // otherwise pass without ever exercising the check it is named for.
  it("doctor exit 1 when a check fails (node too old)", async () => {
    const o = cap();
    const code = await dispatchCli({
      argv: ["node", "cli", "doctor"],
      ...doctorDeps(denyingPdp, FULL_ENV),
      stdout: o.write,
      binPath: "/x/vinctor-claude-hook",
      nodeVersion: "v18.0.0",
    });
    assert.equal(code, 1);
    assert.match(o.out.join(""), /node-version/);
    assert.match(o.out.join(""), /Result: ✗ blocking problem\(s\) above\./);
  });
});
