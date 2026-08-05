import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { resolve } from "../src/mapping.js";
import { parseEvent } from "../src/parser.js";
import { handleEvent } from "../src/hook.js";
import { runExplain } from "../src/commands/explain.js";
import { ASK_REASONS } from "../src/output.js";
import type { HookConfig, UnmappedReason } from "../src/types.js";

/**
 * PKA-165. The classifier has always had three internal outcomes — `Mapped`,
 * `RecognizedButUnclassified`, `NotApplicable` — and everything downstream saw
 * only two, because the latter two collapsed into a bare `Unmapped`.
 *
 * The consequence an operator hit: "I recognized a push to a named remote and
 * refused to guess the repository" was byte-identical to "I have never heard of
 * this command". Same `explain` line, same `ask` reason. There was no way to
 * tell a deliberate refusal from a coverage hole, and therefore no way to know
 * whether writing a rule was the fix.
 *
 * These tests pin the distinction at all three layers it has to survive:
 * `resolve` (where it is known), `explain` (where an operator reads it), and the
 * hook's own directive (where the user reads it).
 */

const NO_CONFIG: HookConfig = { version: 1, rules: [] };

function bash(command: string) {
  return { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } };
}

function reasonFor(command: string): UnmappedReason {
  const r = resolve(parseEvent(bash(command)), NO_CONFIG);
  assert.equal(r.kind, "Unmapped", `expected ${command} to be unmapped, got ${r.kind}`);
  return (r as { kind: "Unmapped"; reason: UnmappedReason }).reason;
}

describe("PKA-165: an unmapped call says WHY it is unmapped", () => {
  // The reported case. `origin` resolves through git config this hook cannot
  // read, so naming a repository would be a guess — the hook declines. That is
  // a decision, and it must not read as ignorance.
  it("a push to a named remote is a refusal to guess, not a coverage gap", () => {
    assert.equal(reasonFor("git push origin main"), "recognized_unclassified");
  });

  it("a git push option outside the allow-list is also a refusal", () => {
    assert.equal(reasonFor("git push --porcelain origin main"), "recognized_unclassified");
  });

  it("shell control flow is recognized and refused", () => {
    assert.equal(reasonFor("if [ -f x ]; then rm -rf /; fi"), "recognized_unclassified");
  });

  it("a command with no classifier at all is a coverage gap", () => {
    assert.equal(reasonFor("frobnicate --wibble"), "unrecognized");
  });

  it("a git subcommand with no classifier is a coverage gap, not a refusal", () => {
    assert.equal(reasonFor("git bisect start"), "unrecognized");
  });

  // The regression guard proper: these two were indistinguishable.
  it("a refusal and a coverage gap no longer produce the same result", () => {
    const refusal = resolve(parseEvent(bash("git push origin main")), NO_CONFIG);
    const gap = resolve(parseEvent(bash("frobnicate --wibble")), NO_CONFIG);
    assert.equal(refusal.kind, "Unmapped");
    assert.equal(gap.kind, "Unmapped");
    assert.notDeepEqual(refusal, gap);
  });
});

describe("PKA-165: explain reports the reason", () => {
  function explainReason(command: string): UnmappedReason {
    const res = runExplain({
      eventRaw: JSON.stringify(bash(command)),
      configPath: "__missing__",
      env: {},
      readFile: () => {
        throw new Error("no config");
      },
    });
    assert.equal(res.decision, "unmapped");
    return (res as { decision: "unmapped"; reason: UnmappedReason }).reason;
  }

  it("distinguishes the refusal from the gap", () => {
    assert.equal(explainReason("git push origin main"), "recognized_unclassified");
    assert.equal(explainReason("frobnicate --wibble"), "unrecognized");
  });
});

describe("PKA-165: the hook's own reason string differs", () => {
  const env = { VINCTOR_ENDPOINT: "http://vinctor.test/", VINCTOR_AGENT_KEY: "aak_test", VINCTOR_GRANT_REF: "grt_test" };
  const noFetch: typeof fetch = async () => new Response("{}", { status: 200 });

  async function askReason(command: string): Promise<string> {
    const out = await handleEvent(bash(command), { env, fetchFn: noFetch, configPath: "__missing__" });
    assert.equal(out.hookSpecificOutput.permissionDecision, "ask");
    return out.hookSpecificOutput.permissionDecisionReason!;
  }

  it("a refusal and a gap no longer read the same to the user", async () => {
    const refusal = await askReason("git push origin main");
    const gap = await askReason("frobnicate --wibble");
    assert.notEqual(refusal, gap);
    assert.equal(refusal, ASK_REASONS.recognized_unclassified);
    assert.equal(gap, ASK_REASONS.unrecognized);
  });

  // The DIRECTIVE is unchanged. PKA-165 is about truthfulness, not about
  // turning a deferral into a denial — a refusal to guess still reaches the
  // user, exactly as before.
  it("both are still `ask`", async () => {
    for (const command of ["git push origin main", "frobnicate --wibble"]) {
      const out = await handleEvent(bash(command), { env, fetchFn: noFetch, configPath: "__missing__" });
      assert.equal(out.hookSpecificOutput.permissionDecision, "ask");
    }
  });

  // No-disclosure: the reason is a compile-time constant either way, so a
  // credential-shaped command cannot ride out on it.
  it("neither reason echoes the command", async () => {
    const secretish = "git push https://user:hunter2@example.invalid/x.git --porcelain";
    const out = await handleEvent(bash(secretish), { env, fetchFn: noFetch, configPath: "__missing__" });
    const reason = out.hookSpecificOutput.permissionDecisionReason ?? "";
    assert.ok(!reason.includes("hunter2"));
    assert.ok(!reason.includes("example.invalid"));
    assert.ok(Object.values(ASK_REASONS).includes(reason) || reason.startsWith("Denied by Vinctor"));
  });
});
