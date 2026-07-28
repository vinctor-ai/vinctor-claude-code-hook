import { describe, it, before, after } from "node:test";
import { strict as assert } from "node:assert";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { type AddressInfo } from "node:net";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { handleEvent } from "../src/hook.js";
import { DENY_TEMPLATES } from "../src/output.js";

// Smoke tests that drive the FULL hook path (parse → map → enforce → decide)
// against the shared vinctor-core mock `/v1/enforce` fixture, so this hook is
// verified against the same deterministic contract the Codex/Hermes repos use.
//
// The mock is a black box over HTTP (it only exposes POST /v1/enforce and does
// not echo the request back). So the request-SHAPE assertions the issue also
// asks for — strict 3-key body and X-Vinctor-Boundary-Id forwarding — are
// covered in the second describe block against a tiny in-process capturing
// server, which always runs. The decision/auth/availability contract is covered
// against the real shared mock (skipped if it or python3 is unavailable).

// ----- locate the shared mock (env override, else sibling vinctor-core) -----
const mockPath =
  process.env.VINCTOR_MOCK_SERVICE ??
  resolve(process.cwd(), "../vinctor-core/tools/mock_vinctor_service.py");
const python = process.env.PYTHON ?? "python3";
const haveMock = existsSync(mockPath);

const MOCK_PORT = 8794;
const MOCK_ENDPOINT = `http://127.0.0.1:${MOCK_PORT}`;
// Mock-fixed test credentials (from the vinctor-core mock fixture).
const MOCK_AGENT_KEY = "aak_mock";
const MOCK_GRANT_REF = "grt_mock";

// The hook maps these inputs to these scopes (verified by the unit suite); we
// configure the mock to permit/deny those exact scopes. The mapped probe must
// classify context-free (npm publish resolves its name from the cwd now).
const EVENT_DOCKER_PUSH = {
  hook_event_name: "PreToolUse",
  tool_name: "Bash",
  tool_input: { command: "docker push docker.io/acme/api:1.4.2" },
}; // → deploy:container/docker.io/acme/api
const EVENT_CAT_ENV = {
  hook_event_name: "PreToolUse",
  tool_name: "Bash",
  tool_input: { command: "cat .env" },
}; // → read:secret/env

function decisionOf(out: { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason?: string } }) {
  return out.hookSpecificOutput.permissionDecision;
}
function reasonOf(out: { hookSpecificOutput: { permissionDecisionReason?: string } }) {
  return out.hookSpecificOutput.permissionDecisionReason ?? "";
}

async function waitForPort(endpoint: string, attempts = 50): Promise<void> {
  for (let i = 0; i < attempts; i++) {
    try {
      await fetch(`${endpoint}/v1/enforce`, {
        method: "POST",
        headers: { "X-Agent-Key": MOCK_AGENT_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ grant_ref: MOCK_GRANT_REF, action: "read", resource: "probe/ready" }),
      });
      return; // any HTTP response means the server is up
    } catch {
      await new Promise((r) => setTimeout(r, 60));
    }
  }
  throw new Error(`mock service did not become ready at ${endpoint}`);
}

// Fixed ports: the python mock has no "--port 0 then report the chosen port"
// mechanism, so the test can't use an ephemeral port the way the in-process
// capturing server does. These are uncommon ports; a collision surfaces as a
// "did not become ready" timeout from waitForPort.
const MOCK_DOWN_PORT = 8795;

/**
 * Spawn the python mock on `port` with extra CLI args, and wait until it answers.
 * Self-cleaning: if readiness times out, the spawned child is killed before the
 * error propagates, so a failed start never leaks a process.
 */
async function spawnMock(port: number, extraArgs: string[]): Promise<ChildProcess> {
  const proc = spawn(python, [mockPath, "--port", String(port), ...extraArgs], { stdio: "ignore" });
  try {
    await waitForPort(`http://127.0.0.1:${port}`);
  } catch (e) {
    proc.kill();
    throw e;
  }
  return proc;
}

describe("integration: hook against the shared vinctor-core mock", { skip: !haveMock }, () => {
  let proc: ChildProcess;

  before(async () => {
    // permit deploy:container/docker.io/acme/api; default deny → read:secret/env is denied.
    proc = await spawnMock(MOCK_PORT, ["--default-decision", "deny", "--permit", "deploy:container/docker.io/acme/api"]);
  });

  after(() => {
    proc?.kill();
  });

  const env = {
    VINCTOR_ENDPOINT: MOCK_ENDPOINT,
    VINCTOR_AGENT_KEY: MOCK_AGENT_KEY,
    VINCTOR_GRANT_REF: MOCK_GRANT_REF,
  };
  const deps = (over: Record<string, string | undefined> = {}) => ({
    env: { ...env, ...over },
    fetchFn: fetch,
    configPath: "__missing__",
  });

  it("permit response → allow for a mapped action in the grant", async () => {
    const out = await handleEvent(EVENT_DOCKER_PUSH, deps());
    assert.equal(decisionOf(out), "allow");
  });

  it("deny response → deny:action_denied for a mapped action not in the grant", async () => {
    const out = await handleEvent(EVENT_CAT_ENV, deps());
    assert.equal(decisionOf(out), "deny");
    assert.equal(reasonOf(out), "Denied by Vinctor authorization: action_denied.");
  });

  it("invalid X-Agent-Key → fails closed (mock 401 → service_unavailable)", async () => {
    const out = await handleEvent(EVENT_DOCKER_PUSH, deps({ VINCTOR_AGENT_KEY: "aak_wrong" }));
    assert.equal(decisionOf(out), "deny");
    assert.equal(reasonOf(out), DENY_TEMPLATES.service_unavailable);
  });

  it("missing X-Agent-Key → fails closed before reaching the mock (missing_auth_env)", async () => {
    const out = await handleEvent(EVENT_DOCKER_PUSH, deps({ VINCTOR_AGENT_KEY: undefined }));
    assert.equal(decisionOf(out), "deny");
    assert.equal(reasonOf(out), DENY_TEMPLATES.missing_auth_env);
  });

  it("mock unavailable mode (configured 503) → fails closed (service_unavailable)", async () => {
    const down = await spawnMock(MOCK_DOWN_PORT, ["--status", "503"]);
    try {
      const out = await handleEvent(EVENT_DOCKER_PUSH, deps({ VINCTOR_ENDPOINT: `http://127.0.0.1:${MOCK_DOWN_PORT}` }));
      assert.equal(decisionOf(out), "deny");
      assert.equal(reasonOf(out), DENY_TEMPLATES.service_unavailable);
    } finally {
      down.kill();
    }
  });

  it("unreachable endpoint → fails closed (service_unavailable)", async () => {
    const out = await handleEvent(EVENT_DOCKER_PUSH, deps({ VINCTOR_ENDPOINT: "http://127.0.0.1:1" }));
    assert.equal(decisionOf(out), "deny");
    assert.equal(reasonOf(out), DENY_TEMPLATES.service_unavailable);
  });

  it("unmapped call never reaches the mock (abstains to ask)", async () => {
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls -la" } },
      deps(),
    );
    assert.equal(decisionOf(out), "ask");
  });
});

// ----- request-shape assertions against an in-process capturing server -----
// The black-box mock can't echo the request, so these always-run cases use a
// local server that records exactly what the enforce client sent.
describe("integration: boundary request shape (capturing server)", () => {
  let server: Server;
  let endpoint = "";
  let lastPath = "";
  let lastBody: Record<string, unknown> | null = null;
  let lastHeaders: Headers | null = null;

  before(async () => {
    server = createServer((req, res) => {
      lastPath = req.url ?? "";
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        try {
          lastBody = JSON.parse(raw);
        } catch {
          lastBody = null;
        }
        lastHeaders = new Headers(req.headers as Record<string, string>);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(
          lastPath === "/v1/observe"
            ? { status: "recorded", audit_event_id: "evt_capture" }
            : lastPath === "/v1/simulate"
              ? {
                  status: "simulated",
                  would_decision: "deny",
                  audit_event_id: "evt_capture",
                }
              : { decision: "permit", audit_event_id: "evt_capture" },
        ));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    endpoint = `http://127.0.0.1:${port}`;
  });

  after(() => {
    server.close();
  });

  it("sends exactly { grant_ref, action, resource } — no extra fields", async () => {
    await handleEvent(EVENT_DOCKER_PUSH, {
      env: { VINCTOR_ENDPOINT: endpoint, VINCTOR_AGENT_KEY: MOCK_AGENT_KEY, VINCTOR_GRANT_REF: MOCK_GRANT_REF },
      fetchFn: fetch,
      configPath: "__missing__",
    });
    assert.ok(lastBody);
    assert.deepEqual(Object.keys(lastBody!).sort(), ["action", "grant_ref", "resource"]);
    assert.equal(lastBody!.action, "deploy");
    assert.equal(lastBody!.resource, "container/docker.io/acme/api");
  });

  it("sends X-Agent-Key and forwards X-Vinctor-Boundary-Id when configured", async () => {
    await handleEvent(EVENT_DOCKER_PUSH, {
      env: {
        VINCTOR_ENDPOINT: endpoint,
        VINCTOR_AGENT_KEY: MOCK_AGENT_KEY,
        VINCTOR_GRANT_REF: MOCK_GRANT_REF,
        VINCTOR_BOUNDARY_ID: "bnd_smoke",
      },
      fetchFn: fetch,
      configPath: "__missing__",
    });
    assert.equal(lastHeaders?.get("x-agent-key"), MOCK_AGENT_KEY);
    assert.equal(lastHeaders?.get("x-vinctor-boundary-id"), "bnd_smoke");
  });

  it("omits X-Vinctor-Boundary-Id when not configured", async () => {
    await handleEvent(EVENT_DOCKER_PUSH, {
      env: { VINCTOR_ENDPOINT: endpoint, VINCTOR_AGENT_KEY: MOCK_AGENT_KEY, VINCTOR_GRANT_REF: MOCK_GRANT_REF },
      fetchFn: fetch,
      configPath: "__missing__",
    });
    assert.equal(lastHeaders?.has("x-vinctor-boundary-id"), false);
  });

  it("no grant_ref value leaks into any request header", async () => {
    await handleEvent(EVENT_DOCKER_PUSH, {
      env: { VINCTOR_ENDPOINT: endpoint, VINCTOR_AGENT_KEY: MOCK_AGENT_KEY, VINCTOR_GRANT_REF: "grt_SHOULD_NOT_LEAK" },
      fetchFn: fetch,
      configPath: "__missing__",
    });
    for (const [, value] of lastHeaders!.entries()) {
      assert.doesNotMatch(value, /grt_SHOULD_NOT_LEAK/);
    }
  });

  it("observe mode sends a mapped call without a grant reference", async () => {
    const out = await handleEvent(EVENT_DOCKER_PUSH, {
      env: {
        VINCTOR_ENDPOINT: endpoint,
        VINCTOR_AGENT_KEY: MOCK_AGENT_KEY,
        VINCTOR_ENFORCEMENT_MODE: "observe",
      },
      fetchFn: fetch,
      configPath: "__missing__",
    });

    assert.equal(decisionOf(out), "allow");
    assert.equal(lastPath, "/v1/observe");
    assert.deepEqual(lastBody, {
      classification: "mapped",
      action: "deploy",
      resource: "container/docker.io/acme/api",
    });
    assert.equal(lastHeaders?.has("x-vinctor-grant-ref"), false);
  });

  it("observe mode sends classification only for an unmapped call", async () => {
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls -la" } },
      {
        env: {
          VINCTOR_ENDPOINT: endpoint,
          VINCTOR_AGENT_KEY: MOCK_AGENT_KEY,
          VINCTOR_ENFORCEMENT_MODE: "observe",
        },
        fetchFn: fetch,
        configPath: "__missing__",
      },
    );

    assert.equal(decisionOf(out), "allow");
    assert.deepEqual(lastBody, { classification: "unmapped" });
  });

  it("simulate mode sends the strict enforce shape and allows would-deny", async () => {
    const out = await handleEvent(EVENT_DOCKER_PUSH, {
      env: {
        VINCTOR_ENDPOINT: endpoint,
        VINCTOR_AGENT_KEY: MOCK_AGENT_KEY,
        VINCTOR_GRANT_REF: MOCK_GRANT_REF,
        VINCTOR_ENFORCEMENT_MODE: "simulate",
      },
      fetchFn: fetch,
      configPath: "__missing__",
    });

    assert.equal(decisionOf(out), "allow");
    assert.equal(lastPath, "/v1/simulate");
    assert.deepEqual(lastBody, {
      grant_ref: MOCK_GRANT_REF,
      action: "deploy",
      resource: "container/docker.io/acme/api",
    });
  });
});
