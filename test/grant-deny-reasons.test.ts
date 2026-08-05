import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { handleEvent } from "../src/hook.js";

// F5: a /v1/enforce 403 carries a machine `error` code (action_denied,
// grant_revoked, grant_expired, grant_not_active, boundary_*) and a free-text
// `reason` that embeds the grant id. The hook must surface the lifecycle codes
// as DISTINCT deny reasons (so an operator can tell "scope miss" from "grant
// revoked/expired/not-active"), while NEVER echoing the free-text reason / grant
// id / audit id, and never passing an arbitrary server code through verbatim.

const ENV = {
  VINCTOR_ENDPOINT: "http://vinctor.test",
  VINCTOR_AGENT_KEY: "aak_x",
  VINCTOR_GRANT_REF: "grt_test",
};
// `docker push` maps to deploy:container/docker.io/acme/api (classifier) → enforce is called.
const EVENT = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "docker push docker.io/acme/api:1.4.2" } };

function fetch403(body: unknown): typeof fetch {
  return (async () => new Response(JSON.stringify(body), { status: 403 })) as typeof fetch;
}
async function reasonFor(body: unknown): Promise<string | undefined> {
  const out = await handleEvent(EVENT, { env: ENV, fetchFn: fetch403(body), configPath: "__missing__" });
  return out.hookSpecificOutput.permissionDecisionReason;
}

describe("F5: 403 deny reasons surface distinctly without disclosure", () => {
  it("grant_revoked → distinct message", async () => {
    assert.equal(await reasonFor({ error: "grant_revoked", reason: "grant grt_x is revoked" }),
      "Denied by Vinctor authorization: grant_revoked.");
  });

  it("grant_expired → distinct message", async () => {
    assert.equal(await reasonFor({ error: "grant_expired", reason: "grant grt_x is expired" }),
      "Denied by Vinctor authorization: grant_expired.");
  });

  it("grant_not_active → distinct message", async () => {
    assert.equal(await reasonFor({ error: "grant_not_active", reason: "grant grt_x is not active" }),
      "Denied by Vinctor authorization: grant_not_active.");
  });

  it("scope miss (action_denied) stays action_denied — distinct from lifecycle", async () => {
    assert.equal(await reasonFor({ error: "action_denied", reason: "scope deploy:container/docker.io/acme/api is not covered by grant grt_x" }),
      "Denied by Vinctor authorization: action_denied.");
  });

  it("boundary_* and other 403 codes fall back to action_denied", async () => {
    assert.equal(await reasonFor({ error: "boundary_write_denied", reason: "boundary bnd_x could not be used" }),
      "Denied by Vinctor authorization: action_denied.");
  });

  it("missing / non-JSON 403 body falls back to action_denied", async () => {
    assert.equal(await reasonFor({ decision: "deny" }), "Denied by Vinctor authorization: action_denied.");
    const out = await handleEvent(EVENT, {
      env: ENV,
      fetchFn: (async () => new Response("not json", { status: 403 })) as typeof fetch,
      configPath: "__missing__",
    });
    assert.equal(out.hookSpecificOutput.permissionDecisionReason, "Denied by Vinctor authorization: action_denied.");
  });

  it("never echoes the free-text reason / grant id / audit id", async () => {
    const out = await handleEvent(EVENT, {
      env: ENV,
      fetchFn: fetch403({
        error: "grant_revoked",
        reason: "grant grt_SECRET_LEAK_123 is revoked",
        grant_id: "grt_SECRET_LEAK_123",
        audit_event_id: "evt_SECRET_456",
      }),
      configPath: "__missing__",
    });
    assert.equal(out.hookSpecificOutput.permissionDecisionReason, "Denied by Vinctor authorization: grant_revoked.");
    assert.doesNotMatch(JSON.stringify(out), /grt_SECRET_LEAK_123/);
    assert.doesNotMatch(JSON.stringify(out), /evt_SECRET_456/);
  });

  it("an arbitrary server error code is never passed through verbatim (closed map)", async () => {
    const weird = "totally_made_up_code_xyz";
    const out = await handleEvent(EVENT, { env: ENV, fetchFn: fetch403({ error: weird }), configPath: "__missing__" });
    assert.equal(out.hookSpecificOutput.permissionDecisionReason, "Denied by Vinctor authorization: action_denied.");
    assert.doesNotMatch(JSON.stringify(out), new RegExp(weird));
  });
});
