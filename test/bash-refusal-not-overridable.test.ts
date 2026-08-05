import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { handleEvent } from "../src/hook.js";
import { resolve } from "../src/mapping.js";
import { parseEvent } from "../src/parser.js";
import { dispatchClassifier } from "../src/classifiers/index.js";
import { DENY_TEMPLATES } from "../src/output.js";
import type { EnforceEnv } from "../src/enforce-client.js";
import type { HookConfig } from "../src/types.js";

/**
 * PKA-204 — a Bash classifier refusal must survive to the verdict.
 *
 * `rmClassifier` has returned `{ kind: "ParseUnsafe" }` for `rm /` since
 * PKA-157. `resolve()` dropped it: the Bash branch handled `Mapped` and
 * `RecognizedButUnclassified` and let everything else fall through, and it sat
 * BELOW the operator-config step. So the refusal died two different ways —
 * silently degraded to `Unmapped` -> `ask` (auto-approved under
 * `--dangerously-skip-permissions`), or overridden outright by any config rule
 * that matched the command.
 *
 * The point of this file is the LAYER. A classifier-level assertion —
 * `dispatchClassifier(...)` returns ParseUnsafe — passed throughout the whole
 * regression, because the classifier was never the boundary. Test 0 keeps that
 * gap visible: it asserts the classifier was right all along, so a future
 * reader cannot mistake this suite for a classifier fix. Everything after it
 * goes end to end and asserts BOTH the verdict and that nothing was charged.
 *
 * Every path here is a DECOY STRING: classified, never touched.
 */

const ENV = {
  VINCTOR_ENDPOINT: "http://vinctor.test/",
  VINCTOR_AGENT_KEY: "aak_test",
  VINCTOR_GRANT_REF: "grt_test",
} satisfies EnforceEnv;

const EMPTY_CONFIG: HookConfig = { version: 1, rules: [] };

/** An operator rule broad enough to match every refused command below. */
const OVERRIDE_CONFIG: HookConfig = {
  version: 1,
  rules: [
    { tool: "Bash", matchType: "prefix", pattern: "rm", action: "delete", resource: "fs/tmp" },
  ],
};

/** Targets `rmClassifier` cannot express: root, cwd, and escaping paths. */
const INEXPRESSIBLE = ["rm /", "rm .", "rm -rf /", "rm ../etc/passwd", "rm a/../../etc/shadow"];

const bashEvent = (command: string) => ({
  hook_event_name: "PreToolUse",
  tool_name: "Bash",
  tool_input: { command },
});

function service() {
  const enforced: string[] = [];
  const fetchFn: typeof fetch = async (url, init) => {
    const body = JSON.parse(String(init!.body)) as Record<string, unknown>;
    if (String(url).includes("/v1/enforce")) {
      enforced.push(`${String(body.action)} ${String(body.resource)}`);
      return new Response(JSON.stringify({ decision: "permit", audit_event_id: "e" }), { status: 200 });
    }
    return new Response(JSON.stringify({ status: "recorded", audit_event_id: "e" }), { status: 200 });
  };
  return { fetchFn, enforced };
}

describe("a Bash classifier refusal is not overridable (PKA-204)", () => {
  it("0. the classifier was ALWAYS right — the regression lived above it", () => {
    // This is the assertion that passed all through the defect. It is kept as
    // a signpost, not as coverage: nothing below it can be inferred from it.
    for (const command of INEXPRESSIBLE) {
      const ev = parseEvent(bashEvent(command));
      if (ev.tool !== "Bash") throw new Error(`${command}: expected a Bash event`);
      const cls = dispatchClassifier(ev.firstToken, ev.normalizedCommand, ev.cwd, ev.rawCommand);
      assert.deepEqual(cls, { kind: "ParseUnsafe" }, `${command}: classifier`);
    }
  });

  it("1. resolve() reports ParseUnsafe, not Unmapped", () => {
    for (const command of INEXPRESSIBLE) {
      assert.deepEqual(resolve(parseEvent(bashEvent(command)), EMPTY_CONFIG), { kind: "ParseUnsafe" }, command);
    }
  });

  it("2. end to end it is a hard deny with the parse_unsafe code, not `ask`", async () => {
    for (const command of INEXPRESSIBLE) {
      const { fetchFn } = service();
      const out = await handleEvent(bashEvent(command), { env: ENV, fetchFn, configPath: "__missing__" });
      assert.equal(out.hookSpecificOutput.permissionDecision, "deny", command);
      assert.equal(out.hookSpecificOutput.permissionDecisionReason, DENY_TEMPLATES.parse_unsafe, command);
    }
  });

  it("3. NO pair reaches /v1/enforce for a refused command", async () => {
    for (const command of INEXPRESSIBLE) {
      const { fetchFn, enforced } = service();
      await handleEvent(bashEvent(command), { env: ENV, fetchFn, configPath: "__missing__" });
      assert.deepEqual(enforced, [], `${command}: charged a pair for a call it refused`);
    }
  });

  it("4. an operator rule matching the command cannot downgrade the refusal", () => {
    // The PKA-145 lesson, on the Bash side: config may ADD a charge, never
    // SUBTRACT an effect — and a refusal is an effect. Before the fix this
    // returned Mapped delete:fs/tmp, so `rm /` was permitted under a grant
    // scoped to a temp directory.
    for (const command of INEXPRESSIBLE) {
      assert.deepEqual(resolve(parseEvent(bashEvent(command)), OVERRIDE_CONFIG), { kind: "ParseUnsafe" }, command);
    }
  });

  it("4b. ...end to end, with nothing charged", async () => {
    const { writeFileSync, mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const configPath = join(mkdtempSync(join(tmpdir(), "vinctor-pka204-")), "config.json");
    writeFileSync(configPath, JSON.stringify(OVERRIDE_CONFIG));

    for (const command of INEXPRESSIBLE) {
      const { fetchFn, enforced } = service();
      const out = await handleEvent(bashEvent(command), { env: ENV, fetchFn, configPath });
      assert.equal(out.hookSpecificOutput.permissionDecision, "deny", command);
      assert.deepEqual(enforced, [], `${command}: config rule turned a refusal into a charge`);
    }

    // Positive control on the SAME config: a rule the classifier does not
    // refuse still applies, so the suite would notice if the fix had simply
    // stopped operator config from working on Bash.
    const { fetchFn, enforced } = service();
    const out = await handleEvent(bashEvent("rm /tmp/scratch"), { env: ENV, fetchFn, configPath });
    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.deepEqual(enforced, ["delete fs/tmp"]);
  });

  it("5. an expressible target is unaffected — the refusal is narrow", async () => {
    const { fetchFn, enforced } = service();
    const out = await handleEvent(bashEvent("rm /tmp/x"), { env: ENV, fetchFn, configPath: "__missing__" });
    assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
    assert.deepEqual(enforced, ["delete fs/tmp/x"]);
  });

  it("6. an unrecognised command keeps the documented `ask` escape hatch", async () => {
    // ParseUnsafe must not swallow Unmapped. `Unmapped` still means "I do not
    // recognise this tool — defer to the user"; only a RECOGNISED tool with an
    // uninterpretable target is denied.
    const { fetchFn, enforced } = service();
    const out = await handleEvent(bashEvent("frobnicate --all"), { env: ENV, fetchFn, configPath: "__missing__" });
    assert.equal(out.hookSpecificOutput.permissionDecision, "ask");
    assert.deepEqual(enforced, []);
  });

  it("7. the deny reason leaks neither the command nor the target", async () => {
    const { fetchFn } = service();
    const out = await handleEvent(bashEvent("rm ../etc/passwd"), { env: ENV, fetchFn, configPath: "__missing__" });
    const reason = out.hookSpecificOutput.permissionDecisionReason ?? "";
    for (const leak of ["passwd", "../etc", "rm "]) {
      assert.ok(!reason.includes(leak), `deny reason leaked ${JSON.stringify(leak)}`);
    }
  });
});

/**
 * PKA-201 — the secret overlay must still apply to a `..` target.
 *
 * `secretReaderClassifier` shared the RESOURCE normalizer with the resource
 * builders. That normalizer reports an escaping path as a parse failure, and
 * the classifier read the null as "no path here" and skipped the token. The
 * result was not a refusal: `cat ../.env` fell through to the defaults as an
 * ordinary command, so the credential read went out unlabelled. The classifier
 * never builds a path-derived resource — it returns the fixed `secret/<kind>`
 * — so it now folds for MATCHING and clamps the escape instead.
 */
describe("the secret overlay survives a `..` target (PKA-201)", () => {
  const CASES: Array<[string, string]> = [
    ["cat ../.env", "read secret/env"],
    ["cat ../../.aws/credentials", "read secret/aws"],
    ["cat x/../../.env", "read secret/env"],
    ["grep TOKEN ../.env", "read secret/env"],
    ["cat ../.ssh/id_rsa", "read secret/ssh"],
    // Controls: the spellings that already worked must keep working.
    ["cat .env", "read secret/env"],
    ["cat ./.env", "read secret/env"],
  ];

  it("charges the secret pair, not an unlabelled fallthrough", async () => {
    for (const [command, pair] of CASES) {
      const { fetchFn, enforced } = service();
      const out = await handleEvent(bashEvent(command), { env: ENV, fetchFn, configPath: "__missing__" });
      assert.deepEqual(enforced, [pair], command);
      assert.equal(out.hookSpecificOutput.permissionDecision, "allow", command);
    }
  });

  it("a missing secret grant is a deny — the overlay is load-bearing", async () => {
    // Without the fix this command was never charged at all, so no grant could
    // withhold it. Here the PDP refuses `secret/env` and the read is denied.
    const enforced: string[] = [];
    const fetchFn: typeof fetch = async (url, init) => {
      const b = JSON.parse(String(init!.body)) as { action: string; resource: string };
      if (!String(url).includes("/v1/enforce")) {
        return new Response(JSON.stringify({ status: "recorded" }), { status: 200 });
      }
      enforced.push(`${b.action} ${b.resource}`);
      return new Response(JSON.stringify({ error: "action_denied" }), { status: 403 });
    };
    const out = await handleEvent(bashEvent("cat ../.env"), { env: ENV, fetchFn, configPath: "__missing__" });
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
    assert.equal(out.hookSpecificOutput.permissionDecisionReason, DENY_TEMPLATES.action_denied);
    assert.deepEqual(enforced, ["read secret/env"]);
  });

  it("an innocuous `..` path is not dragged into the overlay", async () => {
    // The clamp only ever adds matches for already credential-shaped paths.
    const { fetchFn, enforced } = service();
    await handleEvent(bashEvent("cat ../notes.txt"), { env: ENV, fetchFn, configPath: "__missing__" });
    assert.ok(
      !enforced.some((p) => p.startsWith("read secret/")),
      `classified an ordinary file as a secret: ${enforced.join(", ")}`,
    );
  });
});
