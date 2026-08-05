import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { runExplain } from "../../src/commands/explain.js";
import { renderExplainText } from "../../src/commands/render.js";
import type { ExplainResult } from "../../src/types.js";

/**
 * PKA-254. Reported from real use: an operator wrote a `git push` prefix rule
 * with deny intent, watched it not take effect, and had nothing to consult.
 *
 * The rule was never wrong — it was never REACHED. `resolve` runs a Bash
 * classifier gate BEFORE the operator-config layer, and `git push origin main`
 * returns from that gate, so the config layer never runs. `explain` reported the
 * same bare `unmapped` it reports for a command it has never heard of, and the
 * precedence that produced it was written down nowhere.
 *
 * Note what is NOT changed here: the precedence itself. The pre-config gate
 * exists because operator config may ADD a charge and never SUBTRACT an effect
 * (PKA-204) — letting a rule override the gate is the fail-open that invariant
 * closes. So the fix is to make the loss VISIBLE, not to reverse it.
 */

const OPERATOR_RULE = {
  tool: "Bash" as const,
  matchType: "prefix" as const,
  pattern: "git push",
  action: "delete" as const,
  resource: "shell/git-push-denied-by-operator",
};

function explain(command: string, rules: unknown[]): ExplainResult {
  return runExplain({
    eventRaw: JSON.stringify({
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command },
    }),
    configPath: "config.json",
    env: {},
    readFile: () => JSON.stringify({ version: 1, rules }),
  });
}

describe("PKA-254: a shadowed operator rule is visible", () => {
  it("the reported case — a `git push` rule that matched and did not decide", () => {
    const res = explain("git push origin main", [OPERATOR_RULE]);
    assert.equal(res.decision, "unmapped");
    assert.equal(res.decision === "unmapped" && res.reason, "recognized_unclassified");
    assert.ok("shadowedRules" in res);
    if (!("shadowedRules" in res)) return;
    assert.equal(res.shadowedRules.length, 1);
    assert.equal(res.shadowedRules[0]!.shadowedBy, "builtin");
    assert.equal(res.shadowedRules[0]!.rule.pattern, "git push");
    assert.equal(res.shadowedRules[0]!.rule.resource, "shell/git-push-denied-by-operator");
  });

  // The defect, stated as a difference. Before the fix these two produced
  // byte-identical output, so "my rule lost" and "there is no rule" were the
  // same observation.
  it("a shadowed rule no longer looks like having written no rule at all", () => {
    const withRule = explain("git push origin main", [OPERATOR_RULE]);
    const withoutRule = explain("git push origin main", []);
    assert.equal(withRule.decision, "unmapped");
    assert.equal(withoutRule.decision, "unmapped");
    assert.notDeepEqual(withRule, withoutRule);
    assert.equal("shadowedRules" in withoutRule && withoutRule.shadowedRules.length, 0);
  });

  it("the rendered text says the rule matched but did not decide", () => {
    const out = renderExplainText(explain("git push origin main", [OPERATOR_RULE]));
    assert.match(out, /shadowed/i);
    assert.match(out, /did NOT decide/);
    assert.match(out, /git push/);
    assert.match(out, /configuration\.md/);
  });

  // A rule that is simply less specific than another CONFIG rule lost an
  // ordinary specificity sort among peers. Calling that "shadowed by a built-in"
  // would be false, and would bury the real signal in noise.
  it("a config runner-up is not reported as shadowed", () => {
    const res = explain("cat /etc/hosts", [
      { tool: "Bash", matchType: "prefix", pattern: "cat", action: "read", resource: "broad" },
      { tool: "Bash", matchType: "prefix", pattern: "cat /etc/hosts", action: "read", resource: "specific" },
    ]);
    assert.equal(res.decision, "mapped");
    if (res.decision !== "mapped") return;
    assert.equal(res.source, "config");
    assert.equal(res.resource, "specific");
    assert.equal(res.shadowedRules.length, 0);
  });
});

describe("PKA-254: the other direction — config beating a built-in (PKA-143)", () => {
  it("a winning config rule reports what it displaced", () => {
    const res = explain("npm publish", [
      { tool: "Bash", matchType: "prefix", pattern: "npm publish", action: "deploy", resource: "pkg/operator-override" },
    ]);
    assert.equal(res.decision, "mapped");
    if (res.decision !== "mapped") return;
    assert.equal(res.source, "config");
    assert.equal(res.resource, "pkg/operator-override");
    assert.ok(res.builtinOutcome, "a winning config rule must report the built-in it beat");
    assert.equal(res.builtinOutcome!.decision, "mapped");
    if (res.builtinOutcome!.decision !== "mapped") return;
    assert.notEqual(res.builtinOutcome!.resource, "pkg/operator-override");
  });

  it("builtinOutcome is null when config did not decide", () => {
    const res = explain("git push origin main", [OPERATOR_RULE]);
    assert.ok("builtinOutcome" in res);
    assert.equal("builtinOutcome" in res && res.builtinOutcome, null);
  });

  it("the rendered text names what the rule beat", () => {
    const out = renderExplainText(
      explain("npm publish", [
        { tool: "Bash", matchType: "prefix", pattern: "npm publish", action: "deploy", resource: "pkg/operator-override" },
      ]),
    );
    assert.match(out, /beat:/);
    assert.match(out, /built-ins alone/);
  });
});
