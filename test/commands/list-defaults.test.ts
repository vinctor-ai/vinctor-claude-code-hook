import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { runListDefaults } from "../../src/commands/list-defaults.js";
import { renderListDefaultsText } from "../../src/commands/render.js";

describe("runListDefaults", () => {
  const res = runListDefaults();

  it("has the catalog shape", () => {
    assert.equal(res.command, "list-defaults");
    assert.ok(Array.isArray(res.patternDefaults) && res.patternDefaults.length > 0);
    assert.equal(typeof res.webFetch, "string");
  });

  it("pattern defaults include known built-in rules", () => {
    assert.ok(res.patternDefaults.some((r) => r.pattern === "cargo publish" && r.resource === "cargo/crate"));
    assert.ok(res.patternDefaults.some((r) => r.resource === "secret/env"));
  });

  it("classifier-owned commands are not duplicated as pattern defaults", () => {
    assert.ok(!res.patternDefaults.some((r) => r.pattern === "npm publish"));
    assert.ok(!res.patternDefaults.some((r) => r.pattern === "docker push"));
    assert.ok(!res.patternDefaults.some((r) => r.pattern === "gh release create"));
    assert.ok(!res.patternDefaults.some((r) => r.pattern === "gh secret set"));
  });

  it("lists Bash classifier first-tokens", () => {
    for (const t of ["git", "npm", "npx", "docker", "gh"]) {
      assert.ok(res.bashClassifiers.includes(t), t);
    }
  });

  it("lists recognized MCP tools per server, and not out-of-scope ones", () => {
    assert.ok(res.mcpServers.filesystem?.includes("read_text_file"));
    assert.ok(res.mcpServers.github?.includes("merge_pull_request"));
    assert.ok(res.mcpServers.slack?.includes("slack_post_message"));
    assert.ok(!res.mcpServers.github?.includes("create_gist"), "niche github tool must not be listed");
  });

  it("text render includes the sections and points to explain", () => {
    const txt = renderListDefaultsText(res);
    assert.match(txt, /Bash classifiers/);
    assert.match(txt, /Pattern defaults/);
    assert.match(txt, /MCP server classifiers/);
    assert.match(txt, /WebFetch/);
    assert.match(txt, /explain/);
  });
});
