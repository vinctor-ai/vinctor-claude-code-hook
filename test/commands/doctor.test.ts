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
    // PKA-214: the healthy baseline is a PDP that DENIED the deny-probe. A
    // fixture that omitted this would be asserting against exactly the state
    // this check exists to reject.
    pdpProbe: { kind: "denied" },
    ...over,
  };
}

const byName = (r: ReturnType<typeof runDoctor>, name: string) =>
  r.checks.find((c) => c.name === name)!;

describe("runDoctor (claude-hook)", () => {
  test("all-healthy input passes every check and ok=true", () => {
    const r = runDoctor(input());
    assert.equal(r.ok, true);
    assert.equal(r.outcome, "ok");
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

  /**
   * A fresh install used to answer "is my authorization working?" with
   * `ok:true`. Nothing was enforced, and the one command that exists to say so
   * said everything was fine.
   */
  test("no endpoint configured fails — an unenforced install is not ok", () => {
    const r = runDoctor(input({ env: {}, endpointReachable: null, pdpProbe: { kind: "not_configured" } }));
    assert.equal(r.ok, false);
    assert.equal(byName(r, "pdp-enforcing").status, "fail");
  });

  /**
   * ...but it has to fail as "not set up yet", not as "broken". Both halves are
   * load-bearing: the outcome an agent branches on, and the words an operator
   * reads.
   */
  test("an unconfigured install reads as not-configured and names the next command", () => {
    const r = runDoctor(input({ env: {}, endpointReachable: null, pdpProbe: { kind: "not_configured" } }));
    assert.equal(r.outcome, "not_configured");
    const d = byName(r, "pdp-enforcing").detail;
    assert.match(d, /VINCTOR_ENDPOINT is not set/);
    assert.match(d, /nothing is being authorized/i);
    assert.match(d, /fresh install/i);
    assert.match(d, /vinctor local start/);
  });

  /**
   * The case that proves the message means something. A message that said
   * nothing useful would still pass "unconfigured exits non-zero" — it must not
   * pass this.
   */
  test("a configured-but-unreachable endpoint is a problem, never 'not configured'", () => {
    const r = runDoctor(input({ endpointReachable: false, pdpProbe: { kind: "error", detail: "service_unavailable" } }));
    assert.equal(r.ok, false);
    assert.equal(r.outcome, "problem");
    const d = byName(r, "pdp-enforcing").detail;
    assert.doesNotMatch(d, /not configured|not set|fresh install/i);
    assert.doesNotMatch(d, /vinctor local start/);
    assert.match(d, /service_unavailable/);
  });

  // Same requirement for the other configured-but-broken shapes.
  for (const [label, probe] of [
    ["a permit-everything PDP", { kind: "permitted" } as const],
    ["a revoked grant", { kind: "grant_problem", code: "grant_revoked" } as const],
    ["a set endpoint with no key", { kind: "incomplete", missing: ["VINCTOR_AGENT_KEY"] } as const],
  ] as const) {
    test(`${label} is a problem, never 'not configured'`, () => {
      const r = runDoctor(input({ pdpProbe: probe }));
      assert.equal(r.outcome, "problem");
      assert.doesNotMatch(byName(r, "pdp-enforcing").detail, /fresh install|vinctor local start/i);
    });
  }

  /**
   * An unconfigured install that is ALSO broken must report the breakage. The
   * "you just have not set it up yet" reading would send the operator to
   * `local start`, which will not fix Node.
   */
  test("unconfigured + a real failure reports problem, not not_configured", () => {
    const r = runDoctor(input({
      env: {},
      nodeVersion: "v18.19.0",
      endpointReachable: null,
      pdpProbe: { kind: "not_configured" },
    }));
    assert.equal(r.outcome, "problem");
  });

  test("caveat states doctor cannot prove Claude Code invokes the hook", () => {
    const r = runDoctor(input());
    assert.match(r.caveat, /Claude Code|invoking|fire/i);
  });
});
