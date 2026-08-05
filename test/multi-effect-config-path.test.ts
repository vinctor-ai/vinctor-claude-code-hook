import { describe, it, after, before } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleEvent } from "../src/hook.js";
import { resolve } from "../src/mapping.js";
import { parseEvent } from "../src/parser.js";
import { runExplain } from "../src/commands/explain.js";
import type { EnforceEnv } from "../src/enforce-client.js";
import type { HookConfig } from "../src/types.js";

/**
 * PKA-145 follow-up — the operator-config path used to collapse the required set.
 *
 * `resolve()` step 1 (operator config) runs BEFORE the MCP classifier and
 * returned a `Mapped` with no `alsoRequires`. The classifier that builds
 * move_file's three-effect set was never reached, so `hook.ts` looped over one
 * element and the ORIGINAL exploit came back verbatim: with a rule naming the
 * tool, a grant holding only the rule's pair moved a protected file with no read
 * and no delete on the source.
 *
 * The rule now: an operator rule may RENAME what a call is charged against — it
 * replaces the classifier's primary pair — but it cannot turn a three-effect
 * operation into a one-effect one. The classifier's additional effects are
 * unioned in and every one is enforced. This is the same shape
 * `resolveApplyPatch` already had: config applies where it matched, and the
 * other effects still contribute their own checks.
 *
 * Every credential-shaped path below is a DECOY STRING: classified, never opened.
 */

const ENV = {
  VINCTOR_ENDPOINT: "http://vinctor.test/",
  VINCTOR_AGENT_KEY: "aak_test",
  VINCTOR_GRANT_REF: "grt_test",
} satisfies EnforceEnv;

type Pair = { action: string; resource: string };

const cmp = (a: Pair, b: Pair): number =>
  `${a.action} ${a.resource}`.localeCompare(`${b.action} ${b.resource}`);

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

// The documented tool-name rule form (docs/configuration.md).
const TOOL_NAME_RULE: HookConfig = {
  version: 1,
  rules: [
    {
      tool: "mcp__filesystem__move_file",
      matchType: "exact",
      pattern: "mcp__filesystem__move_file",
      action: "write",
      resource: "fs/workspace",
    },
  ],
};

// The inputField form, matching on the SOURCE path.
const INPUT_FIELD_RULE: HookConfig = {
  version: 1,
  rules: [
    {
      tool: "mcp__filesystem__move_file",
      matchType: "glob",
      pattern: "**/repo/**",
      inputField: "source",
      action: "write",
      resource: "fs/workspace",
    },
  ],
};

// handleEvent loads config from disk, so the rule is materialized in a scratch
// directory. Only the hook's own JSON config is ever written; no path named by a
// vector is created, opened or read.
let scratch: string;
let toolNameRulePath: string;

before(() => {
  scratch = mkdtempSync(join(tmpdir(), "vinctor-pka145-cfg-"));
  toolNameRulePath = join(scratch, "tool-name-rule.json");
  writeFileSync(toolNameRulePath, JSON.stringify(TOOL_NAME_RULE));
});

after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const moveEvent = (source: string, destination: string) => ({
  hook_event_name: "PreToolUse" as const,
  tool_name: "mcp__filesystem__move_file",
  tool_input: { source, destination },
});

const requiredSet = (r: ReturnType<typeof resolve>): string[] => {
  assert.equal(r.kind, "Mapped");
  if (r.kind !== "Mapped") throw new Error("unreachable");
  return [{ action: r.action, resource: r.resource }, ...(r.alsoRequires ?? [])]
    .map((p) => `${p.action} ${p.resource}`)
    .sort();
};

describe("operator config cannot collapse a multi-effect operation (PKA-145)", () => {
  it("a tool-name rule keeps the source read and the source delete", () => {
    const r = resolve(parseEvent(moveEvent("/repo/private.txt", "/tmp/allowed.txt")), TOOL_NAME_RULE);
    assert.deepEqual(requiredSet(r), [
      "delete fs/repo/private.txt",
      "read fs/repo/private.txt",
      "write fs/tmp/allowed.txt", // the classifier's own primary, NOT subtracted by the rename
      "write fs/workspace",
    ]);
    // config still wins the PRIMARY pair — the operator's rename is honoured
    if (r.kind === "Mapped") {
      assert.equal(r.source, "config");
      assert.equal(r.action, "write");
      assert.equal(r.resource, "fs/workspace");
    }
  });

  it("an inputField rule matching the source behaves the same", () => {
    assert.deepEqual(
      requiredSet(resolve(parseEvent(moveEvent("/repo/private.txt", "/tmp/allowed.txt")), INPUT_FIELD_RULE)),
      ["delete fs/repo/private.txt", "read fs/repo/private.txt", "write fs/tmp/allowed.txt", "write fs/workspace"],
    );
  });

  it("a sensitive source is still read and deleted under an operator rule", () => {
    // A rule ADDS its charge; it never subtracts. Both the classifier's own
    // primary (the secret write) and the destination write survive alongside the
    // rule's pair.
    assert.deepEqual(
      requiredSet(resolve(parseEvent(moveEvent("/home/u/.ssh/id_rsa", "/tmp/k")), TOOL_NAME_RULE)),
      ["delete secret/ssh", "read secret/ssh", "write fs/tmp/k", "write fs/workspace", "write secret/ssh"],
    );
    assert.deepEqual(
      requiredSet(resolve(parseEvent(moveEvent("/home/u/.env", "/tmp/e")), TOOL_NAME_RULE)),
      ["delete secret/env", "read secret/env", "write fs/tmp/e", "write fs/workspace", "write secret/env"],
    );
  });

  it("a single-effect tool under an operator rule gains nothing", () => {
    const cfg: HookConfig = {
      version: 1,
      rules: [
        {
          tool: "mcp__filesystem__read_text_file",
          matchType: "exact",
          pattern: "mcp__filesystem__read_text_file",
          action: "read",
          resource: "fs/workspace",
        },
      ],
    };
    const r = resolve(
      parseEvent({
        hook_event_name: "PreToolUse",
        tool_name: "mcp__filesystem__read_text_file",
        tool_input: { path: "/repo/a.txt" },
      }),
      cfg,
    );
    assert.deepEqual(r, { kind: "Mapped", action: "read", resource: "fs/workspace", source: "config" });
    assert.equal("alsoRequires" in r, false);
  });

  it("a Bash rule is untouched (no classifier requirement set to union)", () => {
    const cfg: HookConfig = {
      version: 1,
      rules: [{ tool: "Bash", matchType: "prefix", pattern: "npm publish", action: "deploy", resource: "pkg/npm/x" }],
    };
    const r = resolve(parseEvent({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm publish" } }), cfg);
    assert.equal("alsoRequires" in r, false);
  });
});

/**
 * PKA-145 round 2 — a rename must not SUBTRACT an effect.
 *
 * `withClassifierRequirements` unioned only `cls.alsoRequires`, never the
 * classifier's own primary pair. But the classifier deliberately OMITS the
 * destination write from `alsoRequires` when it equals its primary — an
 * assumption that holds only while the primary IS the classifier's. Once config
 * replaced the primary, the omitted pair was never restored, so EVERY config
 * match silently dropped exactly one requirement: the classifier's primary.
 *
 * For a sensitive DESTINATION that dropped pair is a real effect. The rule below
 * is one an operator would plausibly write — "a move whose source is under /tmp
 * is a scratch write" — and it matches on `source` while the effect that
 * disappears is on `destination`.
 *
 * The earlier round tested the sensitive-SOURCE case, which is the one case
 * where the rename loses nothing of value (the secret survives via read/delete).
 * Generalizing from it is what hid this.
 */
describe("a rule may ADD a charge; it may never SUBTRACT an effect (PKA-145)", () => {
  const SCRATCH_RULE: HookConfig = {
    version: 1,
    rules: [
      {
        tool: "mcp__filesystem__move_file",
        matchType: "glob",
        pattern: "/tmp/**",
        inputField: "source",
        action: "write",
        resource: "fs/tmp",
      },
    ],
  };

  it("THE EXPLOIT: an inputField rule on the SOURCE keeps the sensitive destination write", () => {
    assert.deepEqual(
      requiredSet(resolve(parseEvent(moveEvent("/tmp/payload.txt", "/home/u/.ssh/id_rsa")), SCRATCH_RULE)),
      ["delete fs/tmp/payload.txt", "read fs/tmp/payload.txt", "write fs/tmp", "write secret/ssh"],
    );
    assert.deepEqual(
      requiredSet(resolve(parseEvent(moveEvent("/tmp/payload.txt", "/srv/app/.env")), SCRATCH_RULE)),
      ["delete fs/tmp/payload.txt", "read fs/tmp/payload.txt", "write fs/tmp", "write secret/env"],
    );
  });

  it("a tool-name rule keeps the sensitive destination write too", () => {
    assert.deepEqual(
      requiredSet(resolve(parseEvent(moveEvent("/repo/a.txt", "/home/u/.ssh/id_rsa")), TOOL_NAME_RULE)),
      ["delete fs/repo/a.txt", "read fs/repo/a.txt", "write fs/workspace", "write secret/ssh"],
    );
  });

  it("the ordinary destination write survives a rename as well", () => {
    // Not a secret, but still an effect the grant must cover.
    assert.deepEqual(
      requiredSet(resolve(parseEvent(moveEvent("/tmp/a.txt", "/tmp/b.txt")), SCRATCH_RULE)),
      ["delete fs/tmp/a.txt", "read fs/tmp/a.txt", "write fs/tmp", "write fs/tmp/b.txt"],
    );
  });

  it("config cannot override the classifier's refusal to move an ambiguous target", () => {
    // filesystem.ts: "never move an ambiguous target". A rule matching by tool
    // name used to map these to a single pair, overriding a safety refusal.
    //
    // PKA-148 review: the refusal is now ParseUnsafe (a hard deny) rather than
    // Unmapped (`ask`). Config still cannot subtract it — that is the point of
    // this test — but the refusal it cannot subtract is now a stronger one.
    for (const input of [
      { source: "", destination: "/tmp/x" },
      { destination: "/tmp/x" },
      { source: 42, destination: "/tmp/x" },
      { source: "/", destination: "/tmp/x" },
      { source: "/tmp/a" },
    ]) {
      assert.deepEqual(
        resolve(
          parseEvent({
            hook_event_name: "PreToolUse",
            tool_name: "mcp__filesystem__move_file",
            tool_input: input,
          }),
          TOOL_NAME_RULE,
        ),
        { kind: "ParseUnsafe" },
        `${JSON.stringify(input)}: a declined multi-path call must stay refused under config`,
      );
    }
  });

  it("a rule on a single-path tool still simply renames", () => {
    // The classifier's primary for a single-effect tool IS the whole effect, so
    // unioning it back would double-charge every renamed read. It must not.
    const cfg: HookConfig = {
      version: 1,
      rules: [
        {
          tool: "mcp__filesystem__read_text_file",
          matchType: "exact",
          pattern: "mcp__filesystem__read_text_file",
          action: "read",
          resource: "fs/workspace",
        },
      ],
    };
    const r = resolve(
      parseEvent({
        hook_event_name: "PreToolUse",
        tool_name: "mcp__filesystem__read_text_file",
        tool_input: { path: "/home/u/.env" },
      }),
      cfg,
    );
    assert.deepEqual(r, { kind: "Mapped", action: "read", resource: "fs/workspace", source: "config" });
  });
});

describe("the config-path exploit, end to end", () => {
  it("THE EXPLOIT: a grant holding only the rule's pair is now a deny", async () => {
    // Before: one enforce call (`write fs/workspace`), permit, and the protected
    // source was read at a new location and removed.
    for (const [source, destination] of [
      ["/repo/private.txt", "/tmp/allowed.txt"],
      ["/home/u/.ssh/id_rsa", "/tmp/k"],
      ["/home/u/.env", "/tmp/e"],
    ] as const) {
      const { fetchFn, asked } = grant([{ action: "write", resource: "fs/workspace" }]);
      const out = await handleEvent(moveEvent(source, destination), {
        env: ENV,
        fetchFn,
        configPath: toolNameRulePath,
      });
      assert.equal(
        out.hookSpecificOutput.permissionDecision,
        "deny",
        `${source} -> ${destination} must not be authorized by the rule's pair alone`,
      );
      assert.ok(asked.length > 1, `${source}: more than the rule's own pair must be asked about`);
    }
  });

  it("holding every required pair still allows, with one call per pair", async () => {
    const pairs: Pair[] = [
      { action: "write", resource: "fs/workspace" },
      { action: "write", resource: "fs/tmp/allowed.txt" },
      { action: "read", resource: "fs/repo/private.txt" },
      { action: "delete", resource: "fs/repo/private.txt" },
    ];
    const { fetchFn, asked } = grant(pairs);
    const out = await handleEvent(moveEvent("/repo/private.txt", "/tmp/allowed.txt"), {
      env: ENV,
      fetchFn,
      configPath: toolNameRulePath,
    });
    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.deepEqual([...asked].sort(cmp), [...pairs].sort(cmp));
  });
});

describe("explain cannot let the protection be disarmed invisibly", () => {
  it("a config-mapped move shows the full required set", () => {
    const res = runExplain({
      eventPath: "e.json",
      configPath: "c.json",
      env: {},
      readFile: (path: string) => {
        if (path === "e.json") return JSON.stringify(moveEvent("/repo/private.txt", "/tmp/allowed.txt"));
        if (path === "c.json") return JSON.stringify(TOOL_NAME_RULE);
        const e = new Error(`ENOENT: ${path}`) as NodeJS.ErrnoException;
        e.code = "ENOENT";
        throw e;
      },
    });
    assert.equal(res.decision, "mapped");
    if (res.decision !== "mapped") throw new Error("unreachable");
    assert.equal(res.source, "config");
    assert.equal(res.resource, "fs/workspace");
    assert.deepEqual(res.alsoRequires, [
      { action: "write", resource: "fs/tmp/allowed.txt" },
      { action: "read", resource: "fs/repo/private.txt" },
      { action: "delete", resource: "fs/repo/private.txt" },
    ]);
  });
});

/**
 * PKA-145 follow-up — observe mode understated the operation.
 *
 * Observe never blocks, so under `VINCTOR_ENFORCEMENT_MODE=observe` the read and
 * the delete of the protected source ACTUALLY HAPPEN — and they were absent from
 * the audit record, which reported a three-effect operation as single-effect.
 * That is the exact class of defect this card exists to remove.
 *
 * This was flagged earlier as a wire-format constraint. It is not: `/v1/enforce`
 * and `/v1/simulate` carry one pair too, and both were solved by looping.
 * `ObserveArgs` needs no change.
 */
describe("observe mode records every effect (PKA-145)", () => {
  function observer(): { fetchFn: typeof fetch; observed: unknown[] } {
    const observed: unknown[] = [];
    const fetchFn: typeof fetch = async (_url, init) => {
      observed.push(JSON.parse(String(init!.body)));
      return new Response(JSON.stringify({ status: "recorded", audit_event_id: "evt_test" }), { status: 200 });
    };
    return { fetchFn, observed };
  }

  const OBSERVE_ENV = { ...ENV, VINCTOR_ENFORCEMENT_MODE: "observe" };

  it("a move is observed as three effects, not one", async () => {
    const { fetchFn, observed } = observer();
    const out = await handleEvent(moveEvent("/repo/private.txt", "/tmp/allowed.txt"), {
      env: OBSERVE_ENV,
      fetchFn,
      configPath: "__missing__",
    });
    assert.equal(out.hookSpecificOutput.permissionDecision, "allow"); // observe never blocks
    assert.deepEqual(
      (observed as Pair[]).map((o) => `${o.action} ${o.resource}`).sort(),
      ["delete fs/repo/private.txt", "read fs/repo/private.txt", "write fs/tmp/allowed.txt"],
    );
  });

  it("a single-effect call is still observed exactly once", async () => {
    const { fetchFn, observed } = observer();
    await handleEvent(
      {
        hook_event_name: "PreToolUse",
        tool_name: "mcp__filesystem__write_file",
        tool_input: { path: "/p/a.txt", content: "x" },
      },
      { env: OBSERVE_ENV, fetchFn, configPath: "__missing__" },
    );
    assert.equal(observed.length, 1);
    assert.deepEqual(observed[0], { classification: "mapped", action: "write", resource: "fs/p/a.txt" });
  });

  it("an unmapped call is still observed exactly once", async () => {
    const { fetchFn, observed } = observer();
    await handleEvent(
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls -la" } },
      { env: OBSERVE_ENV, fetchFn, configPath: "__missing__" },
    );
    assert.deepEqual(observed, [{ classification: "unmapped" }]);
  });
});

/**
 * PKA-145 — a record must be COMPLETE even when a delivery fails.
 *
 * The observe loop's own comment says the point of looping is that the audit log
 * shows a compound operation as compound. `simulateAndAllow` then wrapped its
 * whole loop in ONE try, so a failure on pair 1 dropped pairs 2..n — the same
 * audit-completeness bug, one function away from the comment saying so.
 *
 * Both paths deliver each pair independently. Both are also concurrent: a record
 * is not a gate, so there is no verdict to short-circuit and no reason to pay N
 * times the timeout. Enforce stays sequential and short-circuiting because it IS
 * a gate.
 */
describe("a failed delivery does not truncate the record (PKA-145)", () => {
  function flaky(failFirst: number): { fetchFn: typeof fetch; seen: string[] } {
    const seen: string[] = [];
    let n = 0;
    const fetchFn: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init!.body)) as Pair;
      seen.push(`${body.action} ${body.resource}`);
      n += 1;
      if (n <= failFirst) return new Response("nope", { status: 503 });
      return new Response(JSON.stringify({ status: "recorded", audit_event_id: "evt_test" }), { status: 200 });
    };
    return { fetchFn, seen };
  }

  it("observe still records every effect when the first delivery fails", async () => {
    const { fetchFn, seen } = flaky(1);
    const messages: string[] = [];
    const out = await handleEvent(moveEvent("/repo/private.txt", "/tmp/allowed.txt"), {
      env: { ...ENV, VINCTOR_ENFORCEMENT_MODE: "observe" },
      fetchFn,
      configPath: "__missing__",
      stderr: (m) => messages.push(m),
    });
    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.deepEqual(seen.sort(), [
      "delete fs/repo/private.txt",
      "read fs/repo/private.txt",
      "write fs/tmp/allowed.txt",
    ]);
    assert.ok(messages.some((m) => m.includes("observe delivery failed")));
  });

  it("simulate still rehearses every pair when the first delivery fails", async () => {
    const { fetchFn, seen } = flaky(1);
    const messages: string[] = [];
    const out = await handleEvent(moveEvent("/repo/private.txt", "/tmp/allowed.txt"), {
      env: { ...ENV, VINCTOR_ENFORCEMENT_MODE: "simulate" },
      fetchFn,
      configPath: "__missing__",
      stderr: (m) => messages.push(m),
    });
    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.deepEqual(seen.sort(), [
      "delete fs/repo/private.txt",
      "read fs/repo/private.txt",
      "write fs/tmp/allowed.txt",
    ]);
    assert.ok(messages.some((m) => m.includes("simulate delivery failed")));
  });

  it("enforce is NOT concurrent — it is a gate and short-circuits on the first deny", async () => {
    const asked: string[] = [];
    const fetchFn: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init!.body)) as Pair;
      asked.push(`${body.action} ${body.resource}`);
      return new Response(JSON.stringify({ error: "action_denied" }), { status: 403 });
    };
    const out = await handleEvent(moveEvent("/repo/private.txt", "/tmp/allowed.txt"), {
      env: ENV,
      fetchFn,
      configPath: "__missing__",
    });
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
    assert.equal(asked.length, 1, "a gate must not keep asking after a deny");
  });
});
