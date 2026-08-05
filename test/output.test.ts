import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { allow, ask, denyFor, DENY_TEMPLATES } from "../src/output.js";
import { MalformedPayloadError, ServiceUnavailableError, ActionDeniedError } from "../src/errors.js";

describe("output formatter", () => {
  it("allow omits permissionDecisionReason", () => {
    const out = allow();
    assert.deepEqual(out, {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
      },
    });
  });

  it("ask carries the fixed template reason", () => {
    const out = ask("unrecognized");
    assert.equal(out.hookSpecificOutput.permissionDecision, "ask");
    assert.equal(
      out.hookSpecificOutput.permissionDecisionReason,
      "Vinctor authorization could not classify this tool call, so the decision was deferred to you. To route calls like this through authorization automatically, add a matching rule to the hook config (.vinctor/claude-code-hook.json).",
    );
  });

  // PKA-165: the directive is `ask` for both unmapped reasons; only the reason
  // shown to the user differs. Byte-identical reasons is the defect.
  it("ask distinguishes a refusal to guess from a coverage gap (PKA-165)", () => {
    const gap = ask("unrecognized").hookSpecificOutput;
    const refusal = ask("recognized_unclassified").hookSpecificOutput;
    assert.equal(gap.permissionDecision, "ask");
    assert.equal(refusal.permissionDecision, "ask");
    assert.notEqual(refusal.permissionDecisionReason, gap.permissionDecisionReason);
    assert.match(String(refusal.permissionDecisionReason), /recognized this tool call/);
    assert.match(String(gap.permissionDecisionReason), /add a matching rule/);
  });

  it("deny uses the verbatim template for each code", () => {
    assert.equal(
      denyFor(new MalformedPayloadError("x")).hookSpecificOutput.permissionDecisionReason,
      "Denied by Vinctor authorization: malformed_payload.",
    );
    assert.equal(
      denyFor(new ServiceUnavailableError("x")).hookSpecificOutput.permissionDecisionReason,
      DENY_TEMPLATES.service_unavailable,
    );
    assert.equal(
      denyFor(new ActionDeniedError("x")).hookSpecificOutput.permissionDecisionReason,
      "Denied by Vinctor authorization: action_denied.",
    );
  });

  // The fail-closed infra denies (missing env / unreachable service) must read as a
  // deliberate security deny, not a setup error — and stay static (no tool-input
  // interpolation, per the no-disclosure invariant).
  it("fail-closed infra denies are framed as fail-closed, statically", () => {
    for (const reason of [DENY_TEMPLATES.missing_auth_env, DENY_TEMPLATES.service_unavailable]) {
      assert.ok(reason.includes("fail-closed"), `not framed fail-closed: ${reason}`);
      assert.ok(reason.includes("not a setup error"), `does not disclaim setup-error: ${reason}`);
      assert.ok(!reason.includes("${"), `template has interpolation: ${reason}`);
    }
  });
});
