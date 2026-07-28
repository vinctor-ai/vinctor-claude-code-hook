import { test, describe } from "node:test";
import { strict as assert } from "node:assert";
import { runDoctor, type DoctorInput } from "../../src/commands/doctor.js";

// A healthy Claude Code settings.json that wires this hook with the documented matcher.
const GOOD_SETTINGS = JSON.stringify({
  hooks: {
    PreToolUse: [
      {
        matcher: "Bash|Read|Write|Edit|MultiEdit|WebFetch|WebSearch|mcp__.*",
        hooks: [{ type: "command", command: "vinctor-claude-hook" }],
      },
    ],
  },
});

function input(over: Partial<DoctorInput> = {}): DoctorInput {
  return {
    binPath: "/usr/local/bin/vinctor-claude-hook",
    nodeVersion: "v20.11.0",
    packageVersion: "0.3.0",
    env: {
      VINCTOR_ENDPOINT: "http://127.0.0.1:8765",
      VINCTOR_AGENT_KEY: "aak_secret",
      VINCTOR_GRANT_REF: "grt_secret",
    },
    configCandidates: [{ path: "/home/u/.claude/settings.json", raw: GOOD_SETTINGS }],
    endpointReachable: true,
    ...over,
  };
}

const byName = (r: ReturnType<typeof runDoctor>, name: string) =>
  r.checks.find((c) => c.name === name)!;

describe("runDoctor (claude-hook)", () => {
  test("all-healthy input passes every check and ok=true", () => {
    const r = runDoctor(input());
    assert.equal(r.ok, true);
    assert.ok(r.checks.every((c) => c.status !== "fail"));
    assert.equal(byName(r, "node-version").status, "pass");
    assert.equal(byName(r, "hook-config").status, "pass");
    assert.equal(byName(r, "vinctor-env").status, "pass");
    assert.equal(byName(r, "classifier-smoke").status, "pass");
  });

  test("no plugin-manifest check exists (claude-hook has no manifest)", () => {
    const r = runDoctor(input());
    assert.equal(byName(r, "version-parity" as string), undefined);
  });

  test("classifier smoke maps docker push to deploy:container/<registry>/<image>", () => {
    const smoke = byName(runDoctor(input()), "classifier-smoke");
    assert.equal(smoke.status, "pass");
    assert.match(smoke.detail, /deploy.*container\/docker\.io\/acme\/api/);
  });

  test("resolved bin path + version is surfaced for pasting into settings.json", () => {
    const cli = byName(runDoctor(input()), "cli-resolved");
    assert.equal(cli.status, "pass");
    assert.match(cli.detail, /\/usr\/local\/bin\/vinctor-claude-hook/);
    assert.match(cli.detail, /0\.3\.0/);
  });

  test("node < 20 fails", () => {
    const r = runDoctor(input({ nodeVersion: "v18.19.0" }));
    assert.equal(r.ok, false);
    assert.equal(byName(r, "node-version").status, "fail");
  });

  test("missing VINCTOR_* env warns but does not fail", () => {
    const r = runDoctor(input({ env: { VINCTOR_ENDPOINT: "http://x" } }));
    assert.equal(byName(r, "vinctor-env").status, "warn");
    assert.equal(r.ok, true);
  });

  test("env values are never echoed (redaction)", () => {
    const r = runDoctor(input());
    assert.ok(!JSON.stringify(r).includes("aak_secret"));
    assert.ok(!JSON.stringify(r).includes("grt_secret"));
  });

  test("no settings.json referencing the hook warns, not fail", () => {
    const r = runDoctor(input({ configCandidates: [{ path: "/home/u/.claude/settings.json", raw: null }] }));
    assert.equal(byName(r, "hook-config").status, "warn");
    assert.equal(r.ok, true);
  });

  test("over-broad matcher .* warns", () => {
    const cfg = JSON.stringify({
      hooks: { PreToolUse: [{ matcher: ".*", hooks: [{ type: "command", command: "vinctor-claude-hook" }] }] },
    });
    const w = byName(runDoctor(input({ configCandidates: [{ path: "/h/.claude/settings.json", raw: cfg }] })), "hook-config");
    assert.equal(w.status, "warn");
    assert.match(w.detail, /\.\*/);
  });

  test("endpoint set but unreachable warns", () => {
    const s = byName(runDoctor(input({ endpointReachable: false })), "service-reachable");
    assert.equal(s.status, "warn");
  });

  test("caveat states doctor cannot prove Claude Code invokes the hook", () => {
    const r = runDoctor(input());
    assert.match(r.caveat, /Claude Code|invoking|fire/i);
  });
});
