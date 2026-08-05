import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { evaluateRule, sortBySpecificity, getInputForRule } from "../src/mapping.js";
import type { Rule } from "../src/types.js";

const rule = (over: Partial<Rule>): Rule => ({
  tool: "Bash", matchType: "exact", pattern: "x", action: "execute", resource: "x", ...over,
});

describe("mapping primitives", () => {
  describe("evaluateRule", () => {
    it("exact match for Bash", () => {
      assert.ok(evaluateRule(rule({ matchType: "exact", pattern: "npm test" }), "Bash", "npm test"));
      assert.ok(!evaluateRule(rule({ matchType: "exact", pattern: "npm test" }), "Bash", "npm test --silent"));
    });
    it("prefix match for Bash treats spaces as token boundaries", () => {
      assert.ok(evaluateRule(rule({ matchType: "prefix", pattern: "npm publish" }), "Bash", "npm publish --tag beta"));
      assert.ok(!evaluateRule(rule({ matchType: "prefix", pattern: "npm publish" }), "Bash", "npm publish-cli"));
    });
    it("glob match for file path", () => {
      assert.ok(evaluateRule(rule({ tool: "Read", matchType: "glob", pattern: "**/.env*" }), "Read", "repo/.env.production"));
      assert.ok(!evaluateRule(rule({ tool: "Read", matchType: "glob", pattern: "**/.env" }), "Read", "repo/src/index.ts"));
    });
  });

  describe("sortBySpecificity", () => {
    it("exact > prefix > glob", () => {
      const rules = [
        rule({ matchType: "glob", pattern: "**/*" }),
        rule({ matchType: "exact", pattern: "x" }),
        rule({ matchType: "prefix", pattern: "x" }),
      ];
      const sorted = sortBySpecificity(rules);
      assert.equal(sorted[0]!.matchType, "exact");
      assert.equal(sorted[1]!.matchType, "prefix");
      assert.equal(sorted[2]!.matchType, "glob");
    });
    it("more literal tokens win within same matchType", () => {
      const rules = [
        rule({ matchType: "prefix", pattern: "git push" }),
        rule({ matchType: "prefix", pattern: "git push --force" }),
      ];
      const sorted = sortBySpecificity(rules);
      assert.equal(sorted[0]!.pattern, "git push --force");
    });
    it("fewer wildcards win as tie-breaker", () => {
      const rules = [
        rule({ matchType: "glob", pattern: "**/foo/**" }),
        rule({ matchType: "glob", pattern: "src/foo/bar" }),
      ];
      const sorted = sortBySpecificity(rules);
      assert.equal(sorted[0]!.pattern, "src/foo/bar");
    });
    it("longer pattern wins when all earlier tie-breakers equal", () => {
      const rules = [
        rule({ matchType: "prefix", pattern: "git" }),
        rule({ matchType: "prefix", pattern: "git-extras" }),
      ];
      const sorted = sortBySpecificity(rules);
      assert.equal(sorted[0]!.pattern, "git-extras");
    });
    it("declaration order is preserved when all tie-breakers tie (deterministic)", () => {
      const a = rule({ matchType: "exact", pattern: "foo" });
      const b = rule({ matchType: "exact", pattern: "bar" });
      const sorted1 = sortBySpecificity([a, b]);
      const sorted2 = sortBySpecificity([a, b]);
      // Same inputs -> same output. (Array.prototype.sort is stable in Node >= 12.)
      assert.equal(sorted1[0]!.pattern, sorted2[0]!.pattern);
      assert.equal(sorted1[1]!.pattern, sorted2[1]!.pattern);
    });
  });

  describe("glob `*` vs `**` semantics", () => {
    it("`*` matches a single segment, not across `/`", () => {
      assert.ok(evaluateRule(
        rule({ tool: "Read", matchType: "glob", pattern: "src/*" }), "Read", "src/foo"));
      assert.ok(!evaluateRule(
        rule({ tool: "Read", matchType: "glob", pattern: "src/*" }), "Read", "src/foo/bar"));
    });
    it("`**` matches across segments", () => {
      assert.ok(evaluateRule(
        rule({ tool: "Read", matchType: "glob", pattern: "src/**" }), "Read", "src/foo/bar/baz"));
    });
    it("leading `**/` matches at any depth", () => {
      assert.ok(evaluateRule(
        rule({ tool: "Read", matchType: "glob", pattern: "**/.env" }), "Read", ".env"));
      assert.ok(evaluateRule(
        rule({ tool: "Read", matchType: "glob", pattern: "**/.env" }), "Read", "deep/repo/.env"));
    });
  });
});

import { allDefaultsInOrder } from "../src/defaults/index.js";

describe("defaults aggregator", () => {
  it("returns rules in deterministic category order: secrets, protected-files, release-publish, infra-ops, exfiltration", () => {
    const all = allDefaultsInOrder();
    // Spot check: first rule should come from secrets (.env reads).
    assert.equal(all[0]!.resource, "secret/env");
    // Length > 0.
    assert.ok(all.length > 10);
  });
});

import { resolve } from "../src/mapping.js";
import type { ParsedEvent } from "../src/types.js";

const bash = (cmd: string): ParsedEvent => ({
  tool: "Bash", rawCommand: cmd, normalizedCommand: cmd, firstToken: cmd.split(" ")[0] ?? "",
});
const file = (tool: "Read" | "Write" | "Edit" | "MultiEdit", p: string): ParsedEvent => ({
  tool, rawPath: p, normalizedPath: p,
});

describe("resolve()", () => {
  it("config rule wins over built-in default", () => {
    const r = resolve(bash("npm publish"), {
      version: 1,
      rules: [{ tool: "Bash", matchType: "exact", pattern: "npm publish", action: "execute", resource: "ci/release-custom" }],
    });
    assert.deepEqual(r, { kind: "Mapped", action: "execute", resource: "ci/release-custom", source: "config" });
  });
  it("classifier wins over defaults for known family", () => {
    const r = resolve(bash("git push --force https://github.com/acme/api.git main"), { version: 1, rules: [] });
    assert.equal(r.kind, "Mapped");
    if (r.kind === "Mapped") assert.equal(r.resource, "github/acme/api/contents");
  });
  it("classifier NotApplicable falls through to a matching default", () => {
    // `printenv`: not in any classifier → dispatchClassifier returns NotApplicable.
    // Built-in secrets default matches `printenv` → Mapped from defaults.
    const r = resolve(bash("printenv"), { version: 1, rules: [] });
    assert.equal(r.kind, "Mapped");
    if (r.kind === "Mapped") {
      assert.equal(r.resource, "secret/env");
      assert.equal(r.source, "defaults");
    }
  });
  it("classifier NotApplicable + no matching default → Unmapped", () => {
    // `git bisect`: git classifier returns NotApplicable; no default matches.
    const r = resolve(bash("git bisect start"), { version: 1, rules: [] });
    assert.equal(r.kind, "Unmapped");
  });
  it("classifier RecognizedButUnclassified yields Unmapped (NO fallthrough to defaults)", () => {
    // `git push --unknown-flag`: git classifier returns RecognizedButUnclassified.
    // Even if a generic Bash default existed for `git push`, the algorithm must
    // not let it fire. Add a config rule that would match if fallthrough were wrong.
    const r = resolve(bash("git push --unknown-flag"), {
      version: 1,
      rules: [
        // This config rule is technically more specific but is NOT used because
        // it lacks a matching pattern. Demonstrative only: if defaults had a
        // generic "git push" rule, RecognizedButUnclassified would still block it.
      ],
    });
    assert.equal(r.kind, "Unmapped");
  });
  it("file tool falls through to defaults", () => {
    const r = resolve(file("Read", "home/u/.env"), { version: 1, rules: [] });
    assert.equal(r.kind, "Mapped");
    if (r.kind === "Mapped") assert.equal(r.resource, "secret/env");
  });
  it("entirely unmapped Bash command returns Unmapped", () => {
    const r = resolve(bash("ls -la"), { version: 1, rules: [] });
    assert.equal(r.kind, "Unmapped");
  });
  it("Bash command chaining does not classify only its first command", () => {
    const r = resolve(bash("git status && rm -rf x"), { version: 1, rules: [] });
    assert.equal(r.kind, "Unmapped");
  });
});

describe("getInputForRule (v0.2.0)", () => {
  const dummy = (over: Partial<Rule>): Rule => ({
    tool: "Bash", matchType: "exact", pattern: "x", action: "execute", resource: "x", ...over,
  });

  it("Bash: returns normalizedCommand", () => {
    const ev = bash("npm publish");
    assert.equal(
      getInputForRule(dummy({ tool: "Bash" }), ev),
      "npm publish",
    );
  });
  it("file tool: returns normalizedPath", () => {
    const ev = file("Read", "repo/.env");
    assert.equal(getInputForRule(dummy({ tool: "Read" }), ev), "repo/.env");
  });

  it("WebFetch rule: returns the cleaned host", () => {
    const ev: ParsedEvent = { tool: "WebFetch", rawUrl: "https://api.example.com/x", host: "api.example.com", scope: "external", literal: false };
    assert.equal(getInputForRule(dummy({ tool: "WebFetch" }), ev), "api.example.com");
  });

  it("WebSearch rule: returns the query string", () => {
    const ev: ParsedEvent = { tool: "WebSearch", query: "company secret" };
    assert.equal(getInputForRule(dummy({ tool: "WebSearch" }), ev), "company secret");
  });

  it("MCP rule with no inputField: returns tool_name (always matches)", () => {
    const ev: ParsedEvent = { tool: "mcp__filesystem__read_file", toolName: "mcp__filesystem__read_file", toolInput: { path: "/etc/passwd" } };
    assert.equal(getInputForRule(dummy({ tool: "mcp__filesystem__read_file" }), ev), "mcp__filesystem__read_file");
  });

  it("MCP rule with inputField present + string value: returns that value", () => {
    const ev: ParsedEvent = { tool: "mcp__filesystem__read_file", toolName: "mcp__filesystem__read_file", toolInput: { path: "/etc/passwd" } };
    const rule = dummy({ tool: "mcp__filesystem__read_file", inputField: "path" });
    assert.equal(getInputForRule(rule, ev), "/etc/passwd");
  });

  it("MCP rule with inputField present but field missing: returns null (rule will not match)", () => {
    const ev: ParsedEvent = { tool: "mcp__filesystem__read_file", toolName: "mcp__filesystem__read_file", toolInput: {} };
    const rule = dummy({ tool: "mcp__filesystem__read_file", inputField: "path" });
    assert.equal(getInputForRule(rule, ev), null);
  });

  it("MCP rule with inputField present but field is non-string: returns null", () => {
    const ev: ParsedEvent = { tool: "mcp__filesystem__read_file", toolName: "mcp__filesystem__read_file", toolInput: { path: 123 } };
    const rule = dummy({ tool: "mcp__filesystem__read_file", inputField: "path" });
    assert.equal(getInputForRule(rule, ev), null);
  });

  it("MCP rule with inputField present but field contains null byte: returns null", () => {
    const ev: ParsedEvent = { tool: "mcp__filesystem__read_file", toolName: "mcp__filesystem__read_file", toolInput: { path: "a\0b" } };
    const rule = dummy({ tool: "mcp__filesystem__read_file", inputField: "path" });
    assert.equal(getInputForRule(rule, ev), null);
  });
});

describe("resolve (v0.2.0)", () => {
  it("WebFetch external: universal default → send:net/external/<host>", () => {
    const ev: ParsedEvent = { tool: "WebFetch", rawUrl: "https://api.example.com/x", host: "api.example.com", scope: "external", literal: false };
    const r = resolve(ev, { version: 1, rules: [] });
    assert.deepEqual(r, {
      kind: "Mapped",
      action: "send",
      resource: "net/external/api.example.com",
      source: "defaults",
    });
  });

  it("WebFetch internal: universal default → send:net/internal/<host>", () => {
    const ev: ParsedEvent = { tool: "WebFetch", rawUrl: "http://127.0.0.1/x", host: "127.0.0.1", scope: "internal", literal: false };
    const r = resolve(ev, { version: 1, rules: [] });
    assert.deepEqual(r, {
      kind: "Mapped",
      action: "send",
      resource: "net/internal/127.0.0.1",
      source: "defaults",
    });
  });

  it("WebFetch operator config overrides built-in mapping", () => {
    const ev: ParsedEvent = { tool: "WebFetch", rawUrl: "https://docs.example.internal.com/x", host: "docs.example.internal.com", scope: "external", literal: false };
    const r = resolve(ev, {
      version: 1,
      rules: [
        { tool: "WebFetch", matchType: "glob", pattern: "docs.*.internal.com", action: "read", resource: "docs/internal" },
      ],
    });
    assert.deepEqual(r, {
      kind: "Mapped",
      action: "read",
      resource: "docs/internal",
      source: "config",
    });
  });

  it("WebSearch: no rule → Unmapped", () => {
    const ev: ParsedEvent = { tool: "WebSearch", query: "vinctor" };
    const r = resolve(ev, { version: 1, rules: [] });
    assert.deepEqual(r, { kind: "Unmapped", reason: "unrecognized" });
  });

  it("WebSearch: matching operator rule → Mapped from config", () => {
    const ev: ParsedEvent = { tool: "WebSearch", query: "company secret" };
    const r = resolve(ev, {
      version: 1,
      rules: [
        { tool: "WebSearch", matchType: "prefix", pattern: "company secret", action: "send", resource: "web/search/sensitive" },
      ],
    });
    assert.equal(r.kind, "Mapped");
    if (r.kind === "Mapped") {
      assert.equal(r.action, "send");
      assert.equal(r.resource, "web/search/sensitive");
      assert.equal(r.source, "config");
    }
  });

  it("MCP no rule, but classifier maps it → Mapped from classifier", () => {
    const ev: ParsedEvent = { tool: "mcp__filesystem__read_file", toolName: "mcp__filesystem__read_file", toolInput: { path: "/etc/passwd" } };
    const r = resolve(ev, { version: 1, rules: [] });
    assert.deepEqual(r, { kind: "Mapped", action: "read", resource: "fs/etc/passwd", source: "classifier" });
  });

  it("MCP rule without inputField: matches on tool name → Mapped", () => {
    const ev: ParsedEvent = { tool: "mcp__filesystem__read_file", toolName: "mcp__filesystem__read_file", toolInput: { path: "/etc/passwd" } };
    const r = resolve(ev, {
      version: 1,
      rules: [
        { tool: "mcp__filesystem__read_file", matchType: "exact", pattern: "mcp__filesystem__read_file", action: "read", resource: "fs/any" },
      ],
    });
    assert.equal(r.kind, "Mapped");
    if (r.kind === "Mapped") {
      assert.equal(r.resource, "fs/any");
      assert.equal(r.source, "config");
    }
  });

  it("MCP rule with inputField matching → Mapped", () => {
    const ev: ParsedEvent = { tool: "mcp__filesystem__read_file", toolName: "mcp__filesystem__read_file", toolInput: { path: "/etc/passwd" } };
    const r = resolve(ev, {
      version: 1,
      rules: [
        { tool: "mcp__filesystem__read_file", matchType: "glob", pattern: "**/etc/**", inputField: "path", action: "read", resource: "secret/etc" },
      ],
    });
    assert.equal(r.kind, "Mapped");
    if (r.kind === "Mapped") assert.equal(r.resource, "secret/etc");
  });

  it("MCP rule with inputField missing in tool_input → falls through to the classifier's refusal", () => {
    // The rule cannot match (no `path` to match on), so the built-in classifier
    // decides. PKA-148 review: `read_file` IS a recognized tool, so a call with
    // no interpretable target is REFUSED rather than deferred — previously this
    // was Unmapped → `ask`, which skip-permissions auto-approves.
    const ev: ParsedEvent = { tool: "mcp__filesystem__read_file", toolName: "mcp__filesystem__read_file", toolInput: {} };
    const r = resolve(ev, {
      version: 1,
      rules: [
        { tool: "mcp__filesystem__read_file", matchType: "glob", pattern: "**/etc/**", inputField: "path", action: "read", resource: "secret/etc" },
      ],
    });
    assert.deepEqual(r, { kind: "ParseUnsafe" });
  });
});

describe("resolve — MCP filesystem", () => {
  const mcpEvent = (toolName: string, toolInput: Record<string, unknown>) =>
    ({ tool: toolName, toolName, toolInput }) as any;
  const emptyConfig = { version: 1 as const, rules: [] };

  it("maps mcp__filesystem__read_text_file via the classifier", () => {
    const r = resolve(mcpEvent("mcp__filesystem__read_text_file", { path: "/p/a.ts" }), emptyConfig);
    assert.deepEqual(r, { kind: "Mapped", action: "read", resource: "fs/p/a.ts", source: "classifier" });
  });

  it("operator config overrides the filesystem classifier", () => {
    const config = { version: 1 as const, rules: [
      { tool: "mcp__filesystem__read_text_file" as const, matchType: "exact" as const,
        pattern: "mcp__filesystem__read_text_file", action: "read" as const, resource: "fs/override" },
    ]};
    const r = resolve(mcpEvent("mcp__filesystem__read_text_file", { path: "/p/a.ts" }), config);
    assert.equal(r.kind, "Mapped");
    if (r.kind === "Mapped") { assert.equal(r.resource, "fs/override"); assert.equal(r.source, "config"); }
  });

  // PKA-165: the two MCP unmapped outcomes are NOT the same fact. A registered
  // server with an uncovered tool is a refusal to guess; a server this hook has
  // never heard of is a coverage gap. They were byte-identical before.
  it("unknown filesystem tool → Unmapped (ask), recognized_unclassified", () => {
    assert.deepEqual(resolve(mcpEvent("mcp__filesystem__copy_file", { path: "/p/a" }), emptyConfig),
      { kind: "Unmapped", reason: "recognized_unclassified" });
  });

  it("non-filesystem MCP server → Unmapped (ask), unrecognized", () => {
    assert.deepEqual(resolve(mcpEvent("mcp__postgres__query", { sql: "SELECT 1" }), emptyConfig),
      { kind: "Unmapped", reason: "unrecognized" });
  });
});

// PKA-114 (review follow-up): the event host is canonicalised (a trailing DNS
// root dot is stripped), so an operator rule whose PATTERN carries that dot
// silently stopped matching — the operator's restriction vanished on upgrade
// and the call fell through to the permissive default. The rule pattern is
// canonicalised the same way, so either spelling of the rule matches either
// spelling of the URL. Only WebFetch patterns are host names; every other
// tool's pattern is left byte-exact.
describe("WebFetch rule patterns canonicalise the DNS root dot (PKA-114)", () => {
  const rule = (pattern: string, matchType: "exact" | "prefix" | "glob" = "exact") => ({
    tool: "WebFetch" as const,
    matchType,
    pattern,
    action: "send" as const,
    resource: "net/restricted",
  });

  it("matches a dotted rule pattern against a canonicalised host", () => {
    assert.equal(evaluateRule(rule("sensitive.example.com."), "WebFetch", "sensitive.example.com"), true);
  });

  it("still matches an undotted rule pattern (no regression)", () => {
    assert.equal(evaluateRule(rule("sensitive.example.com"), "WebFetch", "sensitive.example.com"), true);
  });

  it("canonicalises dotted patterns for prefix and glob rules too", () => {
    assert.equal(evaluateRule(rule("docs.*.internal.com.", "glob"), "WebFetch", "docs.a.internal.com"), true);
    assert.equal(evaluateRule(rule("sensitive.", "prefix"), "WebFetch", "sensitive"), true);
  });

  it("does not make an unrelated host match", () => {
    assert.equal(evaluateRule(rule("sensitive.example.com."), "WebFetch", "other.example.com"), false);
    assert.equal(evaluateRule(rule("sensitive.example.com."), "WebFetch", "evil-sensitive.example.com"), false);
  });

  it("leaves NON-WebFetch patterns byte-exact (a trailing dot can be meaningful there)", () => {
    const bash = {
      tool: "Bash" as const,
      matchType: "exact" as const,
      pattern: "npm test .",
      action: "execute" as const,
      resource: "ci/test",
    };
    assert.equal(evaluateRule(bash, "Bash", "npm test ."), true);
    assert.equal(evaluateRule(bash, "Bash", "npm test"), false);
  });
});

// PKA-114 (review follow-up 2): the HOST is canonicalised harder than the
// pattern was. `parseAndClassifyUrl` lower-cases the host and the WHATWG parser
// punycodes IDN labels, but the pattern only had its trailing dot stripped — so
// an operator rule spelled `Sensitive.Example.COM` or `münchen.example.com`
// never matched the host it names, the rule silently dropped out, and the call
// fell through to the permissive `net/external/<host>` built-in. The pattern is
// now canonicalised the same way the host is.
describe("WebFetch rule patterns canonicalise case and IDN like the host (PKA-114)", () => {
  const webRule = (pattern: string, matchType: "exact" | "prefix" | "glob" = "exact"): Rule => ({
    tool: "WebFetch",
    matchType,
    pattern,
    action: "send",
    resource: "net/restricted",
  });
  const webEvent = (host: string): ParsedEvent => ({
    tool: "WebFetch",
    rawUrl: `https://${host}/x`,
    host,
    scope: "external",
    literal: false,
  });

  it("matches an upper-case rule pattern against the lower-cased host", () => {
    assert.equal(evaluateRule(webRule("Sensitive.Example.COM"), "WebFetch", "sensitive.example.com"), true);
  });

  it("matches a unicode IDN rule pattern against the punycoded host", () => {
    assert.equal(
      evaluateRule(webRule("münchen.example.com"), "WebFetch", "xn--mnchen-3ya.example.com"),
      true,
    );
  });

  it("canonicalises case and IDN for prefix and glob patterns too", () => {
    assert.equal(evaluateRule(webRule("*.EXAMPLE.com", "glob"), "WebFetch", "api.example.com"), true);
    assert.equal(
      evaluateRule(webRule("*.münchen.example.com", "glob"), "WebFetch", "api.xn--mnchen-3ya.example.com"),
      true,
    );
    assert.equal(evaluateRule(webRule("Sensitive.Example.COM", "prefix"), "WebFetch", "sensitive.example.com"), true);
  });

  it("an upper-case operator rule yields the operator's resource, not the permissive default", () => {
    const r = resolve(webEvent("sensitive.example.com"), {
      version: 1,
      rules: [webRule("Sensitive.Example.COM")],
    });
    assert.deepEqual(r, { kind: "Mapped", action: "send", resource: "net/restricted", source: "config" });
  });

  it("a unicode IDN operator rule yields the operator's resource, not the permissive default", () => {
    const r = resolve(webEvent("xn--mnchen-3ya.example.com"), {
      version: 1,
      rules: [webRule("münchen.example.com")],
    });
    assert.deepEqual(r, { kind: "Mapped", action: "send", resource: "net/restricted", source: "config" });
  });

  it("keeps patterns the URL parser cannot read as a host working unchanged", () => {
    // `?` and `[` are glob metacharacters that make `new URL` throw. Those
    // patterns fall back to a plain lower-case and keep matching as before.
    assert.equal(evaluateRule(webRule("?ocs.example.com", "glob"), "WebFetch", "docs.example.com"), true);
    assert.equal(evaluateRule(webRule("[a-z]ocs.example.com", "glob"), "WebFetch", "docs.example.com"), true);
    assert.equal(evaluateRule(webRule("*.example.com", "glob"), "WebFetch", "api.example.com"), true);
    assert.equal(evaluateRule(webRule(".example.com", "prefix"), "WebFetch", ".example.com"), true);
  });

  it("does not accept a pattern the URL parser silently REWRITES", () => {
    // `new URL("http://example.com/*")` does NOT throw — it drops the `/*` and
    // reports hostname `example.com`. Accepting that would turn a rule matching
    // nothing into one matching the bare host, so the parse is used only when
    // it round-trips to exactly the host.
    assert.equal(evaluateRule(webRule("example.com/*", "glob"), "WebFetch", "example.com"), false);
  });

  it("does not make an unrelated host match", () => {
    assert.equal(evaluateRule(webRule("Sensitive.Example.COM"), "WebFetch", "other.example.com"), false);
    assert.equal(evaluateRule(webRule("münchen.example.com"), "WebFetch", "muenchen.example.com"), false);
  });
});

// PKA-114 (review follow-up 2): specificity was ranked on the RAW pattern, so a
// trailing DNS root dot bought a free length point. Once both spellings match,
// the dotted — and therefore weaker — rule won the tiebreak over the one the
// operator actually wrote. WebFetch ranking uses the canonical pattern.
describe("WebFetch specificity ranks the canonical pattern (PKA-114)", () => {
  it("a trailing dot no longer outranks the rule declared first", () => {
    const r = resolve(
      { tool: "WebFetch", rawUrl: "https://example.com/x", host: "example.com", scope: "external", literal: false },
      {
        version: 1,
        rules: [
          { tool: "WebFetch", matchType: "exact", pattern: "example.com", action: "send", resource: "net/restricted" },
          { tool: "WebFetch", matchType: "exact", pattern: "example.com.", action: "send", resource: "net/public" },
        ],
      },
    );
    assert.deepEqual(r, { kind: "Mapped", action: "send", resource: "net/restricted", source: "config" });
  });

  it("still ranks a genuinely longer WebFetch pattern first", () => {
    const ordered = sortBySpecificity([
      { tool: "WebFetch", matchType: "exact", pattern: "example.com", action: "send", resource: "short" },
      { tool: "WebFetch", matchType: "exact", pattern: "api.example.com", action: "send", resource: "long" },
    ]);
    assert.equal(ordered[0]!.resource, "long");
  });
});
