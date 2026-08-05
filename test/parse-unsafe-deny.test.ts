import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { handleEvent } from "../src/hook.js";
import { resolve } from "../src/mapping.js";
import { parseEvent } from "../src/parser.js";
import { DENY_TEMPLATES } from "../src/output.js";
import type { EnforceEnv } from "../src/enforce-client.js";
import type { HookConfig } from "../src/types.js";

/**
 * PKA-148 review finding (HIGH) — a KNOWN tool whose arguments cannot be safely
 * interpreted must be a HARD DENY, not the generic `ask`.
 *
 * PKA-148 made `read_multiple_files` decline the whole call when any member of
 * `paths` fails to normalize — charging the expressible subset would authorize a
 * call that still reads the inexpressible path. But the refusal was returned as
 * a plain `Unmapped`, which `hook.ts` turns into `ask`. Under
 * `--dangerously-skip-permissions` an `ask` is auto-approved, so the call ran
 * with NO authorization at all: exactly the fail-open PKA-128 exists to close,
 * reintroduced through a different door.
 *
 * `Unmapped` must keep meaning "I do not recognize this tool — defer to the
 * user" (the documented compatibility escape hatch). A recognized tool that
 * cannot be interpreted is a different thing and now says so: `ParseUnsafe`,
 * enforced as a deny with the pre-existing `parse_unsafe` deny code, which is
 * distinct from `malformed_payload` so an operator can tell the two apart.
 *
 * Every credential-shaped path here is a DECOY STRING: classified, never opened.
 */

const ENV = {
  VINCTOR_ENDPOINT: "http://vinctor.test/",
  VINCTOR_AGENT_KEY: "aak_test",
  VINCTOR_GRANT_REF: "grt_test",
} satisfies EnforceEnv;

const EMPTY_CONFIG: HookConfig = { version: 1, rules: [] };

/** The canonical repro: an unnormalizable member in the MIDDLE of the list. */
const UNSAFE_PATHS = ["/repo/a.txt", "//", "/home/u/.env"];

const readEvent = (paths: unknown) => ({
  hook_event_name: "PreToolUse",
  tool_name: "mcp__filesystem__read_multiple_files",
  tool_input: { paths },
});

type Pair = { action: string; resource: string };

/**
 * A stub service that separates the two endpoints, so a test can assert that
 * NOTHING was charged while the blocked-call observation still went out.
 */
function service(opts: { observeFails?: boolean } = {}) {
  const enforced: Pair[] = [];
  const observed: unknown[] = [];
  const fetchFn: typeof fetch = async (url, init) => {
    const body = JSON.parse(String(init!.body)) as Record<string, unknown>;
    if (String(url).includes("/v1/enforce")) {
      enforced.push({ action: String(body.action), resource: String(body.resource) });
      return new Response(JSON.stringify({ decision: "permit", audit_event_id: "evt" }), { status: 200 });
    }
    observed.push(body);
    if (opts.observeFails) return new Response("nope", { status: 503 });
    return new Response(JSON.stringify({ status: "recorded", audit_event_id: "evt" }), { status: 200 });
  };
  return { fetchFn, enforced, observed };
}

describe("a known tool that cannot be safely interpreted is a hard deny (PKA-148 review)", () => {
  it("1. resolve() reports ParseUnsafe, distinct from Unmapped", () => {
    assert.deepEqual(resolve(parseEvent(readEvent(UNSAFE_PATHS)), EMPTY_CONFIG), { kind: "ParseUnsafe" });
  });

  it("1b. the enforce path denies with the parse_unsafe code", async () => {
    const { fetchFn } = service();
    const out = await handleEvent(readEvent(UNSAFE_PATHS), { env: ENV, fetchFn, configPath: "__missing__" });
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
    assert.equal(out.hookSpecificOutput.permissionDecisionReason, DENY_TEMPLATES.parse_unsafe);
  });

  it("2. NO pair reaches /v1/enforce — not even the expressible subset", async () => {
    const { fetchFn, enforced } = service();
    await handleEvent(readEvent(UNSAFE_PATHS), { env: ENV, fetchFn, configPath: "__missing__" });
    assert.deepEqual(enforced, []);
  });

  it("3. an audit-endpoint failure does not turn the deny into allow/ask", async () => {
    const { fetchFn, enforced } = service({ observeFails: true });
    const messages: string[] = [];
    const out = await handleEvent(readEvent(UNSAFE_PATHS), {
      env: ENV,
      fetchFn,
      configPath: "__missing__",
      stderr: (m) => messages.push(m),
    });
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
    assert.deepEqual(enforced, []);
  });

  it("3b. the blocked call is still audited, best-effort", async () => {
    const { fetchFn, observed } = service();
    await handleEvent(readEvent(UNSAFE_PATHS), { env: ENV, fetchFn, configPath: "__missing__" });
    assert.equal(observed.length, 1, "the refusal must reach the audit log");
  });

  it("3c. the deny reason leaks neither the path nor the credential kind", async () => {
    const { fetchFn } = service();
    const out = await handleEvent(readEvent(UNSAFE_PATHS), { env: ENV, fetchFn, configPath: "__missing__" });
    const reason = out.hookSpecificOutput.permissionDecisionReason ?? "";
    for (const secret of ["/home/u/.env", ".env", "/repo/a.txt", "secret/"]) {
      assert.ok(!reason.includes(secret), `deny reason leaked ${JSON.stringify(secret)}`);
    }
  });

  it("4. a genuinely UNKNOWN tool keeps the documented ask (compat escape hatch)", async () => {
    const { fetchFn, enforced } = service();
    const out = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "mcp__postgres__query", tool_input: { sql: "SELECT 1" } },
      { env: ENV, fetchFn, configPath: "__missing__" },
    );
    assert.equal(out.hookSpecificOutput.permissionDecision, "ask");
    assert.deepEqual(enforced, []);
    // ...and an unknown tool on a RECOGNIZED server likewise stays `ask`.
    const out2 = await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "mcp__filesystem__unknown_tool", tool_input: { path: "/a" } },
      { env: ENV, fetchFn, configPath: "__missing__" },
    );
    assert.equal(out2.hookSpecificOutput.permissionDecision, "ask");
  });

  it("5. an all-valid list with every grant present still allows", async () => {
    const permitted = ["read fs/repo/a.txt", "read secret/env"];
    const enforced: Pair[] = [];
    const fetchFn: typeof fetch = async (url, init) => {
      const b = JSON.parse(String(init!.body)) as Pair;
      if (!String(url).includes("/v1/enforce")) {
        return new Response(JSON.stringify({ status: "recorded" }), { status: 200 });
      }
      enforced.push(b);
      return permitted.includes(`${b.action} ${b.resource}`)
        ? new Response(JSON.stringify({ decision: "permit", audit_event_id: "e" }), { status: 200 })
        : new Response(JSON.stringify({ error: "action_denied" }), { status: 403 });
    };
    const out = await handleEvent(readEvent(["/repo/a.txt", "/home/u/.env"]), {
      env: ENV,
      fetchFn,
      configPath: "__missing__",
    });
    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.equal(enforced.length, 2);
  });

  it("6. an all-valid list missing ONE grant is a PDP deny, not parse_unsafe", async () => {
    const fetchFn: typeof fetch = async (url, init) => {
      const b = JSON.parse(String(init!.body)) as Pair;
      if (!String(url).includes("/v1/enforce")) {
        return new Response(JSON.stringify({ status: "recorded" }), { status: 200 });
      }
      return b.resource === "fs/repo/a.txt"
        ? new Response(JSON.stringify({ decision: "permit", audit_event_id: "e" }), { status: 200 })
        : new Response(JSON.stringify({ error: "action_denied" }), { status: 403 });
    };
    const out = await handleEvent(readEvent(["/repo/a.txt", "/home/u/.env"]), {
      env: ENV,
      fetchFn,
      configPath: "__missing__",
    });
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
    assert.equal(out.hookSpecificOutput.permissionDecisionReason, DENY_TEMPLATES.action_denied);
  });

  it("7. degenerate argument shapes are classified deliberately, never charged", async () => {
    // Empty / non-string / NUL / normalizes-to-nothing. Whatever each maps to,
    // the invariant is the same: no pair is ever charged for them.
    //
    // `["."]` and `["../x"]` were deliberately NOT in this list: the hook used
    // to pass `.`/`..` through verbatim (to `fs/.`, `fs/../x`), a contract the
    // sibling adapters disagreed with, and asserting it here would have widened
    // that change's scope. PKA-157 settled it — both are refusals now, so they
    // join the list and this suite's invariant covers them too.
    for (const paths of [[], [42], ["/a", null], ["/a\0b"], ["//"], ["/"], [""], ["."], ["../x"], "not-an-array"]) {
      const { fetchFn, enforced } = service();
      const out = await handleEvent(readEvent(paths), { env: ENV, fetchFn, configPath: "__missing__" });
      const decision = out.hookSpecificOutput.permissionDecision;
      assert.ok(
        decision === "deny" || decision === "ask",
        `${JSON.stringify(paths)}: expected a refusal, got ${decision}`,
      );
      assert.deepEqual(enforced, [], `${JSON.stringify(paths)}: charged a pair for a call it refused`);
    }
  });

  it("7b. a path list whose members all normalize away is ParseUnsafe, not a mapping", () => {
    assert.deepEqual(resolve(parseEvent(readEvent(["//", "/"])), EMPTY_CONFIG), { kind: "ParseUnsafe" });
  });

  it("8. an operator rule renaming the tool cannot downgrade the refusal", async () => {
    // The PKA-145 lesson: operator config runs BEFORE the classifier, so a rule
    // naming a known multi-path tool used to hand back a single-pair Mapped and
    // erase the safety refusal entirely.
    const cfg: HookConfig = {
      version: 1,
      rules: [
        {
          tool: "mcp__filesystem__read_multiple_files",
          matchType: "exact",
          pattern: "mcp__filesystem__read_multiple_files",
          action: "read",
          resource: "fs/workspace",
        },
      ],
    };
    assert.deepEqual(resolve(parseEvent(readEvent(UNSAFE_PATHS)), cfg), { kind: "ParseUnsafe" });
  });
});
