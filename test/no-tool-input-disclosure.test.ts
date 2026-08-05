import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { handleEvent } from "../src/hook.js";

const ENV = {
  VINCTOR_ENDPOINT: "http://vinctor.test/",
  VINCTOR_AGENT_KEY: "aak_test",
  VINCTOR_GRANT_REF: "grt_test",
};

const fetchPermit: typeof fetch = async () =>
  new Response(JSON.stringify({ decision: "permit", audit_event_id: "evt_test" }), { status: 200 });
const fetchDeny: typeof fetch = async () =>
  new Response(JSON.stringify({ decision: "deny" }), { status: 403 });
const fetchDown: typeof fetch = async () => new Response("down", { status: 503 });

// Probe values intentionally placed in tool_input fields. None of these strings
// should ever appear in permissionDecisionReason.
const PROBES = [
  "PROBE_URL_CONTENT_abc123",
  "PROBE_QUERY_CONTENT_def456",
  "PROBE_PATH_CONTENT_ghi789",
  "PROBE_REPO_CONTENT_jkl012",
];

function reasonOf(out: { hookSpecificOutput: { permissionDecisionReason?: string } }): string {
  return out.hookSpecificOutput.permissionDecisionReason ?? "";
}

// Two env shapes for fail-closed paths.
const ENV_FULL = ENV;
const ENV_NO_AUTH = {} as Record<string, string | undefined>;

type Out = { hookSpecificOutput: { permissionDecisionReason?: string; permissionDecision: string } };

// Three fetch outcomes for service paths, plus a no-op for paths that should not hit the wire.
const fetchNever: typeof fetch = async () => {
  throw new Error("fetch should not have been called");
};

// Build the full decision matrix as a flat list of {label, env, fetchFn} the test will run.
const matrix = [
  { label: "permit",                   env: ENV_FULL,    fetchFn: fetchPermit },
  { label: "service_deny",             env: ENV_FULL,    fetchFn: fetchDeny },
  { label: "service_unavailable_5xx",  env: ENV_FULL,    fetchFn: fetchDown },
  { label: "missing_auth_env",         env: ENV_NO_AUTH, fetchFn: fetchNever },
];

describe("invariant: no tool_input content disclosure", () => {
  for (const probe of PROBES) {
    if (!probe.includes("URL")) continue;
    it(`WebFetch URL query — probe never appears in reason across permit/deny/down/missing-auth`, async () => {
      for (const { env, fetchFn } of matrix) {
        const out = (await handleEvent(
          {
            hook_event_name: "PreToolUse",
            tool_name: "WebFetch",
            tool_input: { url: `https://api.example.com/path?token=${probe}` },
          },
          { env, fetchFn, configPath: "__missing__" },
        )) as Out;
        assert.ok(!reasonOf(out).includes(probe), `leaked URL probe in ${out.hookSpecificOutput.permissionDecision}: ${reasonOf(out)}`);
      }
    });
  }

  it("WebFetch host content (host probe) never appears in reason across the decision matrix", async () => {
    const HOST_PROBE = "probe-host-xyz.example.com";
    for (const { env, fetchFn } of matrix) {
      const out = (await handleEvent(
        {
          hook_event_name: "PreToolUse",
          tool_name: "WebFetch",
          tool_input: { url: `https://${HOST_PROBE}/path` },
        },
        { env, fetchFn, configPath: "__missing__" },
      )) as Out;
      assert.ok(!reasonOf(out).includes(HOST_PROBE), `host leaked in ${out.hookSpecificOutput.permissionDecision}: ${reasonOf(out)}`);
    }
  });

  it("WebFetch parse_unsafe deny path with probe-laden bad URL never leaks", async () => {
    const PROBE = "PROBE_BAD_URL_mno345";
    const out = (await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "WebFetch", tool_input: { url: `not a url ${PROBE}` } },
      { env: ENV_FULL, fetchFn: fetchNever, configPath: "__missing__" },
    )) as Out;
    assert.ok(reasonOf(out).includes("parse_unsafe"));
    assert.ok(!reasonOf(out).includes(PROBE));
  });

  it("WebSearch query never appears in reason across the full decision matrix incl. ask", async () => {
    // The "ask" path is exercised by passing no config and no rule; no fetch needed.
    const askMatrix = [
      ...matrix,
      { label: "ask (no rule)", env: ENV_FULL, fetchFn: fetchNever },
    ];
    for (const { env, fetchFn } of askMatrix) {
      const out = (await handleEvent(
        { hook_event_name: "PreToolUse", tool_name: "WebSearch", tool_input: { query: PROBES[1]! } },
        { env, fetchFn, configPath: "__missing__" },
      )) as Out;
      assert.ok(!reasonOf(out).includes(PROBES[1]!), `WebSearch query leaked: ${reasonOf(out)}`);
    }
  });

  it("MCP tool_input field values never appear in reason across the full decision matrix incl. ask", async () => {
    const askMatrix = [
      ...matrix,
      { label: "ask (no rule)", env: ENV_FULL, fetchFn: fetchNever },
    ];
    for (const { env, fetchFn } of askMatrix) {
      const out = (await handleEvent(
        { hook_event_name: "PreToolUse", tool_name: "mcp__filesystem__read_file", tool_input: { path: PROBES[2]! } },
        { env, fetchFn, configPath: "__missing__" },
      )) as Out;
      assert.ok(!reasonOf(out).includes(PROBES[2]!), `MCP path leaked: ${reasonOf(out)}`);
    }
  });

  it("MCP non-inputField tool_input keys never appear in reason", async () => {
    for (const { env, fetchFn } of matrix) {
      const out = (await handleEvent(
        {
          hook_event_name: "PreToolUse",
          tool_name: "mcp__github__create_issue",
          tool_input: { owner: "pkachuc", repo: PROBES[3]!, title: "x", body: "y" },
        },
        { env, fetchFn, configPath: "__missing__" },
      )) as Out;
      assert.ok(!reasonOf(out).includes(PROBES[3]!), `MCP non-inputField leaked: ${reasonOf(out)}`);
    }
  });
});

// Structural guarantee: no fixed template contains a `${...}` interpolation marker.
// This catches a maintainer adding dynamic data to output.ts even if the new code path
// is not exercised by the probe tests above.
describe("invariant: reason templates contain no interpolation markers", () => {
  it("every ASK_REASONS value contains no '${' substring", async () => {
    const { ASK_REASONS } = await import("../src/output.js");
    // PKA-165 added a second ask template. Iterate the record rather than
    // naming one constant, so a third can never be added unchecked.
    for (const v of Object.values(ASK_REASONS)) {
      assert.ok(!v.includes("${"), `template has interpolation: ${v}`);
    }
  });
  it("every DENY_TEMPLATES value contains no '${' substring", async () => {
    const { DENY_TEMPLATES } = await import("../src/output.js");
    for (const v of Object.values(DENY_TEMPLATES)) {
      assert.ok(!(v as string).includes("${"), `template has interpolation: ${v}`);
    }
  });
});
