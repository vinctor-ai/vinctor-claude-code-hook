import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { handleEvent } from "../src/hook.js";
import type { EnforceEnv } from "../src/enforce-client.js";

/**
 * PKA-145 — end-to-end: a compound operation is authorized on EVERY effect it
 * causes, and partial authorization is a deny.
 *
 * The defect was not in the wire client; it was that only one (action, resource)
 * pair ever reached it. `move_file` sent `write fs/<destination>` and nothing
 * else, so moving `repo/private.txt` to `tmp/allowed.txt` under a
 * destination-write grant — with no read and no delete on the source —
 * exfiltrated a protected file and removed the original. The call was enforced,
 * permitted and audited the whole time.
 *
 * These tests drive the real `handleEvent` against a loopback-free stub fetch and
 * assert on the request bodies actually sent. Every credential-shaped path here
 * is a decoy string: it is classified, never opened.
 */

const ENV = {
  VINCTOR_ENDPOINT: "http://vinctor.test/",
  VINCTOR_AGENT_KEY: "aak_test",
  VINCTOR_GRANT_REF: "grt_test",
} satisfies EnforceEnv;

type Pair = { action: string; resource: string };

/** A stub PDP that permits exactly the pairs a grant covers and 403s the rest. */
function grant(permitted: readonly Pair[]): { fetchFn: typeof fetch; asked: Pair[] } {
  const asked: Pair[] = [];
  const fetchFn: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init!.body)) as Pair;
    asked.push({ action: body.action, resource: body.resource });
    const ok = permitted.some((p) => p.action === body.action && p.resource === body.resource);
    return ok
      ? new Response(JSON.stringify({ decision: "permit", audit_event_id: "evt_test" }), { status: 200 })
      : new Response(JSON.stringify({ error: "action_denied" }), { status: 403 });
  };
  return { fetchFn, asked };
}

const moveEvent = (source: string, destination: string) => ({
  hook_event_name: "PreToolUse",
  tool_name: "mcp__filesystem__move_file",
  tool_input: { source, destination },
});

const SOURCE_READ: Pair = { action: "read", resource: "fs/repo/private.txt" };
const SOURCE_DELETE: Pair = { action: "delete", resource: "fs/repo/private.txt" };
const DEST_WRITE: Pair = { action: "write", resource: "fs/tmp/allowed.txt" };

describe("move_file is authorized on all three effects (PKA-145)", () => {
  it("asks for the destination write, the source read and the source delete", async () => {
    const { fetchFn, asked } = grant([DEST_WRITE, SOURCE_READ, SOURCE_DELETE]);
    const out = await handleEvent(moveEvent("/repo/private.txt", "/tmp/allowed.txt"), {
      env: ENV,
      fetchFn,
      configPath: "__missing__",
    });
    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.deepEqual(
      [...asked].sort((a, b) => `${a.action}${a.resource}`.localeCompare(`${b.action}${b.resource}`)),
      [SOURCE_DELETE, SOURCE_READ, DEST_WRITE].sort((a, b) =>
        `${a.action}${a.resource}`.localeCompare(`${b.action}${b.resource}`),
      ),
    );
    assert.equal(asked.length, 3, "one enforce call per required pair");
  });

  it("THE EXPLOIT: a destination-write grant alone is now a deny", async () => {
    // Before PKA-145 this was an `allow`: the only pair sent was the one the
    // grant covered, and the source was read and deleted anyway.
    const { fetchFn, asked } = grant([DEST_WRITE]);
    const out = await handleEvent(moveEvent("/repo/private.txt", "/tmp/allowed.txt"), {
      env: ENV,
      fetchFn,
      configPath: "__missing__",
    });
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
    assert.equal(
      out.hookSpecificOutput.permissionDecisionReason,
      "Denied by Vinctor authorization: action_denied.",
    );
    assert.ok(asked.length > 1, "the destination write cannot be the only pair asked about");
  });

  it("a grant missing only the source DELETE is still a deny", async () => {
    const { fetchFn } = grant([DEST_WRITE, SOURCE_READ]);
    const out = await handleEvent(moveEvent("/repo/private.txt", "/tmp/allowed.txt"), {
      env: ENV,
      fetchFn,
      configPath: "__missing__",
    });
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  });

  it("a grant missing only the source READ is still a deny", async () => {
    const { fetchFn } = grant([DEST_WRITE, SOURCE_DELETE]);
    const out = await handleEvent(moveEvent("/repo/private.txt", "/tmp/allowed.txt"), {
      env: ENV,
      fetchFn,
      configPath: "__missing__",
    });
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  });

  it("the first denial short-circuits — no further pair is asked about", async () => {
    const { fetchFn, asked } = grant([]);
    await handleEvent(moveEvent("/repo/private.txt", "/tmp/allowed.txt"), {
      env: ENV,
      fetchFn,
      configPath: "__missing__",
    });
    assert.equal(asked.length, 1, "checks stop at the first deny");
  });

  it("a broad grant on the source subtree does not cover the destination write", async () => {
    // Decoy path: `home/u/.env` is a string to classify, not a file to open.
    const { fetchFn } = grant([
      { action: "write", resource: "secret/env" },
      { action: "read", resource: "secret/env" },
      { action: "delete", resource: "secret/env" },
    ]);
    const out = await handleEvent(moveEvent("/home/u/.env", "/tmp/x"), {
      env: ENV,
      fetchFn,
      configPath: "__missing__",
    });
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  });

  it("all four pairs permitted on a secret source → allow", async () => {
    const { fetchFn, asked } = grant([
      { action: "write", resource: "secret/env" },
      { action: "read", resource: "secret/env" },
      { action: "delete", resource: "secret/env" },
      { action: "write", resource: "fs/tmp/x" },
    ]);
    const out = await handleEvent(moveEvent("/home/u/.env", "/tmp/x"), {
      env: ENV,
      fetchFn,
      configPath: "__missing__",
    });
    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.equal(asked.length, 4);
  });
});

const readEvent = (paths: string[]) => ({
  hook_event_name: "PreToolUse",
  tool_name: "mcp__filesystem__read_multiple_files",
  tool_input: { paths },
});

describe("read_multiple_files is authorized on EVERY path (PKA-148)", () => {
  const ORDINARY_READ: Pair = { action: "read", resource: "fs/repo/notes.txt" };
  const ENV_READ: Pair = { action: "read", resource: "secret/env" };
  const SSH_READ: Pair = { action: "read", resource: "secret/ssh" };
  const MIXED = ["/repo/notes.txt", "/home/u/.env", "/home/u/.ssh/id_rsa"];

  it("asks for one read per distinct resource — every member of the list", async () => {
    const { fetchFn, asked } = grant([ORDINARY_READ, ENV_READ, SSH_READ]);
    const out = await handleEvent(readEvent(MIXED), { env: ENV, fetchFn, configPath: "__missing__" });
    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.deepEqual(
      [...asked].sort((a, b) => `${a.action}${a.resource}`.localeCompare(`${b.action}${b.resource}`)),
      [ORDINARY_READ, ENV_READ, SSH_READ].sort((a, b) =>
        `${a.action}${a.resource}`.localeCompare(`${b.action}${b.resource}`),
      ),
    );
    assert.equal(asked.length, 3, "one enforce call per required pair");
  });

  it("THE EXPLOIT: a secret/env grant alone is now a deny", async () => {
    // Before PKA-148 this was an `allow` after ONE enforce call: the first
    // sensitive path was the whole required set, so the ssh key and the
    // ordinary file were read under a grant that never covered them.
    const { fetchFn, asked } = grant([ENV_READ]);
    const out = await handleEvent(readEvent(MIXED), { env: ENV, fetchFn, configPath: "__missing__" });
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
    assert.ok(asked.length >= 1, "the denial must come from the PDP, not from silence");
  });

  it("a grant missing only the ORDINARY member is still a deny", async () => {
    // Both credentials granted, the plain file not: the cheap member is a
    // required effect too, not a free rider on the secrets.
    const { fetchFn } = grant([ENV_READ, SSH_READ]);
    const out = await handleEvent(readEvent(MIXED), { env: ENV, fetchFn, configPath: "__missing__" });
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  });

  it("two credential kinds need two grants", async () => {
    const { fetchFn } = grant([ENV_READ]);
    const out = await handleEvent(readEvent(["/home/u/.env", "/home/u/.aws/credentials"]), {
      env: ENV,
      fetchFn,
      configPath: "__missing__",
    });
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  });

  it("an all-ordinary list is enforced per path, not deferred", async () => {
    const pairs: Pair[] = [
      { action: "read", resource: "fs/repo/a.txt" },
      { action: "read", resource: "fs/docs/readme.md" },
    ];
    const { fetchFn, asked } = grant(pairs);
    const out = await handleEvent(readEvent(["/repo/a.txt", "/docs/readme.md"]), {
      env: ENV,
      fetchFn,
      configPath: "__missing__",
    });
    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.equal(asked.length, 2);
  });

  it("paths folding to the same resource are charged once", async () => {
    const { fetchFn, asked } = grant([ENV_READ]);
    const out = await handleEvent(readEvent(["/home/u/.env", "/home/u2/.env"]), {
      env: ENV,
      fetchFn,
      configPath: "__missing__",
    });
    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.deepEqual(asked, [ENV_READ]);
  });

  it("an inexpressible member voids the whole call — no pair reaches /v1/enforce", async () => {
    // `//` normalizes to nothing. Charging the expressible subset would
    // authorize a call that still reads the inexpressible path, and skipping
    // the member (the pre-PKA-148 behavior) charged secret/env alone. The one
    // permitted outbound request is the blocked-unmapped OBSERVATION (PKA-107)
    // — an audit record, not an authorization.
    //
    // PKA-148 review: the verdict is a hard `deny`, not `ask`. `ask` is
    // auto-approved under --dangerously-skip-permissions, so deferring a
    // refusal for a tool we DO recognize was a fail-open. See
    // test/parse-unsafe-deny.test.ts for the full contract.
    const enforced: string[] = [];
    let observed = 0;
    const fetchFn: typeof fetch = async (url, init) => {
      if (String(url).includes("/enforce")) {
        const body = JSON.parse(String(init!.body)) as Pair;
        enforced.push(`${body.action} ${body.resource}`);
        return new Response(JSON.stringify({ decision: "permit", audit_event_id: "evt_test" }), { status: 200 });
      }
      observed += 1;
      return new Response(JSON.stringify({ status: "recorded", audit_event_id: "evt_test" }), { status: 200 });
    };
    const out = await handleEvent(readEvent(["/repo/a.txt", "//", "/home/u/.env"]), {
      env: ENV,
      fetchFn,
      configPath: "__missing__",
    });
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
    assert.deepEqual(enforced, [], "no pair may be charged for a set that cannot be completed");
    assert.equal(observed, 1, "the refusal is still audited as blocked-unmapped");
  });
});

const forkEvent = (extra: Record<string, unknown>) => ({
  hook_event_name: "PreToolUse",
  tool_name: "mcp__github__fork_repository",
  tool_input: { owner: "acme", repo: "api", ...extra },
});

describe("fork_repository is authorized on all three effects (PKA-149)", () => {
  const SRC_FORK: Pair = { action: "write", resource: "github/acme/api/fork" };
  const SRC_READ: Pair = { action: "read", resource: "github/acme/api/contents" };
  const DEST_WRITE: Pair = { action: "write", resource: "github/myorg/_/repo" };

  it("asks for the source fork, the source read, and the destination namespace write", async () => {
    const { fetchFn, asked } = grant([SRC_FORK, SRC_READ, DEST_WRITE]);
    const out = await handleEvent(forkEvent({ organization: "myorg" }), {
      env: ENV,
      fetchFn,
      configPath: "__missing__",
    });
    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.deepEqual(
      [...asked].sort((a, b) => `${a.action}${a.resource}`.localeCompare(`${b.action}${b.resource}`)),
      [SRC_FORK, SRC_READ, DEST_WRITE].sort((a, b) =>
        `${a.action}${a.resource}`.localeCompare(`${b.action}${b.resource}`),
      ),
    );
    assert.equal(asked.length, 3);
  });

  it("THE EXPLOIT: a fork grant on the source alone can no longer fork into an unauthorized org", async () => {
    // Before PKA-149 this was an allow after ONE enforce call: only the source
    // fork pair was sent, and a repository — with a copy of acme/api's contents —
    // was created inside myorg, which the grant never covered.
    const { fetchFn, asked } = grant([SRC_FORK]);
    const out = await handleEvent(forkEvent({ organization: "myorg" }), {
      env: ENV,
      fetchFn,
      configPath: "__missing__",
    });
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
    assert.ok(asked.length > 1, "more than the source fork pair must be asked about");
  });

  it("the destination-org write is the gate: source fully granted, destination not → deny", async () => {
    // Everything on acme/api granted; only the myorg namespace withheld. This is
    // the precise bug — a fork into an org the operator never authorized.
    const { fetchFn, asked } = grant([SRC_FORK, SRC_READ]);
    const out = await handleEvent(forkEvent({ organization: "myorg" }), {
      env: ENV,
      fetchFn,
      configPath: "__missing__",
    });
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
    assert.ok(asked.some((p) => p.resource === "github/myorg/_/repo"), "the destination write is asked and denied");
  });

  it("a grant missing only the source READ is still a deny", async () => {
    const { fetchFn } = grant([SRC_FORK, DEST_WRITE]);
    const out = await handleEvent(forkEvent({ organization: "myorg" }), {
      env: ENV,
      fetchFn,
      configPath: "__missing__",
    });
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  });

  it("a no-org fork still requires the unscoped github/_/_/repo namespace write", async () => {
    const { fetchFn } = grant([SRC_FORK, SRC_READ]); // no github/_/_/repo
    const out = await handleEvent(forkEvent({}), { env: ENV, fetchFn, configPath: "__missing__" });
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  });
});

describe("single-effect operations still make exactly one enforce call", () => {
  it("write_file asks once, and a write grant is enough", async () => {
    const { fetchFn, asked } = grant([{ action: "write", resource: "fs/p/a.txt" }]);
    const out = await handleEvent(
      {
        hook_event_name: "PreToolUse",
        tool_name: "mcp__filesystem__write_file",
        tool_input: { path: "/p/a.txt", content: "x" },
      },
      { env: ENV, fetchFn, configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.deepEqual(asked, [{ action: "write", resource: "fs/p/a.txt" }]);
  });

  it("a Bash call is unaffected", async () => {
    const { fetchFn, asked } = grant([{ action: "deploy", resource: "container/docker.io/acme/api" }]);
    const out = await handleEvent(
      {
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command: "docker push docker.io/acme/api:1.4.2" },
      },
      { env: ENV, fetchFn, configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.equal(asked.length, 1);
  });
});
