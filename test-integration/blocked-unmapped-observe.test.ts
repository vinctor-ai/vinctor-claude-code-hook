// PKA-107: an unmapped tool call is BLOCKED (ask) and that denial has to reach
// the central audit log, or operators never learn which mapping gaps are
// costing them.
//
// This suite drives the REAL entrypoint — `node dist/src/cli.js` as a child
// process, stdin to stdout, ending in the same `process.exit(code)` a Claude
// Code install runs. That matters: the observation used to be fire-and-forget
// (`void observe(...)`), so `handleEvent` resolved, `dispatchCli` resolved, and
// `process.exit` tore the process down on the next microtask — before the
// in-flight request left the machine. The unit suite only passed because it
// inserted an artificial `setImmediate` tick that production does not have.
// A test that needs that tick is not evidence, so there is none here: the
// child's exit is the only synchronisation point.
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { type AddressInfo } from "node:net";
import { resolve } from "node:path";

const CLI = resolve(process.cwd(), "dist/src/cli.js");

// Classified by no rule and no built-in → Unmapped → ask.
const UNMAPPED_EVENT = JSON.stringify({
  hook_event_name: "PreToolUse",
  tool_name: "Bash",
  tool_input: { command: "git status && rm -rf x" },
});

// Decoy credentials. Never a real key, and the endpoint is always loopback.
const DECOY_AGENT_KEY = "aak_decoy_integration_key";

type Run = { stdout: string; stderr: string; code: number | null };

/** Run the published entrypoint end to end, exactly as Claude Code does. */
function runHook(env: Record<string, string>, stdin: string): Promise<Run> {
  const childEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith("VINCTOR_")) childEnv[k] = v;
  }
  // A path that cannot exist → built-ins only, independent of the dev's tree.
  childEnv.VINCTOR_CLAUDE_CODE_HOOK_CONFIG = "__no_such_config__.json";
  Object.assign(childEnv, env);

  return new Promise<Run>((res, rej) => {
    const child = spawn(process.execPath, [CLI], { env: childEnv, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d: string) => { stdout += d; });
    child.stderr.on("data", (d: string) => { stderr += d; });
    child.on("error", rej);
    child.on("close", (code) => res({ stdout, stderr, code }));
    child.stdin.end(stdin);
  });
}

/** A loopback /v1/observe that records what it was sent. */
function observeServer(): Promise<{ server: Server; endpoint: string; seen: { path: string; body: string }[] }> {
  const seen: { path: string; body: string }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => { body += c; });
    req.on("end", () => {
      seen.push({ path: req.url ?? "", body });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "recorded", audit_event_id: "evt_blocked_unmapped" }));
    });
  });
  return new Promise((done) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      done({ server, endpoint: `http://127.0.0.1:${port}`, seen });
    });
  });
}

/** A loopback port with nothing listening on it (connection refused). */
function deadEndpoint(): Promise<string> {
  return new Promise((done) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => done(`http://127.0.0.1:${port}`));
    });
  });
}

function decisionOf(stdout: string): string {
  const parsed = JSON.parse(stdout) as { hookSpecificOutput: { permissionDecision: string } };
  return parsed.hookSpecificOutput.permissionDecision;
}

describe("blocked-unmapped observation survives the real process exit (PKA-107)", () => {
  it("delivers the observation before the entrypoint exits", async () => {
    const { server, endpoint, seen } = await observeServer();
    try {
      const run = await runHook(
        { VINCTOR_ENDPOINT: endpoint, VINCTOR_AGENT_KEY: DECOY_AGENT_KEY },
        UNMAPPED_EVENT,
      );
      assert.equal(run.code, 0);
      assert.equal(decisionOf(run.stdout), "ask");
      assert.equal(seen.length, 1, `expected exactly one observation, got ${seen.length}`);
      assert.equal(seen[0]!.path, "/v1/observe");
      assert.deepEqual(JSON.parse(seen[0]!.body), {
        classification: "unmapped",
        outcome: "blocked_unmapped",
        tool_name: "Bash",
      });
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it("writes the delivery-failure diagnostic to the real stderr, and still asks", async () => {
    const endpoint = await deadEndpoint();
    const run = await runHook(
      { VINCTOR_ENDPOINT: endpoint, VINCTOR_AGENT_KEY: DECOY_AGENT_KEY },
      UNMAPPED_EVENT,
    );
    assert.equal(run.code, 0);
    assert.equal(decisionOf(run.stdout), "ask");
    assert.match(run.stderr, /blocked-unmapped observation failed/);
  });

  it("says so on stderr when the observation is not attempted at all", async () => {
    // Same audit gap as a failed delivery — the denial never reaches the log —
    // so it gets the same operator-visible diagnostic the observe/simulate
    // paths already emit, instead of an invisible early return.
    const run = await runHook({}, UNMAPPED_EVENT);
    assert.equal(run.code, 0);
    assert.equal(decisionOf(run.stdout), "ask");
    assert.match(
      run.stderr,
      /blocked-unmapped observation not attempted because required configuration is missing/,
    );
  });
});
