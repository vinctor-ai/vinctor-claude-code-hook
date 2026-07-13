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
  it("Unmapped -> ask; fetch is NOT called and auth env is NOT inspected", async () => {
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

  it("WebSearch with no rule → ask, fetch not called", async () => {
    let calls = 0;
    const trackingFetch: typeof fetch = async () => {
      calls += 1;
      return new Response("", { status: 200 });
    };
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "WebSearch", tool_input: { query: "anything" } },
      { env: ENV, fetchFn: trackingFetch, configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecision, "ask");
    assert.equal(calls, 0);
  });

  it("MCP with no rule, unknown server → ask, fetch not called", async () => {
    let calls = 0;
    const trackingFetch: typeof fetch = async () => {
      calls += 1;
      return new Response("", { status: 200 });
    };
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "mcp__postgres__query", tool_input: { sql: "SELECT 1" } },
      { env: ENV, fetchFn: trackingFetch, configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecision, "ask");
    assert.equal(calls, 0);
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
