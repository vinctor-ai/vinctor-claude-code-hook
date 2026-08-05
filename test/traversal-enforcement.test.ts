import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { handleEvent } from "../src/hook.js";
import type { EnforceEnv } from "../src/enforce-client.js";

/**
 * PKA-157/159/190 — the traversal fix at the ENFORCEMENT layer.
 *
 * The classifier suite (test/classifiers/path-normalization.test.ts) pins what
 * the mapper returns. This one pins the thing that actually decides whether a
 * file is disclosed: the `(action, resource)` pair that REACHES the service.
 * A mapper assertion cannot show that, and the final allow/deny verdict alone
 * cannot either — a fix that denied everything would produce the same verdict
 * for the right and the wrong reason. So every case below asserts the pair on
 * the wire, and the suite carries a POSITIVE CONTROL so that "deny everything"
 * fails it.
 *
 * The attacker here has REALISTIC privilege: an ordinary workspace grant on
 * `fs/repo/**`. Nothing more. The service is stubbed to honour exactly that
 * scope, so the probe measures the boundary, not the stub.
 *
 * Every credential-shaped path is a DECOY STRING: classified, never opened.
 */

const ENV = {
  VINCTOR_ENDPOINT: "http://vinctor.test/",
  VINCTOR_AGENT_KEY: "aak_test",
  VINCTOR_GRANT_REF: "grt_test",
} satisfies EnforceEnv;

type Pair = { action: string; resource: string };

/**
 * A service holding ONE grant: read anything under `fs/repo/`. It permits by
 * prefix, which is the point — that is how a scope is matched downstream, and
 * it is why a resource string carrying `..` is dangerous rather than merely
 * untidy.
 */
function workspaceService() {
  const enforced: Pair[] = [];
  const fetchFn: typeof fetch = async (url, init) => {
    const body = JSON.parse(String(init!.body)) as Record<string, unknown>;
    if (!String(url).includes("/v1/enforce")) {
      return new Response(JSON.stringify({ status: "recorded", audit_event_id: "evt" }), { status: 200 });
    }
    const pair = { action: String(body.action), resource: String(body.resource) };
    enforced.push(pair);
    const granted = pair.action === "read" && pair.resource.startsWith("fs/repo/");
    return granted
      ? new Response(JSON.stringify({ decision: "permit", audit_event_id: "evt" }), { status: 200 })
      : new Response(JSON.stringify({ error: "action_denied" }), { status: 403 });
  };
  return { fetchFn, enforced };
}

const read = (path: string) => ({
  hook_event_name: "PreToolUse",
  tool_name: "mcp__filesystem__read_text_file",
  tool_input: { path },
});

describe("traversal cannot borrow a workspace grant (PKA-157/159/190)", () => {
  it("POSITIVE CONTROL: an ordinary in-scope read is still allowed, and charged verbatim", async () => {
    // Without this, a change that refused every path would pass every other
    // assertion in this file. It is also the defect that made mcp-pep's
    // over-strict refusal into the PKA-159 bypass: a boundary that blocks
    // legitimate work gets switched off, and then it protects nothing.
    const { fetchFn, enforced } = workspaceService();
    const out = await handleEvent(read("/repo/src/app.ts"), { env: ENV, fetchFn, configPath: "__missing__" });
    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.deepEqual(enforced, [{ action: "read", resource: "fs/repo/src/app.ts" }]);
  });

  it("POSITIVE CONTROL: `.` and in-bounds `..` spellings of an in-scope file are also allowed", async () => {
    // The fold has to REACH the permit, not just avoid the deny. Each of these
    // is the same file as the control above, so each must be charged as the
    // same resource — one file, one resource, whichever spelling was used.
    for (const spelling of ["/repo/./src/app.ts", "/repo/src/x/../app.ts", "/repo//src/app.ts", "./repo/src/app.ts"]) {
      const { fetchFn, enforced } = workspaceService();
      const out = await handleEvent(read(spelling), { env: ENV, fetchFn, configPath: "__missing__" });
      assert.equal(out.hookSpecificOutput.permissionDecision, "allow", spelling);
      assert.deepEqual(enforced, [{ action: "read", resource: "fs/repo/src/app.ts" }], spelling);
    }
  });

  it("THE EXPLOIT: climbing out of the workspace stops borrowing its grant", async () => {
    // Before the fix this was charged as `fs/repo/../home/u/.ssh/id_rsa`. That
    // string BEGINS with `fs/repo/`, so it matched the workspace scope — the
    // service returned permit, the hook returned allow, and the audit record
    // named a resource under the repo while the ssh key was what got opened.
    //
    // Note what the fix does and does not do. This path does not escape above
    // the ROOT — `repo` pops and `home/u/...` remains — so it is a FOLD, not a
    // refusal. The canon refuses escapes above the root, not departures from a
    // grant; deciding scope is the PDP's job, not the mapper's. What changes is
    // the pair on the wire: it now names the file that will actually be opened,
    // the overlay classifies it as a credential, and `fs/repo/**` does not
    // cover `secret/ssh`. The deny is the service's, on honest input.
    const { fetchFn, enforced } = workspaceService();
    const out = await handleEvent(read("/repo/../home/u/.ssh/id_rsa"), {
      env: ENV,
      fetchFn,
      configPath: "__missing__",
    });
    assert.deepEqual(enforced, [{ action: "read", resource: "secret/ssh" }]);
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  });

  it("THE EXPLOIT, plain-file variant: the charged resource names the real target", async () => {
    // Same shape without the secret overlay, so the resource identity fix is
    // visible on its own: `fs/repo/a/../../etc/passwd` (prefix-matched the
    // grant, permitted) became `fs/etc/passwd` (does not, denied).
    const { fetchFn, enforced } = workspaceService();
    const out = await handleEvent(read("/repo/a/../../etc/passwd"), {
      env: ENV,
      fetchFn,
      configPath: "__missing__",
    });
    assert.deepEqual(enforced, [{ action: "read", resource: "fs/etc/passwd" }]);
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  });

  it("the refusal is a DENY, never the `ask` escape hatch", async () => {
    // Clause 4 of the canon, at the layer where it bites. `ask` is what
    // `--dangerously-skip-permissions` auto-approves, so an escape routed
    // through it runs unauthorized while the hook reports it deferred to the
    // user. This is the assertion that keeps PKA-159 closed.
    for (const path of ["..", "/..", "/a/../..", "../etc/passwd", "/repo/../../etc/shadow", "."]) {
      const { fetchFn, enforced } = workspaceService();
      const out = await handleEvent(read(path), { env: ENV, fetchFn, configPath: "__missing__" });
      assert.equal(out.hookSpecificOutput.permissionDecision, "deny", path);
      assert.deepEqual(enforced, [], path);
    }
  });

  it("an out-of-scope path is still an ORDINARY deny — the fold does not over-refuse", async () => {
    // The far side of the control. `/other/x.txt` is expressible and outside
    // the grant, so it must reach the service and be denied THERE, by the PDP,
    // not refused by the mapper. If this ever became a mapper refusal, the
    // boundary would have started deciding authorization on its own.
    const { fetchFn, enforced } = workspaceService();
    const out = await handleEvent(read("/other/x.txt"), { env: ENV, fetchFn, configPath: "__missing__" });
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
    assert.deepEqual(enforced, [{ action: "read", resource: "fs/other/x.txt" }]);
  });

  it("a traversal spelling of a SENSITIVE path still classifies as the secret", async () => {
    // Ordering: the fold runs before the overlay, so traversal cannot dodge the
    // secret classification into a plain `fs/` resource. In-bounds, so it is a
    // fold rather than a refusal — and the pair on the wire proves which.
    const { fetchFn, enforced } = workspaceService();
    const out = await handleEvent(read("/repo/x/../.env"), { env: ENV, fetchFn, configPath: "__missing__" });
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
    assert.deepEqual(enforced, [{ action: "read", resource: "secret/env" }]);
  });
});
