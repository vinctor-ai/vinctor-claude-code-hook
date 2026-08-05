import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runExplain } from "../../src/commands/explain.js";

function reader(files: Record<string, string>) {
  return (path: string): string => {
    if (!(path in files)) {
      const e = new Error(`ENOENT: ${path}`) as NodeJS.ErrnoException;
      e.code = "ENOENT";
      throw e;
    }
    return files[path]!;
  };
}

const event = (o: unknown) => JSON.stringify(o);

describe("runExplain", () => {
  // PKA-145: explain's job is to show what the hook would actually do. For a
  // compound operation that is now SEVERAL enforce calls, so reporting the
  // primary pair alone would make `explain` lie about a denial an operator is
  // trying to debug.
  it("move_file → mapped, with the full required set", () => {
    const res = runExplain({
      eventPath: "e.json",
      configPath: "__none__",
      env: {},
      readFile: reader({
        "e.json": event({
          hook_event_name: "PreToolUse",
          tool_name: "mcp__filesystem__move_file",
          tool_input: { source: "/repo/private.txt", destination: "/tmp/allowed.txt" },
        }),
      }),
    });
    assert.equal(res.decision, "mapped");
    if (res.decision !== "mapped") throw new Error("unreachable");
    assert.equal(res.action, "write");
    assert.equal(res.resource, "fs/tmp/allowed.txt");
    assert.deepEqual(res.alsoRequires, [
      { action: "read", resource: "fs/repo/private.txt" },
      { action: "delete", resource: "fs/repo/private.txt" },
    ]);
  });

  it("a single-effect call reports no extra requirements", () => {
    const res = runExplain({
      eventPath: "e.json",
      configPath: "__none__",
      env: {},
      readFile: reader({
        "e.json": event({
          hook_event_name: "PreToolUse",
          tool_name: "mcp__filesystem__write_file",
          tool_input: { path: "/p/a.txt", content: "x" },
        }),
      }),
    });
    assert.equal(res.decision, "mapped");
    if (res.decision !== "mapped") throw new Error("unreachable");
    assert.deepEqual(res.alsoRequires, []);
  });

  it("Bash docker push → mapped via classifier", () => {
    const res = runExplain({
      eventPath: "e.json",
      configPath: "__none__",
      env: {},
      readFile: reader({ "e.json": event({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "docker push docker.io/acme/api:1.4.2" } }) }),
    });
    assert.equal(res.decision, "mapped");
    if (res.decision !== "mapped") throw new Error("unreachable");
    assert.equal(res.action, "deploy");
    assert.equal(res.resource, "container/docker.io/acme/api");
    assert.equal(res.source, "classifier");
    assert.equal(res.matchInput, "docker push docker.io/acme/api:1.4.2");
    assert.equal(res.rule, null);
  });

  it("Bash npm publish → mapped via classifier, name from the event cwd's package.json", () => {
    const dir = mkdtempSync(join(tmpdir(), "vinctor-explain-npm-"));
    try {
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "left-pad", version: "1.0.0" }));
      const res = runExplain({
        eventPath: "e.json",
        configPath: "__none__",
        env: {},
        readFile: reader({ "e.json": event({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd: dir, tool_input: { command: "npm publish --tag beta" } }) }),
      });
      assert.equal(res.decision, "mapped");
      if (res.decision !== "mapped") throw new Error("unreachable");
      assert.equal(res.action, "deploy");
      assert.equal(res.resource, "pkg/npm/left-pad");
      assert.equal(res.source, "classifier");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("cat .env → mapped via classifier", () => {
    const res = runExplain({
      eventPath: "e.json",
      configPath: "__none__",
      env: {},
      readFile: reader({ "e.json": event({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "cat .env" } }) }),
    });
    assert.equal(res.decision, "mapped");
    if (res.decision !== "mapped") throw new Error("unreachable");
    assert.equal(res.source, "classifier");
    assert.equal(res.resource, "secret/env");
  });

  it("config rule wins → mapped via config with the rule echoed", () => {
    const res = runExplain({
      eventPath: "e.json",
      configPath: "c.json",
      env: {},
      readFile: reader({
        "e.json": event({ hook_event_name: "PreToolUse", tool_name: "WebSearch", tool_input: { query: "salary bands" } }),
        "c.json": JSON.stringify({ version: 1, rules: [
          { tool: "WebSearch", matchType: "prefix", pattern: "salary", action: "send", resource: "web/search/sensitive" },
        ] }),
      }),
    });
    assert.equal(res.decision, "mapped");
    if (res.decision !== "mapped") throw new Error("unreachable");
    assert.equal(res.source, "config");
    assert.equal(res.resource, "web/search/sensitive");
    assert.equal(res.rule?.pattern, "salary");
  });

  it("unmapped → decision unmapped, nulls", () => {
    const res = runExplain({
      eventPath: "e.json",
      configPath: "__none__",
      env: {},
      readFile: reader({ "e.json": event({ hook_event_name: "PreToolUse", tool_name: "WebSearch", tool_input: { query: "weather" } }) }),
    });
    assert.equal(res.decision, "unmapped");
    if (res.decision !== "unmapped") throw new Error("unreachable");
    assert.equal(res.action, null);
    assert.equal(res.matchInput, "weather");
  });

  it("malformed event → parse_error", () => {
    const res = runExplain({
      eventPath: "e.json",
      configPath: "__none__",
      env: {},
      readFile: reader({ "e.json": event({ hook_event_name: "PreToolUse" }) }),
    });
    assert.equal(res.decision, "parse_error");
    if (res.decision !== "parse_error") throw new Error("unreachable");
    assert.equal(res.errorCode, "malformed_payload");
  });

  it("null byte in Bash command → parse_error parse_unsafe", () => {
    const res = runExplain({
      eventPath: "e.json",
      configPath: "__none__",
      env: {},
      // The \0 is a real NUL byte in the command string, which parseEvent rejects.
      readFile: reader({ "e.json": event({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "cat\0.env" } }) }),
    });
    assert.equal(res.decision, "parse_error");
    if (res.decision !== "parse_error") throw new Error("unreachable");
    assert.equal(res.errorCode, "parse_unsafe");
  });

  it("config rule wins among MULTIPLE matching rules → most specific (G6)", () => {
    const res = runExplain({
      eventPath: "e.json",
      configPath: "c.json",
      env: {},
      readFile: reader({
        "e.json": event({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm publish --tag beta" } }),
        "c.json": JSON.stringify({ version: 1, rules: [
          { tool: "Bash", matchType: "prefix", pattern: "npm publish", action: "deploy", resource: "broad/npm" },
          { tool: "Bash", matchType: "exact", pattern: "npm publish --tag beta", action: "deploy", resource: "specific/npm" },
        ] }),
      }),
    });
    assert.equal(res.decision, "mapped");
    if (res.decision !== "mapped") throw new Error("unreachable");
    assert.equal(res.source, "config");
    assert.equal(res.resource, "specific/npm");
    assert.equal(res.rule?.matchType, "exact");
  });

  it("MCP event without inputField → matchInput is the tool name (G7)", () => {
    const res = runExplain({
      eventPath: "e.json",
      configPath: "__none__",
      env: {},
      readFile: reader({ "e.json": event({ hook_event_name: "PreToolUse", tool_name: "mcp__notion__create_page", tool_input: { title: "x" } }) }),
    });
    assert.equal(res.decision, "unmapped");
    if (res.decision !== "unmapped") throw new Error("unreachable");
    assert.equal(res.matchInput, "mcp__notion__create_page");
  });

  it("file-tool matchInput is the normalized path; WebFetch matchInput is the host (G8)", () => {
    const fileRes = runExplain({
      eventPath: "f.json",
      configPath: "__none__",
      env: {},
      readFile: reader({ "f.json": event({ hook_event_name: "PreToolUse", cwd: "/repo", tool_name: "Read", tool_input: { file_path: "./.env" } }) }),
    });
    if (fileRes.decision === "parse_error" || fileRes.decision === "config_error") throw new Error("unreachable");
    assert.equal(fileRes.matchInput, "repo/.env");

    const webRes = runExplain({
      eventPath: "w.json",
      configPath: "__none__",
      env: {},
      readFile: reader({ "w.json": event({ hook_event_name: "PreToolUse", tool_name: "WebFetch", tool_input: { url: "https://user:pass@api.example.com/v1?token=x" } }) }),
    });
    if (webRes.decision === "parse_error" || webRes.decision === "config_error") throw new Error("unreachable");
    assert.equal(webRes.matchInput, "api.example.com");
  });

  it("invalid config → config_error with errors", () => {
    const res = runExplain({
      eventPath: "e.json",
      configPath: "c.json",
      env: {},
      readFile: reader({
        "e.json": event({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm publish" } }),
        "c.json": JSON.stringify({ version: 1, rules: [{ tool: "Bash", matchType: "exact", pattern: "x", action: "yell", resource: "y" }] }),
      }),
    });
    assert.equal(res.decision, "config_error");
    if (res.decision !== "config_error") throw new Error("unreachable");
    assert.ok(res.errors.length >= 1);
  });

  it("event file missing → throws (caller error, CLI maps to exit 2)", () => {
    assert.throws(
      () => runExplain({ eventPath: "missing.json", configPath: "__none__", env: {}, readFile: reader({}) }),
      /ENOENT/,
    );
  });
});

describe("runExplain — event content via eventRaw (stdin path)", () => {
  it("accepts eventRaw instead of a file path", () => {
    const res = runExplain({
      eventRaw: event({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "docker push docker.io/acme/api:1.4.2" } }),
      configPath: "__none__",
      env: {},
      readFile: reader({}),
    });
    assert.equal(res.decision, "mapped");
    if (res.decision !== "mapped") throw new Error("unreachable");
    assert.equal(res.action, "deploy");
    assert.equal(res.resource, "container/docker.io/acme/api");
  });

  it("eventRaw wins and no file is read", () => {
    const res = runExplain({
      eventRaw: event({ hook_event_name: "PreToolUse", tool_name: "mcp__github__merge_pull_request", tool_input: { owner: "a", repo: "b", pullNumber: 1 } }),
      configPath: "__none__",
      env: {},
      readFile: () => { throw new Error("must not read a file when eventRaw is given"); },
    });
    assert.equal(res.decision, "mapped");
    if (res.decision !== "mapped") throw new Error("unreachable");
    assert.equal(res.action, "deploy");
    assert.equal(res.resource, "github/a/b/pr");
  });

  it("throws when neither eventPath nor eventRaw is given", () => {
    assert.throws(
      () => runExplain({ configPath: "__none__", env: {}, readFile: reader({}) }),
      /requires an event/,
    );
  });
});
