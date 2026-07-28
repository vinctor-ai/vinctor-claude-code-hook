import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { homedir } from "node:os";
import { readFileSync } from "node:fs";
import { parseEvent } from "../src/parser.js";
import { MalformedPayloadError, ParseUnsafeError } from "../src/errors.js";

const FIX = "test/fixtures/events";
const load = (name: string) => JSON.parse(readFileSync(`${FIX}/${name}`, "utf8"));

describe("parser — Bash", () => {
  it("trims and collapses whitespace, records first token", () => {
    const parsed = parseEvent(load("bash-npm-publish.json"));
    assert.equal(parsed.tool, "Bash");
    if (parsed.tool !== "Bash") throw new Error("unreachable");
    assert.equal(parsed.rawCommand, "  npm   publish   --tag beta  ");
    assert.equal(parsed.normalizedCommand, "npm publish --tag beta");
    assert.equal(parsed.firstToken, "npm");
  });

  it("preserves newlines for the shell control-operator guard", () => {
    const parsed = parseEvent({
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: "git   status\nrm -rf ~/x" },
    });
    if (parsed.tool !== "Bash") throw new Error("unreachable");
    assert.equal(parsed.normalizedCommand, "git status\nrm -rf ~/x");
  });

  it("captures the event cwd (classifiers may resolve command context from it)", () => {
    const parsed = parseEvent(load("bash-npm-publish.json"));
    if (parsed.tool !== "Bash") throw new Error("unreachable");
    assert.equal(parsed.cwd, "/repo");
  });

  it("non-string / null-byte cwd is ignored (undefined)", () => {
    const base = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } };
    const p1 = parseEvent({ ...base, cwd: 42 });
    if (p1.tool !== "Bash") throw new Error("unreachable");
    assert.equal(p1.cwd, undefined);
    const p2 = parseEvent({ ...base, cwd: "/re\0po" });
    if (p2.tool !== "Bash") throw new Error("unreachable");
    assert.equal(p2.cwd, undefined);
  });

  it("throws ParseUnsafeError on null byte", () => {
    assert.throws(
      () => parseEvent({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm\0publish" } }),
      ParseUnsafeError,
    );
  });

  it("empty command after normalization is MalformedPayloadError", () => {
    assert.throws(
      () => parseEvent({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "   " } }),
      MalformedPayloadError,
    );
  });
});

describe("parser — file tools", () => {
  it("resolves leading ./ against explicit cwd", () => {
    const parsed = parseEvent(load("read-env.json"));
    assert.equal(parsed.tool, "Read");
    if (parsed.tool !== "Read") throw new Error("unreachable");
    assert.equal(parsed.rawPath, "./.env");
    assert.equal(parsed.normalizedPath, "repo/.env");
  });

  it("expands leading ~ to the home directory", () => {
    const parsed = parseEvent({
      hook_event_name: "PreToolUse",
      cwd: "/repo",
      tool_name: "Read",
      tool_input: { file_path: "~/.ssh/id_rsa" },
    });
    if (parsed.tool !== "Read" && parsed.tool !== "Write" && parsed.tool !== "Edit" && parsed.tool !== "MultiEdit") throw new Error("unreachable");
    const expected = homedir().replace(/^\/+/, "") + "/.ssh/id_rsa";
    assert.equal(parsed.normalizedPath, expected);
  });

  it("resolves .. against the working directory", () => {
    const parsed = parseEvent({
      hook_event_name: "PreToolUse",
      cwd: "/repo/src",
      tool_name: "Edit",
      tool_input: { file_path: "../package.json" },
    });
    if (parsed.tool !== "Read" && parsed.tool !== "Write" && parsed.tool !== "Edit" && parsed.tool !== "MultiEdit") throw new Error("unreachable");
    assert.equal(parsed.normalizedPath, "repo/package.json");
  });

  it("collapses repeated slashes", () => {
    const parsed = parseEvent({
      hook_event_name: "PreToolUse",
      cwd: "/repo",
      tool_name: "Read",
      tool_input: { file_path: "///etc///passwd" },
    });
    if (parsed.tool !== "Read" && parsed.tool !== "Write" && parsed.tool !== "Edit" && parsed.tool !== "MultiEdit") throw new Error("unreachable");
    assert.equal(parsed.normalizedPath, "etc/passwd");
  });

  it("throws ParseUnsafeError on null byte in path", () => {
    assert.throws(
      () => parseEvent({ hook_event_name: "PreToolUse", cwd: "/repo", tool_name: "Read", tool_input: { file_path: "a\0b" } }),
      ParseUnsafeError,
    );
  });
});

describe("parser — malformed events", () => {
  it("missing tool_name throws MalformedPayloadError", () => {
    assert.throws(() => parseEvent(load("malformed.json")), MalformedPayloadError);
  });

  it("unsupported tool_name (e.g., Glob) throws MalformedPayloadError", () => {
    assert.throws(
      () => parseEvent({ hook_event_name: "PreToolUse", tool_name: "Glob", tool_input: {} }),
      MalformedPayloadError,
    );
  });
});

describe("parser — WebFetch", () => {
  it("parses external URL, classifies, strips query/fragment from host", () => {
    const parsed = parseEvent(load("webfetch-external.json"));
    assert.equal(parsed.tool, "WebFetch");
    if (parsed.tool !== "WebFetch") throw new Error("unreachable");
    assert.equal(parsed.rawUrl, "https://api.example.com/v1/data?token=secret&foo=bar#section");
    assert.equal(parsed.host, "api.example.com");
    assert.equal(parsed.scope, "external");
  });
  it("parses internal URL", () => {
    const parsed = parseEvent(load("webfetch-internal.json"));
    if (parsed.tool !== "WebFetch") throw new Error("unreachable");
    assert.equal(parsed.host, "127.0.0.1");
    assert.equal(parsed.scope, "internal");
  });
  it("throws ParseUnsafeError on unparseable URL", () => {
    assert.throws(() => parseEvent(load("webfetch-bad-url.json")), ParseUnsafeError);
  });
  it("throws MalformedPayloadError when tool_input.url is missing", () => {
    assert.throws(
      () => parseEvent({
        hook_event_name: "PreToolUse",
        tool_name: "WebFetch",
        tool_input: {},
      }),
      MalformedPayloadError,
    );
  });
});

describe("parser — WebSearch", () => {
  it("parses a WebSearch event", () => {
    const parsed = parseEvent(load("websearch.json"));
    assert.equal(parsed.tool, "WebSearch");
    if (parsed.tool !== "WebSearch") throw new Error("unreachable");
    assert.equal(parsed.query, "vinctor runtime authorization");
  });
  it("throws MalformedPayloadError when tool_input.query is missing", () => {
    assert.throws(
      () => parseEvent({
        hook_event_name: "PreToolUse",
        tool_name: "WebSearch",
        tool_input: {},
      }),
      MalformedPayloadError,
    );
  });
});

describe("parser — MCP", () => {
  it("parses an MCP filesystem event", () => {
    const parsed = parseEvent(load("mcp-filesystem-read.json"));
    assert.equal(parsed.tool, "mcp__filesystem__read_file");
    if (!parsed.tool.startsWith("mcp__")) throw new Error("unreachable");
    // MCPParsed branch
    if ("toolInput" in parsed) {
      assert.equal(parsed.toolName, "mcp__filesystem__read_file");
      assert.deepEqual(parsed.toolInput, { path: "/etc/passwd" });
    } else {
      throw new Error("expected MCPParsed branch");
    }
  });

  it("parses an MCP github event with multiple tool_input fields", () => {
    const parsed = parseEvent(load("mcp-github-issue.json"));
    if (!("toolInput" in parsed)) throw new Error("expected MCPParsed branch");
    assert.equal(parsed.toolName, "mcp__github__create_issue");
    assert.equal(parsed.toolInput.owner, "pkachuc");
    assert.equal(parsed.toolInput.repo, "vinctor-claude-code-hook");
  });

  it("rejects mcp__ prefix with empty server or tool segment", () => {
    assert.throws(
      () => parseEvent({
        hook_event_name: "PreToolUse",
        tool_name: "mcp____foo",
        tool_input: {},
      }),
      MalformedPayloadError,
    );
    assert.throws(
      () => parseEvent({
        hook_event_name: "PreToolUse",
        tool_name: "mcp__server__",
        tool_input: {},
      }),
      MalformedPayloadError,
    );
  });

  it("rejects non-mcp__ tool_name that is unsupported", () => {
    assert.throws(
      () => parseEvent({
        hook_event_name: "PreToolUse",
        tool_name: "Glob",
        tool_input: {},
      }),
      MalformedPayloadError,
    );
  });

  it("accepts an MCP server name containing an underscore (regression)", () => {
    const parsed = parseEvent({
      hook_event_name: "PreToolUse",
      tool_name: "mcp__notion_internal__create_page",
      tool_input: { title: "x" },
    });
    assert.equal(parsed.tool, "mcp__notion_internal__create_page");
    if (!("toolInput" in parsed)) throw new Error("expected MCPParsed branch");
    assert.equal(parsed.toolName, "mcp__notion_internal__create_page");
  });
});
