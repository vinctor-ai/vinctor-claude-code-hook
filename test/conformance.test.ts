import { describe, it, before, after } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEvent } from "../src/parser.js";
import { resolve } from "../src/mapping.js";
import type { HookConfig } from "../src/types.js";

// Conformance against the Vinctor Action Taxonomy canon (vinctor-conformance).
//
// For every vendored fixture this suite constructs the hook's own NATIVE
// PreToolUse input for `(family, operation, params)`, runs the REAL parse +
// resolve pipeline (built-ins only, no operator config), and asserts the
// mapper's `(action, resource)` equals the canon's `expected`. It then emits
// `test/conformance/result.json` in the matrix format consumed by
// vinctor-conformance's `tools/matrix.mjs`.
//
// All four canon families (shell, github, filesystem, slack) are applicable
// to this adapter: shell via the Bash classifiers, the rest via the MCP
// classifiers. There are no non-applicable families to skip in canon v1.

type Fixture = {
  id: string;
  family: "filesystem" | "github" | "shell" | "slack";
  operation: string;
  params: Record<string, unknown>;
  expected: { action: string; resource: string };
};

type Vendored = { fixtures_version: number; source: string; fixtures: Fixture[] };

type ResultEntry = {
  id: string;
  status: "agrees" | "disagrees" | "unmapped";
  got?: { action: string; resource: string };
};

const FIXTURES_URL = new URL("../../test/conformance/fixtures.json", import.meta.url);
const RESULT_URL = new URL("../../test/conformance/result.json", import.meta.url);

const vendored = JSON.parse(readFileSync(FIXTURES_URL, "utf8")) as Vendored;
const EMPTY_CONFIG: HookConfig = { version: 1, rules: [] };

// ---------------------------------------------------------------------------
// Native input construction.
//
// The canon's `params` are language-neutral; each builder produces the input
// this adapter would actually see from Claude Code for that operation. Two
// notes on deliberate choices:
//
// - `git push`: the hook classifies from the command text alone (no repo
//   config access), so the native spelling that carries the push remote is
//   the explicit-URL form `git push <github-url> <branch>`. The `remote`
//   param ("origin") is contextual per the canon README; a bare remote NAME
//   is not resolvable context-free and the classifier abstains on it.
// - `npm publish`: the package name is not part of the command; natively it
//   comes from `package.json` in the event's `cwd`, which is how the
//   classifier resolves it. The builder materializes that directory.
// ---------------------------------------------------------------------------

const str = (v: unknown): string => String(v);

let npmPublishDirs: Map<string, string>;
let scratchRoots: string[] = [];

function npmPublishCwd(name: string): string {
  let dir = npmPublishDirs.get(name);
  if (!dir) {
    dir = mkdtempSync(join(tmpdir(), "vinctor-conf-npm-"));
    scratchRoots.push(dir);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0" }));
    npmPublishDirs.set(name, dir);
  }
  return dir;
}

function shellCommand(f: Fixture): { command: string; cwd?: string } {
  const p = f.params;
  const ghUrl = () => `https://github.com/${str(p.owner)}/${str(p.repo)}.git`;
  const image = () => `${str(p.registry)}/${str(p.image)}:${str(p.tag)}`;
  switch (f.operation) {
    case "git status": return { command: "git status" };
    case "git log": return { command: "git log" };
    case "git diff": return { command: "git diff" };
    case "git show": return { command: "git show" };
    case "git fetch": return { command: "git fetch" };
    case "git add": return { command: "git add -A" };
    case "git commit": return { command: "git commit -m wip" };
    case "git stash": return { command: "git stash" };
    case "git pull": return { command: "git pull" };
    case "git clone": return { command: `git clone ${str(p.url)}` };
    case "git push": return { command: `git push ${ghUrl()} ${str(p.branch)}` };
    case "git push --force": return { command: `git push --force ${ghUrl()} ${str(p.branch)}` };
    case "git reset --hard": return { command: "git reset --hard HEAD~1" };
    case "git branch -D": return { command: "git branch -D old-branch" };
    case "git clean -f": return { command: "git clean -f" };
    case "npm test": return { command: "npm test" };
    case "npm run": return { command: `npm run ${str(p.script)}` };
    case "npm install": return { command: "npm install" };
    case "npm ci": return { command: "npm ci" };
    case "npm publish": return { command: "npm publish", cwd: npmPublishCwd(str(p.name)) };
    case "npx": return { command: `npx ${str(p.package)}` };
    case "docker build": return { command: `docker build -t ${image()} .` };
    case "docker run": return { command: `docker run ${image()}` };
    case "docker push": return { command: `docker push ${image()}` };
    case "docker rmi": return { command: `docker rmi ${image()}` };
    case "rm": return { command: `rm /${str(p.path)}` };
    case "rmdir": return { command: `rmdir /${str(p.path)}` };
    case "pipe_to_shell": return { command: `${str(p.first_token)} -fsSL ${str(p.url)} | sh` };
    case "gh pr merge":
      return { command: `gh pr merge ${str(p.pull_number)} --repo ${str(p.owner)}/${str(p.repo)}` };
    case "gh release create":
      return { command: `gh release create ${str(p.tag)} --repo ${str(p.owner)}/${str(p.repo)}` };
    case "gh secret set":
      return { command: `gh secret set ${str(p.secret_name)} --repo ${str(p.owner)}/${str(p.repo)}` };
    default:
      throw new Error(`no native builder for shell operation: ${f.operation}`);
  }
}

// Canon operation → native MCP filesystem tool name (identity in canon v1;
// path-typed params become native absolute paths).
function filesystemInput(f: Fixture): { toolName: string; toolInput: Record<string, unknown> } {
  const p = f.params;
  if (f.operation === "move_file") {
    return {
      toolName: "mcp__filesystem__move_file",
      toolInput: { source: `/${str(p.source)}`, destination: `/${str(p.destination)}` },
    };
  }
  return { toolName: `mcp__filesystem__${f.operation}`, toolInput: { path: `/${str(p.path)}` } };
}

// Canon operation → native MCP github tool name (identity; params are already
// in the server's parameter vocabulary).
function githubInput(f: Fixture): { toolName: string; toolInput: Record<string, unknown> } {
  return { toolName: `mcp__github__${f.operation}`, toolInput: { ...f.params } };
}

// Canon operation → native slack tool spelling. `get_messages` binds to the
// reference server's channel-history read; `send_message` to the korotovsky
// server's add-message tool (both per the canon's alias notes).
function slackInput(f: Fixture): { toolName: string; toolInput: Record<string, unknown> } {
  const p = f.params;
  const ch = { channel_id: str(p.channel) };
  switch (f.operation) {
    case "list_channels": return { toolName: "mcp__slack__slack_list_channels", toolInput: {} };
    case "get_messages": return { toolName: "mcp__slack__slack_get_channel_history", toolInput: { ...ch, limit: 20 } };
    case "conversations_history": return { toolName: "mcp__slack__conversations_history", toolInput: ch };
    case "post_message": return { toolName: "mcp__slack__slack_post_message", toolInput: { ...ch, text: str(p.text) } };
    case "send_message": return { toolName: "mcp__slack__conversations_add_message", toolInput: { ...ch, payload: str(p.text) } };
    case "reply": return { toolName: "mcp__slack__slack_reply_to_thread", toolInput: { ...ch, thread_ts: str(p.thread_ts), text: str(p.text) } };
    case "add_reaction": return { toolName: "mcp__slack__slack_add_reaction", toolInput: { ...ch, timestamp: str(p.timestamp), reaction: str(p.emoji) } };
    default:
      throw new Error(`no native builder for slack operation: ${f.operation}`);
  }
}

function nativeEvent(f: Fixture): Record<string, unknown> {
  if (f.family === "shell") {
    const { command, cwd } = shellCommand(f);
    return {
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command },
      ...(cwd ? { cwd } : {}),
    };
  }
  const built =
    f.family === "filesystem" ? filesystemInput(f) :
    f.family === "github" ? githubInput(f) :
    slackInput(f);
  return { hook_event_name: "PreToolUse", tool_name: built.toolName, tool_input: built.toolInput };
}

function classify(f: Fixture): ResultEntry {
  const mapping = resolve(parseEvent(nativeEvent(f)) as never, EMPTY_CONFIG);
  if (mapping.kind !== "Mapped") return { id: f.id, status: "unmapped" };
  const got = { action: mapping.action, resource: mapping.resource };
  const agrees = got.action === f.expected.action && got.resource === f.expected.resource;
  return { id: f.id, status: agrees ? "agrees" : "disagrees", got };
}

describe("canon conformance (vinctor-conformance fixtures)", () => {
  const results = new Map<string, ResultEntry>();

  before(() => {
    npmPublishDirs = new Map();
  });

  after(() => {
    // Emit the per-adapter result file for the coverage matrix, then clean up.
    const sorted = [...vendored.fixtures]
      .map((f) => results.get(f.id) ?? { id: f.id, status: "unmapped" as const })
      .sort((a, b) => a.id.localeCompare(b.id));
    const out = { adapter: "claude-hook", fixtures_version: vendored.fixtures_version, results: sorted };
    writeFileSync(RESULT_URL, JSON.stringify(out, null, 2) + "\n");
    for (const dir of scratchRoots) rmSync(dir, { recursive: true, force: true });
    scratchRoots = [];
  });

  it("vendored fixture set is intact (92 fixtures, canon version 1)", () => {
    assert.equal(vendored.fixtures_version, 1);
    assert.equal(vendored.fixtures.length, 92);
    const ids = new Set(vendored.fixtures.map((f) => f.id));
    assert.equal(ids.size, vendored.fixtures.length, "fixture ids must be unique");
  });

  for (const f of vendored.fixtures) {
    it(`${f.id} → ${f.expected.action}:${f.expected.resource}`, () => {
      const entry = classify(f);
      results.set(f.id, entry);
      assert.equal(
        entry.status,
        "agrees",
        `expected ${f.expected.action}:${f.expected.resource}, got ${
          entry.got ? `${entry.got.action}:${entry.got.resource}` : "unmapped"
        }`,
      );
    });
  }
});
