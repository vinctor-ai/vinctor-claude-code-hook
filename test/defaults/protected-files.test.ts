import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { protectedConfigPathRules, protectedFilesRules } from "../../src/defaults/protected-files.js";
import { evaluateRule } from "../../src/mapping.js";
import type { SupportedTool } from "../../src/types.js";

const matches = (tool: SupportedTool, input: string) =>
  protectedFilesRules.some((r) => r.tool === tool && evaluateRule(r, tool, input));

describe("defaults: protected-files", () => {
  it("matches .github/workflows/*.yml for Write/Edit/MultiEdit", () => {
    for (const t of ["Write", "Edit", "MultiEdit"] as const) {
      assert.ok(matches(t, "repo/.github/workflows/ci.yml"), `should match for ${t}`);
    }
  });
  it("matches root package.json for Write/Edit/MultiEdit", () => {
    assert.ok(matches("Write", "repo/package.json"));
  });
  it("matches Dockerfile / terraform / k8s manifests", () => {
    assert.ok(matches("Edit", "repo/Dockerfile"));
    assert.ok(matches("Edit", "repo/infra/main.tf"));
    assert.ok(matches("Edit", "repo/k8s/deployment.yaml"));
  });
  it("matches Vinctor JSON config files", () => {
    assert.ok(matches("Write", "repo/.vinctor/claude-code-hook.json"));
    assert.ok(matches("Edit", "repo/.vinctor/custom.json"));
  });
  it("matches a relative or absolute env-override config path", () => {
    const relative = protectedConfigPathRules("config/custom-hook.json");
    const absolute = protectedConfigPathRules("/tmp/custom-hook.json");
    assert.ok(relative.some((r) => r.tool === "Edit" && evaluateRule(r, "Edit", "repo/config/custom-hook.json")));
    assert.ok(absolute.some((r) => r.tool === "Write" && evaluateRule(r, "Write", "tmp/custom-hook.json")));
  });
  it("does not match arbitrary source files", () => {
    assert.ok(!matches("Edit", "repo/src/foo.ts"));
  });
});
