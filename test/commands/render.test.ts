import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { renderValidateText, renderExplainText } from "../../src/commands/render.js";
import type { ExplainResult, ValidateResult } from "../../src/types.js";

describe("renderValidateText", () => {
  it("valid → a ✓ line with the rule count", () => {
    const res: ValidateResult = { command: "validate", configPath: "c.json", ok: true, ruleCount: 3, errors: [] };
    const out = renderValidateText(res);
    assert.match(out, /✓/);
    assert.match(out, /3 rule/);
  });

  it("absent → shows the note", () => {
    const res: ValidateResult = { command: "validate", configPath: "c.json", ok: true, ruleCount: 0, errors: [], note: "no config file; built-in defaults only" };
    assert.match(renderValidateText(res), /built-in defaults only/);
  });

  it("invalid → one line per error with rule index and field", () => {
    const res: ValidateResult = {
      command: "validate", configPath: "c.json", ok: false, ruleCount: 2,
      errors: [
        { ruleIndex: 0, field: "action", message: "rules[0].action invalid: yell" },
        { ruleIndex: 1, field: "resource", message: "rules[1].resource may not contain wildcards" },
      ],
    };
    const out = renderValidateText(res);
    assert.match(out, /✗/);
    assert.match(out, /rules\[0\]\.action/);
    assert.match(out, /rules\[1\]\.resource/);
  });
});

describe("renderExplainText", () => {
  it("mapped → shows tool, decision, action, resource, source", () => {
    const res: ExplainResult = { command: "explain", tool: "Bash", matchInput: "npm publish", decision: "mapped", alsoRequires: [], action: "deploy", resource: "pkg/npm/left-pad", source: "classifier", rule: null, shadowedRules: [], builtinOutcome: null };
    const out = renderExplainText(res);
    assert.match(out, /Bash/);
    assert.match(out, /deploy/);
    assert.match(out, /pkg\/npm\/left-pad/);
    assert.match(out, /classifier/);
  });

  it("mapped multi-effect → lists every pair the hook would enforce (PKA-145)", () => {
    const res: ExplainResult = {
      command: "explain", tool: "mcp__filesystem__move_file", matchInput: "mcp__filesystem__move_file",
      decision: "mapped", action: "write", resource: "fs/tmp/allowed.txt", source: "classifier", rule: null,
      shadowedRules: [], builtinOutcome: null,
      alsoRequires: [
        { action: "read", resource: "fs/repo/private.txt" },
        { action: "delete", resource: "fs/repo/private.txt" },
      ],
    };
    const out = renderExplainText(res);
    assert.match(out, /read.*fs\/repo\/private\.txt/);
    assert.match(out, /delete.*fs\/repo\/private\.txt/);
    assert.match(out, /3 .*calls|all of them permit/i);
  });

  it("unmapped → says unmapped / ask", () => {
    const res: ExplainResult = { command: "explain", tool: "WebSearch", matchInput: "weather", decision: "unmapped", reason: "unrecognized", action: null, resource: null, source: null, rule: null, shadowedRules: [], builtinOutcome: null };
    assert.match(renderExplainText(res), /unmapped|ask/i);
  });

  it("parse_error → shows the code", () => {
    const res: ExplainResult = { command: "explain", decision: "parse_error", errorCode: "parse_unsafe", message: "null byte" };
    assert.match(renderExplainText(res), /parse_unsafe/);
  });

  it("config_error → lists config errors", () => {
    const res: ExplainResult = { command: "explain", decision: "config_error", configPath: "c.json", errors: [{ ruleIndex: 0, field: "action", message: "bad" }] };
    assert.match(renderExplainText(res), /config/i);
  });
});
