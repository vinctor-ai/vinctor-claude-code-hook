import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { loadConfig } from "../src/config.js";
import { InvalidConfigError } from "../src/errors.js";

describe("config loader", () => {
  it("returns empty rule set when file is absent", () => {
    const cfg = loadConfig({ path: "test/fixtures/configs/__missing__.json", env: {} });
    assert.deepEqual(cfg, { version: 1, rules: [] });
  });

  it("loads a valid config file", () => {
    const cfg = loadConfig({ path: "test/fixtures/configs/valid.json", env: {} });
    assert.equal(cfg.version, 1);
    assert.equal(cfg.rules.length, 2);
    assert.equal(cfg.rules[0]!.action, "deploy");
  });

  it("rejects unsupported version", () => {
    assert.throws(
      () => loadConfig({ path: "test/fixtures/configs/invalid-version.json", env: {} }),
      InvalidConfigError,
    );
  });

  it("rejects invalid rule action verb", () => {
    assert.throws(
      () => loadConfig({ path: "test/fixtures/configs/invalid-rule.json", env: {} }),
      InvalidConfigError,
    );
  });

  it("env override takes precedence over default path", () => {
    const cfg = loadConfig({
      path: ".vinctor/claude-code-hook.json",
      env: { VINCTOR_CLAUDE_CODE_HOOK_CONFIG: "test/fixtures/configs/valid.json" },
    });
    assert.equal(cfg.rules.length, 2);
  });
});

describe("config — v0.2.0 tool name extensions", () => {
  it("loads a WebFetch override config", () => {
    const cfg = loadConfig({ path: "test/fixtures/configs/webfetch-override.json", env: {} });
    assert.equal(cfg.rules[0]!.tool, "WebFetch");
    assert.equal(cfg.rules[0]!.action, "read");
  });
  it("loads a WebSearch rule", () => {
    const cfg = loadConfig({ path: "test/fixtures/configs/websearch-rule.json", env: {} });
    assert.equal(cfg.rules[0]!.tool, "WebSearch");
  });
  it("loads MCP rules with inputField", () => {
    const cfg = loadConfig({ path: "test/fixtures/configs/mcp-rules.json", env: {} });
    assert.equal(cfg.rules.length, 2);
    assert.equal(cfg.rules[0]!.tool, "mcp__filesystem__read_file");
    assert.equal(cfg.rules[0]!.inputField, "path");
    assert.equal(cfg.rules[1]!.inputField, "repo");
  });

  it("accepts an MCP rule whose server name contains an underscore (regression)", () => {
    const cfg = loadConfig({ path: "test/fixtures/configs/mcp-underscore-server.json", env: {} });
    assert.equal(cfg.rules[0]!.tool, "mcp__notion_internal__create_page");
  });

  it("rejects MCP tool name with empty server segment", () => {
    assert.throws(
      () => loadConfig({ path: "test/fixtures/configs/invalid-mcp-empty-server.json", env: {} }),
      InvalidConfigError,
    );
  });
  it("rejects MCP tool name with empty tool segment", () => {
    assert.throws(
      () => loadConfig({ path: "test/fixtures/configs/invalid-mcp-empty-tool.json", env: {} }),
      InvalidConfigError,
    );
  });
  it("rejects inputField containing characters outside [A-Za-z0-9_]", () => {
    assert.throws(
      () => loadConfig({ path: "test/fixtures/configs/invalid-input-field-bad-char.json", env: {} }),
      InvalidConfigError,
    );
  });
  it("rejects empty inputField", () => {
    assert.throws(
      () => loadConfig({ path: "test/fixtures/configs/invalid-input-field-empty.json", env: {} }),
      InvalidConfigError,
    );
  });
});

import { collectConfigErrors } from "../src/config.js";

describe("collectConfigErrors (collect-all)", () => {
  it("returns an empty array for a valid config object", () => {
    const errs = collectConfigErrors({
      version: 1,
      rules: [{ tool: "Bash", matchType: "exact", pattern: "npm test", action: "execute", resource: "ci/test" }],
    });
    assert.deepEqual(errs, []);
  });

  it("collects MULTIPLE errors across rules in one pass", () => {
    const errs = collectConfigErrors({
      version: 1,
      rules: [
        { tool: "Bash", matchType: "exact", pattern: "ok", action: "execute", resource: "ci/test" },
        { tool: "Bash", matchType: "exact", pattern: "x", action: "yell", resource: "y" },
        { tool: "Read", matchType: "glob", pattern: "x", action: "read", resource: "ci/*" },
        { tool: "mcp__x__y", matchType: "exact", pattern: "x", inputField: "bad field", action: "read", resource: "z" },
      ],
    });
    // rule 1: bad action; rule 2: wildcard resource; rule 3: bad inputField
    const fields = errs.map((e) => `${e.ruleIndex}.${e.field}`);
    assert.ok(fields.includes("1.action"));
    assert.ok(fields.includes("2.resource"));
    assert.ok(fields.includes("3.inputField"));
    assert.equal(errs.length, 3);
  });

  it("reports top-level errors with ruleIndex null", () => {
    assert.deepEqual(collectConfigErrors({ version: 2, rules: [] }), [
      { ruleIndex: null, field: "version", message: "unsupported config version: 2 (must be 1)" },
    ]);
    const notObj = collectConfigErrors([]);
    assert.equal(notObj[0]!.ruleIndex, null);
    assert.equal(notObj[0]!.field, null);
  });

  it("reports a non-array rules with ruleIndex null", () => {
    const errs = collectConfigErrors({ version: 1, rules: {} });
    assert.equal(errs.length, 1);
    assert.equal(errs[0]!.field, "rules");
  });
});

describe("loadConfig still throws on first error (unchanged)", () => {
  it("throws InvalidConfigError, not collect-all", () => {
    assert.throws(
      () => loadConfig({ path: "test/fixtures/configs/invalid-rule.json", env: {} }),
      InvalidConfigError,
    );
  });
});
