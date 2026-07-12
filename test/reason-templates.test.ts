import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { ASK_REASON, DENY_TEMPLATES } from "../src/output.js";
import { allOutputFactoryResults } from "./helpers/all-outputs.js";

const FIXED_SET: ReadonlySet<string> = new Set([
  ASK_REASON,
  ...Object.values(DENY_TEMPLATES),
]);

describe("invariant: reason templates are a fixed verbatim set", () => {
  it("every output's permissionDecisionReason is in the fixed set (or absent for allow)", () => {
    for (const o of allOutputFactoryResults()) {
      const reason = o.hookSpecificOutput.permissionDecisionReason;
      if (reason === undefined) {
        assert.equal(o.hookSpecificOutput.permissionDecision, "allow");
        continue;
      }
      assert.ok(FIXED_SET.has(reason), `reason "${reason}" not in fixed set`);
    }
  });
});
