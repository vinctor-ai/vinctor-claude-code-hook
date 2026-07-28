import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { runCli } from "../src/cli.js";

const ENV = {
  VINCTOR_ENDPOINT: "http://vinctor.test/",
  VINCTOR_AGENT_KEY: "aak_test",
  VINCTOR_GRANT_REF: "grt_test",
};

describe("CLI", () => {
  it("invalid JSON on stdin -> deny malformed_payload on stdout", async () => {
    let out = "";
    await runCli({
      stdin: "not json",
      stdout: (s) => { out += s; },
      env: ENV,
      configPath: "__missing__",
      fetchFn: async () => new Response("", { status: 200 }),
    });
    const parsed = JSON.parse(out);
    assert.equal(parsed.hookSpecificOutput.permissionDecision, "deny");
    assert.equal(parsed.hookSpecificOutput.permissionDecisionReason, "Denied by Vinctor authorization: malformed_payload.");
  });

  it("invalid JSON on stdin is allowed in observe mode", async () => {
    let out = "";
    await runCli({
      stdin: "not json",
      stdout: (s) => { out += s; },
      env: { ...ENV, VINCTOR_ENFORCEMENT_MODE: "observe" },
      configPath: "__missing__",
      fetchFn: async () => new Response("", { status: 500 }),
    });

    const parsed = JSON.parse(out);
    assert.equal(parsed.hookSpecificOutput.permissionDecision, "allow");
  });

  it("invalid JSON on stdin is allowed in simulate mode", async () => {
    let out = "";
    await runCli({
      stdin: "not json",
      stdout: (s) => { out += s; },
      env: { ...ENV, VINCTOR_ENFORCEMENT_MODE: "simulate" },
      configPath: "__missing__",
      fetchFn: async () => new Response("", { status: 500 }),
    });

    const parsed = JSON.parse(out);
    assert.equal(parsed.hookSpecificOutput.permissionDecision, "allow");
  });

  it("Unmapped event -> ask on stdout", async () => {
    let out = "";
    await runCli({
      stdin: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls -la" } }),
      stdout: (s) => { out += s; },
      env: ENV,
      configPath: "__missing__",
      fetchFn: async () => new Response("", { status: 200 }),
    });
    const parsed = JSON.parse(out);
    assert.equal(parsed.hookSpecificOutput.permissionDecision, "ask");
  });

  it("runCli never rejects, even with pathological input", async () => {
    // Any uncaught throw in runCli would cause a non-zero process exit code.
    // The hook must always emit valid output and exit 0.
    await assert.doesNotReject(runCli({
      stdin: "{{{ not json",
      stdout: () => {},
      env: ENV,
      configPath: "__missing__",
      fetchFn: async () => new Response("", { status: 500 }),
    }));
    await assert.doesNotReject(runCli({
      stdin: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } }),
      stdout: () => {},
      env: {},   // no auth env; Unmapped path means we still don't reject
      configPath: "__missing__",
      fetchFn: async () => { throw new Error("network down"); },
    }));
  });
});
