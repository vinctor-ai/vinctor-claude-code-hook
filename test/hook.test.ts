import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { handleEvent } from "../src/hook.js";
import { DENY_TEMPLATES } from "../src/output.js";
import type { EnforceEnv } from "../src/enforce-client.js";

const ENV = {
  VINCTOR_ENDPOINT: "http://vinctor.test/",
  VINCTOR_AGENT_KEY: "aak_test",
  VINCTOR_GRANT_REF: "grt_test",
} satisfies EnforceEnv & { VINCTOR_CLAUDE_CODE_HOOK_CONFIG?: string };

function fetchOK(): typeof fetch {
  return async () => new Response(JSON.stringify({ decision: "permit", audit_event_id: "evt_test" }), { status: 200 });
}
function fetchDeny(): typeof fetch {
  return async () => new Response(JSON.stringify({ decision: "deny" }), { status: 403 });
}
function fetchDown(): typeof fetch {
  return async () => new Response("down", { status: 503 });
}

describe("handleEvent", () => {
  it("Mapped + permit -> allow", async () => {
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "docker push docker.io/acme/api:1.4.2" } },
      { env: ENV, fetchFn: fetchOK(), configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
  });
  it("Mapped + boundary id -> forwards X-Vinctor-Boundary-Id", async () => {
    let headerValue: string | null = null;
    const fakeFetch: typeof fetch = async (_url, init) => {
      const headers = new Headers(init!.headers);
      headerValue = headers.get("x-vinctor-boundary-id");
      return new Response(JSON.stringify({ decision: "permit", audit_event_id: "evt_test" }), { status: 200 });
    };
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "docker push docker.io/acme/api:1.4.2" } },
      { env: { ...ENV, VINCTOR_BOUNDARY_ID: "bnd_claude" }, fetchFn: fakeFetch, configPath: "__missing__" },
    );

    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.equal(headerValue, "bnd_claude");
  });
  it("Mapped + 403 -> deny action_denied", async () => {
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "docker push docker.io/acme/api:1.4.2" } },
      { env: ENV, fetchFn: fetchDeny(), configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
    assert.equal(out.hookSpecificOutput.permissionDecisionReason, "Denied by Vinctor authorization: action_denied.");
  });
  it("Mapped + 503 -> deny service_unavailable", async () => {
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "docker push docker.io/acme/api:1.4.2" } },
      { env: ENV, fetchFn: fetchDown(), configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
    assert.equal(out.hookSpecificOutput.permissionDecisionReason, DENY_TEMPLATES.service_unavailable);
  });
  it("Unmapped without observe credentials -> ask without calling fetch", async () => {
    let fetchCalls = 0;
    const trackingFetch: typeof fetch = async () => {
      fetchCalls += 1;
      return new Response("", { status: 200 });
    };
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls -la" } },
      { env: {}, fetchFn: trackingFetch, configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecision, "ask");
    assert.equal(fetchCalls, 0);
  });
  it("Unmapped -> asks and attempts a blocked_unmapped observation", async () => {
    let body: unknown;
    const trackingFetch: typeof fetch = async (_input, init) => {
      body = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({ status: "recorded", audit_event_id: "evt_unmapped" }),
        { status: 200 },
      );
    };
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "git status && rm -rf x" } },
      { env: ENV, fetchFn: trackingFetch, configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecision, "ask");
    assert.deepEqual(body, {
      classification: "unmapped",
      outcome: "blocked_unmapped",
      tool_name: "Bash",
    });
  });
  it("Unmapped observe failure still returns ask without throwing", async () => {
    const diagnostics: string[] = [];
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls -la" } },
      {
        env: ENV,
        fetchFn: async () => { throw new Error("observe down"); },
        configPath: "__missing__",
        stderr: (message) => diagnostics.push(message),
      },
    );
    // No `setImmediate` tick: PKA-107 made the observation awaited, so by the
    // time handleEvent resolves the diagnostic has already been written. The
    // tick that used to be here does not exist in the real entrypoint, which is
    // why the diagnostic never fired in production.
    assert.equal(out.hookSpecificOutput.permissionDecision, "ask");
    assert.deepEqual(diagnostics, [
      "vinctor-claude-hook: blocked-unmapped observation failed",
    ]);
  });
  it("Unmapped with no observe credentials -> ask plus a not-attempted diagnostic", async () => {
    const diagnostics: string[] = [];
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls -la" } },
      {
        env: {},
        fetchFn: async () => { throw new Error("must not be called"); },
        configPath: "__missing__",
        stderr: (message) => diagnostics.push(message),
      },
    );
    assert.equal(out.hookSpecificOutput.permissionDecision, "ask");
    assert.deepEqual(diagnostics, [
      "vinctor-claude-hook: blocked-unmapped observation not attempted because required configuration is missing",
    ]);
  });
  it("env-override hook config path is routed through protected-file enforcement", async () => {
    let path = "";
    let body: unknown;
    const fakeFetch: typeof fetch = async (input, init) => {
      path = new URL(String(input)).pathname;
      body = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ decision: "deny" }), { status: 403 });
    };
    const out = await handleEvent(
      {
        hook_event_name: "PreToolUse",
        cwd: "/workspace",
        tool_name: "Edit",
        tool_input: { file_path: "config/custom-hook.json" },
      },
      {
        env: {
          ...ENV,
          VINCTOR_CLAUDE_CODE_HOOK_CONFIG: "config/custom-hook.json",
        },
        fetchFn: fakeFetch,
        configPath: ".vinctor/claude-code-hook.json",
      },
    );
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
    assert.equal(path, "/v1/enforce");
    assert.deepEqual(body, { grant_ref: "grt_test", action: "write", resource: "vinctor/hook-config" });
  });
  it("Mapped but missing VINCTOR_ENDPOINT -> deny missing_auth_env", async () => {
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "docker push docker.io/acme/api:1.4.2" } },
      { env: { VINCTOR_AGENT_KEY: "x", VINCTOR_GRANT_REF: "y" }, fetchFn: fetchOK(), configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecisionReason, DENY_TEMPLATES.missing_auth_env);
  });
  it("malformed event -> deny malformed_payload", async () => {
    const out = await handleEvent(
      { hook_event_name: "PreToolUse" } as never,
      { env: ENV, fetchFn: fetchOK(), configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecisionReason, "Denied by Vinctor authorization: malformed_payload.");
  });
  it("Bash command with null byte -> deny parse_unsafe", async () => {
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "a\0b" } },
      { env: ENV, fetchFn: fetchOK(), configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecisionReason, "Denied by Vinctor authorization: parse_unsafe.");
  });
  it("invalid config file -> deny invalid_config", async () => {
    // Reuses Task 5 fixture (invalid-version.json).
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "docker push docker.io/acme/api:1.4.2" } },
      { env: ENV, fetchFn: fetchOK(), configPath: "test/fixtures/configs/invalid-version.json" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecisionReason, "Denied by Vinctor authorization: invalid_config.");
  });
});

describe("handleEvent observe mode", () => {
  const OBSERVE_ENV = { ...ENV, VINCTOR_ENFORCEMENT_MODE: "observe" };

  it("allows and records a mapped call", async () => {
    let path = "";
    let body: unknown;
    const fakeFetch: typeof fetch = async (input, init) => {
      path = new URL(String(input)).pathname;
      body = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({ status: "recorded", audit_event_id: "evt_test" }),
        { status: 200 },
      );
    };

    const out = await handleEvent(
      {
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command: "docker push docker.io/acme/api:1.4.2" },
      },
      { env: OBSERVE_ENV, fetchFn: fakeFetch, configPath: "__missing__" },
    );

    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.equal(path, "/v1/observe");
    assert.deepEqual(body, {
      classification: "mapped",
      action: "deploy",
      resource: "container/docker.io/acme/api",
    });
  });

  it("allows and records an unmapped call without tool input", async () => {
    let body: unknown;
    const fakeFetch: typeof fetch = async (_input, init) => {
      body = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({ status: "recorded", audit_event_id: "evt_test" }),
        { status: 200 },
      );
    };

    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls -la" } },
      { env: OBSERVE_ENV, fetchFn: fakeFetch, configPath: "__missing__" },
    );

    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.deepEqual(body, { classification: "unmapped" });
  });

  it("allows when observation service or auth configuration is unavailable", async () => {
    const diagnostics: string[] = [];
    const unavailable: typeof fetch = async () => new Response("down", { status: 503 });
    const event = {
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: "docker push docker.io/acme/api:1.4.2" },
    };

    const down = await handleEvent(
      event,
      {
        env: OBSERVE_ENV,
        fetchFn: unavailable,
        configPath: "__missing__",
        stderr: (message) => diagnostics.push(message),
      },
    );
    const missing = await handleEvent(
      event,
      {
        env: { VINCTOR_ENFORCEMENT_MODE: "observe" },
        fetchFn: unavailable,
        configPath: "__missing__",
        stderr: (message) => diagnostics.push(message),
      },
    );

    assert.equal(down.hookSpecificOutput.permissionDecision, "allow");
    assert.equal(missing.hookSpecificOutput.permissionDecision, "allow");
    assert.deepEqual(diagnostics, [
      "vinctor-claude-hook: observe delivery failed; tool execution was allowed",
      "vinctor-claude-hook: observe not attempted because required configuration is missing; tool execution was allowed",
    ]);
  });

  it("allows malformed events and invalid config", async () => {
    const bodies: unknown[] = [];
    const recorded: typeof fetch = async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(
        JSON.stringify({ status: "recorded", audit_event_id: "evt_test" }),
        { status: 200 },
      );
    };
    const malformed = await handleEvent(
      { hook_event_name: "PreToolUse" },
      { env: OBSERVE_ENV, fetchFn: recorded, configPath: "__missing__" },
    );
    const invalidConfig = await handleEvent(
      {
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command: "docker push docker.io/acme/api:1.4.2" },
      },
      {
        env: OBSERVE_ENV,
        fetchFn: recorded,
        configPath: "test/fixtures/configs/invalid-version.json",
      },
    );

    assert.equal(malformed.hookSpecificOutput.permissionDecision, "allow");
    assert.equal(invalidConfig.hookSpecificOutput.permissionDecision, "allow");
    assert.deepEqual(bodies, [
      { classification: "unmapped" },
      { classification: "unmapped" },
    ]);
  });
});

describe("handleEvent simulate mode and selective promotion", () => {
  const SIMULATE_ENV = { ...ENV, VINCTOR_ENFORCEMENT_MODE: "simulate" };

  it("allows a mapped call after recording its would-deny result", async () => {
    let path = "";
    let body: unknown;
    const fakeFetch: typeof fetch = async (input, init) => {
      path = new URL(String(input)).pathname;
      body = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({
          status: "simulated",
          would_decision: "deny",
          audit_event_id: "evt_simulated",
        }),
        { status: 200 },
      );
    };

    const out = await handleEvent(
      {
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command: "docker push docker.io/acme/api:1.4.2" },
      },
      { env: SIMULATE_ENV, fetchFn: fakeFetch, configPath: "__missing__" },
    );

    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.equal(path, "/v1/simulate");
    assert.deepEqual(body, {
      grant_ref: "grt_test",
      action: "deploy",
      resource: "container/docker.io/acme/api",
    });
  });

  it("allows when simulation cannot be delivered", async () => {
    const diagnostics: string[] = [];
    const out = await handleEvent(
      {
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command: "docker push docker.io/acme/api:1.4.2" },
      },
      {
        env: SIMULATE_ENV,
        fetchFn: async () => new Response("down", { status: 503 }),
        configPath: "__missing__",
        stderr: (message) => diagnostics.push(message),
      },
    );

    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.deepEqual(diagnostics, [
      "vinctor-claude-hook: simulate delivery failed; tool execution was allowed",
    ]);
  });

  it("records an unmapped call through observe and allows it", async () => {
    let path = "";
    let body: unknown;
    const fakeFetch: typeof fetch = async (input, init) => {
      path = new URL(String(input)).pathname;
      body = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({ status: "recorded", audit_event_id: "evt_observed" }),
        { status: 200 },
      );
    };

    const out = await handleEvent(
      {
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command: "ls -la" },
      },
      { env: SIMULATE_ENV, fetchFn: fakeFetch, configPath: "__missing__" },
    );

    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.equal(path, "/v1/observe");
    assert.deepEqual(body, { classification: "unmapped" });
  });

  it("promotes Bash to enforce while leaving other tools in simulate", async () => {
    const paths: string[] = [];
    const fakeFetch: typeof fetch = async (input) => {
      const path = new URL(String(input)).pathname;
      paths.push(path);
      if (path === "/v1/enforce") {
        return new Response(JSON.stringify({ decision: "deny" }), { status: 403 });
      }
      return new Response(
        JSON.stringify({
          status: "simulated",
          would_decision: "deny",
          audit_event_id: "evt_simulated",
        }),
        { status: 200 },
      );
    };
    const env = {
      ...SIMULATE_ENV,
      VINCTOR_ENFORCE_TOOLS: "Bash",
    };

    const bash = await handleEvent(
      {
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command: "docker push docker.io/acme/api:1.4.2" },
      },
      { env, fetchFn: fakeFetch, configPath: "__missing__" },
    );
    const web = await handleEvent(
      {
        hook_event_name: "PreToolUse",
        tool_name: "WebFetch",
        tool_input: { url: "https://api.example.com/data" },
      },
      { env, fetchFn: fakeFetch, configPath: "__missing__" },
    );

    assert.equal(bash.hookSpecificOutput.permissionDecision, "deny");
    assert.equal(web.hookSpecificOutput.permissionDecision, "allow");
    assert.deepEqual(paths, ["/v1/enforce", "/v1/simulate"]);
  });

  it("observe mode is a kill switch even when Bash is promoted", async () => {
    let path = "";
    const fakeFetch: typeof fetch = async (input) => {
      path = new URL(String(input)).pathname;
      return new Response(
        JSON.stringify({ status: "recorded", audit_event_id: "evt_observed" }),
        { status: 200 },
      );
    };

    const out = await handleEvent(
      {
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command: "docker push docker.io/acme/api:1.4.2" },
      },
      {
        env: {
          ...ENV,
          VINCTOR_ENFORCEMENT_MODE: "observe",
          VINCTOR_ENFORCE_TOOLS: "Bash",
        },
        fetchFn: fakeFetch,
        configPath: "__missing__",
      },
    );

    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.equal(path, "/v1/observe");
  });
});

describe("handleEvent (v0.2.0)", () => {
  it("WebFetch external + permit → allow; body has correct send:net/external/<host>", async () => {
    let body: Record<string, unknown> | null = null;
    const fakeFetch: typeof fetch = async (_u, init) => {
      body = JSON.parse(String(init!.body));
      return new Response(JSON.stringify({ decision: "permit", audit_event_id: "evt_test" }), { status: 200 });
    };
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "WebFetch", tool_input: { url: "https://api.example.com/x?token=abc" } },
      { env: ENV, fetchFn: fakeFetch, configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.deepEqual(body, {
      grant_ref: "grt_test",
      action: "send",
      resource: "net/external/api.example.com",
    });
  });

  it("WebFetch internal → resource is net/internal/<host>", async () => {
    let body: Record<string, unknown> | null = null;
    const fakeFetch: typeof fetch = async (_u, init) => {
      body = JSON.parse(String(init!.body));
      return new Response(JSON.stringify({ decision: "permit", audit_event_id: "evt_test" }), { status: 200 });
    };
    await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "WebFetch", tool_input: { url: "http://127.0.0.1:8080/healthz" } },
      { env: ENV, fetchFn: fakeFetch, configPath: "__missing__" },
    );
    assert.equal((body as unknown as { resource: string }).resource, "net/internal/127.0.0.1");
  });

  it("WebFetch with unparseable URL → deny parse_unsafe", async () => {
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "WebFetch", tool_input: { url: "not a url" } },
      { env: ENV, fetchFn: fetchOK(), configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecisionReason, "Denied by Vinctor authorization: parse_unsafe.");
  });

  it("WebSearch with no rule → ask and records only coarse metadata", async () => {
    let body: unknown;
    const trackingFetch: typeof fetch = async (_input, init) => {
      body = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ status: "recorded", audit_event_id: "evt_websearch" }), { status: 200 });
    };
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "WebSearch", tool_input: { query: "anything" } },
      { env: ENV, fetchFn: trackingFetch, configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecision, "ask");
    assert.deepEqual(body, {
      classification: "unmapped",
      outcome: "blocked_unmapped",
      tool_name: "WebSearch",
    });
  });

  it("MCP with no rule, unknown server → ask and records only coarse metadata", async () => {
    let body: unknown;
    const trackingFetch: typeof fetch = async (_input, init) => {
      body = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ status: "recorded", audit_event_id: "evt_mcp" }), { status: 200 });
    };
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "mcp__postgres__query", tool_input: { sql: "SELECT 1" } },
      { env: ENV, fetchFn: trackingFetch, configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecision, "ask");
    assert.deepEqual(body, {
      classification: "unmapped",
      outcome: "blocked_unmapped",
      tool_name: "mcp__postgres__query",
    });
  });

  it("MCP with matching rule (inputField=path) → enforce called with correct scope", async () => {
    let body: Record<string, unknown> | null = null;
    const fakeFetch: typeof fetch = async (_u, init) => {
      body = JSON.parse(String(init!.body));
      return new Response(JSON.stringify({ decision: "permit", audit_event_id: "evt_test" }), { status: 200 });
    };
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "mcp__filesystem__read_file", tool_input: { path: "/etc/passwd" } },
      { env: ENV, fetchFn: fakeFetch, configPath: "test/fixtures/configs/mcp-rules.json" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.deepEqual(body, {
      grant_ref: "grt_test",
      action: "read",
      resource: "secret/etc",
    });
  });
});
