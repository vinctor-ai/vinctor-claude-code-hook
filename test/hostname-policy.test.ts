import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { resolve } from "../src/mapping.js";
import { parseEvent } from "../src/parser.js";
import type { HookConfig } from "../src/types.js";

/**
 * PKA-128: VINCTOR_NET_HOSTNAME_POLICY = name | strict.
 *
 * `name` (the default, and the behaviour when the variable is unset or holds
 * anything else) must be byte-for-byte what shipped before this feature.
 *
 * `strict` withholds the universal `net/<scope>/<host>` built-in for exactly
 * one case — a host that is not a literal IP AND classifies external — because
 * that is the one case the hook cannot account for: a public NAME whose
 * resolved destination it never sees. An operator rule still authorizes such a
 * host, because operator config is consulted before the built-in.
 */
const EMPTY: HookConfig = { version: 1, rules: [] };

const fetchEvent = (url: string) =>
  parseEvent({
    hook_event_name: "PreToolUse",
    tool_name: "WebFetch",
    tool_input: { url },
  });

const map = (url: string, policy?: string, config: HookConfig = EMPTY) =>
  resolve(fetchEvent(url), config, undefined, { hostnamePolicy: policy });

describe("hostname policy — default `name` is unchanged (PKA-128)", () => {
  for (const policy of [undefined, "name", "", "NAME", "nonsense"]) {
    it(`policy=${JSON.stringify(policy)} maps a public hostname to net/external`, () => {
      const result = map("https://example.com/x", policy);
      assert.equal(result.kind, "Mapped");
      assert.equal(result.kind === "Mapped" && result.resource, "net/external/example.com");
    });
  }

  it("an unknown policy value does NOT silently enable strict", () => {
    // A typo must not turn enforcement on or off by surprise; unknown values
    // are the documented default.
    const result = map("https://example.com/x", "strictly");
    assert.equal(result.kind === "Mapped" && result.resource, "net/external/example.com");
  });
});

describe("hostname policy — `strict` withholds only the unaccountable case (PKA-128)", () => {
  it("blocks a public hostname that no operator rule names", () => {
    const result = map("https://example.com/x", "strict");
    assert.equal(result.kind, "Blocked");
    assert.equal(result.kind === "Blocked" && result.reason, "hostname_not_literal");
  });

  it("blocks the trailing-dot spelling of the same name", () => {
    assert.equal(map("https://example.com./x", "strict").kind, "Blocked");
  });

  it("still maps every literal IP spelling", () => {
    for (const url of [
      "https://1.2.3.4/x",
      "https://[2606:4700:4700::1111]/x",
      "https://2130706433/x",
      "https://0x7f000001/x",
      "https://[::ffff:169.254.169.254]/x",
      "https://127.0.0.1/x",
    ]) {
      assert.equal(map(url, "strict").kind, "Mapped", url);
    }
  });

  it("still maps reserved internal NAMES — an external grant never covered them", () => {
    for (const url of [
      "http://localhost:8080/health",
      "http://printer.local/",
      "http://svc.internal/",
      "http://api.localhost/",
    ]) {
      const result = map(url, "strict");
      assert.equal(result.kind, "Mapped", url);
      assert.ok(
        result.kind === "Mapped" && result.resource.startsWith("net/internal/"),
        `${url} did not map under strict`,
      );
    }
  });

  it("an operator rule still authorizes a named host under strict", () => {
    const config: HookConfig = {
      version: 1,
      rules: [
        {
          tool: "WebFetch",
          matchType: "exact",
          pattern: "example.com",
          action: "send",
          resource: "net/approved/example.com",
        },
      ],
    };
    const result = map("https://example.com/x", "strict", config);
    assert.equal(result.kind, "Mapped");
    assert.equal(result.kind === "Mapped" && result.resource, "net/approved/example.com");
    assert.equal(result.kind === "Mapped" && result.source, "config");
  });

  it("a rule for a DIFFERENT host does not rescue an unnamed one", () => {
    const config: HookConfig = {
      version: 1,
      rules: [
        {
          tool: "WebFetch",
          matchType: "exact",
          pattern: "allowed.example.com",
          action: "send",
          resource: "net/approved",
        },
      ],
    };
    assert.equal(map("https://evil.example.com/x", "strict", config).kind, "Blocked");
  });

  it("leaves non-WebFetch tools alone", () => {
    const event = parseEvent({
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: "npm test" },
    });
    const result = resolve(event, EMPTY, undefined, { hostnamePolicy: "strict" });
    assert.notEqual(result.kind, "Blocked");
  });
});
