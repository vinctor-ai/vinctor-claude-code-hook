import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { releasePublishRules } from "../../src/defaults/release-publish.js";
import { evaluateRule } from "../../src/mapping.js";

const bashMatches = (input: string) =>
  releasePublishRules.some((r) => r.tool === "Bash" && evaluateRule(r, "Bash", input));

describe("defaults: release-publish", () => {
  it("matches cargo publish (no classifier owns cargo)", () => {
    assert.ok(bashMatches("cargo publish"));
  });
  it("classifier-owned publish commands are NOT duplicated here (npm/docker/gh own them)", () => {
    // dispatchClassifier intercepts these first tokens before defaults run;
    // stale duplicates would only misstate the catalog.
    assert.ok(!bashMatches("npm publish"));
    assert.ok(!bashMatches("pnpm publish"));
    assert.ok(!bashMatches("yarn publish"));
    assert.ok(!bashMatches("docker push myimage:latest"));
    assert.ok(!bashMatches("gh release create v1.0.0"));
  });
  it("does not match generic commands", () => {
    assert.ok(!bashMatches("npm install"));
    assert.ok(!bashMatches("git status"));
  });
});
