import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { filesystemClassifier } from "../../../src/classifiers/mcp/filesystem.js";
import type { ClassifierResult } from "../../../src/types.js";
import { dispatchMcpClassifier } from "../../../src/classifiers/index.js";
import type { MCPParsed } from "../../../src/types.js";

const mapped = (
  action: string,
  resource: string,
  alsoRequires?: { action: string; resource: string }[],
): ClassifierResult =>
  ({ kind: "Mapped", action: action as any, resource, ...(alsoRequires ? { alsoRequires } : {}) }) as ClassifierResult;
const RBU: ClassifierResult = { kind: "RecognizedButUnclassified" };
// PKA-148 review: a tool this classifier RECOGNIZES whose target it cannot
// express is refused (hard deny), not deferred to the user via `ask`. Only an
// unknown tool keeps RBU.
const PARSE_UNSAFE: ClassifierResult = { kind: "ParseUnsafe" };

describe("filesystemClassifier — reads", () => {
  it("read_text_file → read:fs/<path>", () => {
    assert.deepEqual(filesystemClassifier("read_text_file", { path: "/project/src/main.ts" }),
      mapped("read", "fs/project/src/main.ts"));
  });
  it("read_file (deprecated alias) behaves like read_text_file", () => {
    assert.deepEqual(filesystemClassifier("read_file", { path: "/project/src/main.ts" }),
      mapped("read", "fs/project/src/main.ts"));
  });
  it("list_directory / directory_tree / search_files / get_file_info → read", () => {
    for (const t of ["list_directory", "list_directory_with_sizes", "directory_tree", "search_files", "get_file_info", "read_media_file"]) {
      assert.deepEqual(filesystemClassifier(t, { path: "/project" }), mapped("read", "fs/project"), t);
    }
  });
  it("list_allowed_directories (no path) → read:fs/_allowed-dirs", () => {
    assert.deepEqual(filesystemClassifier("list_allowed_directories", {}), mapped("read", "fs/_allowed-dirs"));
  });
});

describe("filesystemClassifier — writes / deletes", () => {
  it("write_file / edit_file / create_directory → write:fs/<path>", () => {
    for (const t of ["write_file", "edit_file", "create_directory"]) {
      assert.deepEqual(filesystemClassifier(t, { path: "/project/out.txt" }), mapped("write", "fs/project/out.txt"), t);
    }
  });
  it("edit_file with dryRun is still write (no action downgrade)", () => {
    assert.deepEqual(filesystemClassifier("edit_file", { path: "/p/a.ts", edits: [], dryRun: true }),
      mapped("write", "fs/p/a.ts"));
  });
  it("delete_file / delete_directory / remove_directory → delete:fs/<path>", () => {
    // remove_directory is the canon/spec name; delete_directory the fork alias.
    for (const t of ["delete_file", "delete_directory", "remove_directory"]) {
      assert.deepEqual(filesystemClassifier(t, { path: "/project/junk" }), mapped("delete", "fs/project/junk"), t);
    }
  });
});

describe("filesystemClassifier — sensitive paths", () => {
  it("maps sensitive single-path reads/writes to secret/<kind>", () => {
    assert.deepEqual(filesystemClassifier("read_text_file", { path: "/home/u/.env" }), mapped("read", "secret/env"));
    assert.deepEqual(filesystemClassifier("read_text_file", { path: "/home/u/.ssh/id_rsa" }), mapped("read", "secret/ssh"));
    assert.deepEqual(filesystemClassifier("read_text_file", { path: "/home/u/cert.pem" }), mapped("read", "secret/ssh"));
    assert.deepEqual(filesystemClassifier("read_text_file", { path: "/home/u/.aws/credentials" }), mapped("read", "secret/aws"));
    assert.deepEqual(filesystemClassifier("write_file", { path: "/project/.env", content: "x" }), mapped("write", "secret/env"));
  });

  // PKA-106: the host-FS fold. These spellings resolve to the real credential
  // on a case-insensitive volume (macOS APFS, Windows NTFS) and on Windows,
  // where `\` separates and CreateFile strips a trailing `.`/` `. Decoy
  // strings — nothing here is opened.
  it("folded spellings of a credential path map to secret/<kind>, not fs/<path>", () => {
    assert.deepEqual(filesystemClassifier("read_text_file", { path: "/home/u/.ENV" }), mapped("read", "secret/env"));
    assert.deepEqual(filesystemClassifier("read_text_file", { path: "/certs/SERVER.PEM" }), mapped("read", "secret/ssh"));
    assert.deepEqual(filesystemClassifier("read_text_file", { path: "/home/u/.AWS/Credentials" }), mapped("read", "secret/aws"));
    assert.deepEqual(filesystemClassifier("read_text_file", { path: "/C:\\Users\\u\\.ssh\\id_rsa" }), mapped("read", "secret/ssh"));
    assert.deepEqual(filesystemClassifier("write_file", { path: "/project/.env ", content: "x" }), mapped("write", "secret/env"));
    assert.deepEqual(filesystemClassifier("move_file", { source: "/home/u/.ENV", destination: "/tmp/x" }),
      mapped("write", "secret/env", [
        { action: "read", resource: "secret/env" },
        { action: "delete", resource: "secret/env" },
        { action: "write", resource: "fs/tmp/x" },
      ]));
  });

  // THE SHARP EDGE. The fold governs MATCHING ONLY. `resourceForPath` calls
  // `normalizePathToken` once and reuses that result to build `fs/${norm}`, so
  // a fold pushed down into the normalizer would lowercase and re-separate
  // every emitted fs resource — silently invalidating operator grants and
  // diverging from vinctor-mcp-pep, which emits the requested spelling
  // verbatim (`fsPathResource("notes.txt ") === "fs/notes.txt "`).
  it("a NON-sensitive path is still emitted verbatim — the fold never rewrites fs/<path>", () => {
    assert.deepEqual(filesystemClassifier("read_text_file", { path: "/notes.txt " }), mapped("read", "fs/notes.txt "));
    assert.deepEqual(filesystemClassifier("read_text_file", { path: "/README.md" }), mapped("read", "fs/README.md"));
    assert.deepEqual(filesystemClassifier("read_text_file", { path: "/Home/U/Notes.txt" }), mapped("read", "fs/Home/U/Notes.txt"));
    assert.deepEqual(filesystemClassifier("read_text_file", { path: "/workspace\\notes.txt" }),
      mapped("read", "fs/workspace\\notes.txt"));
    assert.deepEqual(filesystemClassifier("read_text_file", { path: "/.envrc " }), mapped("read", "fs/.envrc "));
  });
});

// PKA-145. A move is THREE effects: the destination gains state (write), and the
// source is both disclosed at a new location (read) and removed (delete). Sending
// only the destination pair meant a destination-write grant moved a protected
// file out of its subtree with no read and no delete on the source — enforced,
// permitted, audited, and never authorized. The primary pair is unchanged (canon
// compatibility); `alsoRequires` carries the checks it does not already assert.
describe("filesystemClassifier — move_file", () => {
  it("normal move → write:fs/<destination> PLUS source read + source delete", () => {
    assert.deepEqual(filesystemClassifier("move_file", { source: "/p/old.txt", destination: "/p/new.txt" }),
      mapped("write", "fs/p/new.txt", [
        { action: "read", resource: "fs/p/old.txt" },
        { action: "delete", resource: "fs/p/old.txt" },
      ]));
  });
  it("the exploit: a destination-write grant no longer moves a protected source", () => {
    // repo/private.txt → tmp/allowed.txt. `write fs/tmp/allowed.txt` was the
    // ONLY pair ever sent. Now the source read and the source delete are asked
    // for too, and a grant that covers neither denies the call.
    assert.deepEqual(
      filesystemClassifier("move_file", { source: "/repo/private.txt", destination: "/tmp/allowed.txt" }),
      mapped("write", "fs/tmp/allowed.txt", [
        { action: "read", resource: "fs/repo/private.txt" },
        { action: "delete", resource: "fs/repo/private.txt" },
      ]));
  });
  it("sensitive source → write:secret/<kind>, and the destination write is still required", () => {
    assert.deepEqual(filesystemClassifier("move_file", { source: "/home/u/.env", destination: "/tmp/x" }),
      mapped("write", "secret/env", [
        { action: "read", resource: "secret/env" },
        { action: "delete", resource: "secret/env" },
        { action: "write", resource: "fs/tmp/x" },
      ]));
  });
  it("sensitive destination → write:secret/<kind>, and the source is still read + removed", () => {
    assert.deepEqual(filesystemClassifier("move_file", { source: "/tmp/x", destination: "/home/u/.aws/credentials" }),
      mapped("write", "secret/aws", [
        { action: "read", resource: "fs/tmp/x" },
        { action: "delete", resource: "fs/tmp/x" },
      ]));
  });
  it("secret → secret keeps both kinds distinct", () => {
    assert.deepEqual(
      filesystemClassifier("move_file", { source: "/home/u/.env", destination: "/home/u/.aws/credentials" }),
      mapped("write", "secret/env", [
        { action: "read", resource: "secret/env" },
        { action: "delete", resource: "secret/env" },
        { action: "write", resource: "secret/aws" },
      ]));
  });
  it("a self-move never repeats the primary pair in alsoRequires", () => {
    assert.deepEqual(filesystemClassifier("move_file", { source: "/p/a.txt", destination: "/p/a.txt" }),
      mapped("write", "fs/p/a.txt", [
        { action: "read", resource: "fs/p/a.txt" },
        { action: "delete", resource: "fs/p/a.txt" },
      ]));
  });
  it("missing source or destination → ParseUnsafe (recognized tool, uninterpretable)", () => {
    // PKA-148 review: this used to be RBU, which becomes `ask` — auto-approved
    // under --dangerously-skip-permissions. A move we cannot interpret is
    // refused, not deferred.
    assert.deepEqual(filesystemClassifier("move_file", { source: "/p/a" }), PARSE_UNSAFE);
  });
  it("an unresolvable SOURCE refuses the call even when the destination is sensitive", () => {
    // Never move an ambiguous target: the source is now a first-class part of
    // the required set, so it has to resolve.
    assert.deepEqual(
      filesystemClassifier("move_file", { source: "/", destination: "/home/u/.env" }),
      PARSE_UNSAFE,
    );
  });
});

// The other half of the contract: expressing a SET must not promote
// single-effect operations. A write is a write; it does not imply a read.
describe("filesystemClassifier — single-effect operations stay single-effect", () => {
  for (const [tool, input, action, resource] of [
    ["read_text_file", { path: "/p/a.txt" }, "read", "fs/p/a.txt"],
    ["write_file", { path: "/p/a.txt" }, "write", "fs/p/a.txt"],
    ["edit_file", { path: "/p/a.txt" }, "write", "fs/p/a.txt"],
    ["create_directory", { path: "/p/d" }, "write", "fs/p/d"],
    ["delete_file", { path: "/p/a.txt" }, "delete", "fs/p/a.txt"],
    ["remove_directory", { path: "/p/d" }, "delete", "fs/p/d"],
  ] as const) {
    it(`${tool} requires exactly one pair`, () => {
      const res = filesystemClassifier(tool, input);
      assert.deepEqual(res, mapped(action, resource));
      assert.equal("alsoRequires" in res, false, `${tool} must not carry alsoRequires`);
    });
  }
});

describe("filesystemClassifier — read_multiple_files (PKA-148)", () => {
  // The old tests here pinned the defect: "any sensitive path → one pair" and
  // "all non-sensitive → RBU". A grant covering the first credential-shaped
  // path read every other member of the list unenforced.
  it("a sensitive member keeps the primary; every other member is required too", () => {
    assert.deepEqual(
      filesystemClassifier("read_multiple_files", { paths: ["/p/a.ts", "/home/u/.env", "/p/b.ts"] }),
      {
        kind: "Mapped",
        action: "read",
        resource: "secret/env",
        alsoRequires: [
          { action: "read", resource: "fs/p/a.ts" },
          { action: "read", resource: "fs/p/b.ts" },
        ],
      },
    );
  });
  it("all non-sensitive → one read per path (no longer defers)", () => {
    assert.deepEqual(filesystemClassifier("read_multiple_files", { paths: ["/p/a.ts", "/p/b.ts"] }), {
      kind: "Mapped",
      action: "read",
      resource: "fs/p/a.ts",
      alsoRequires: [{ action: "read", resource: "fs/p/b.ts" }],
    });
  });
  it("paths folding to the same resource are one requirement", () => {
    assert.deepEqual(
      filesystemClassifier("read_multiple_files", { paths: ["/home/u/.env", "/home/u2/.env"] }),
      { kind: "Mapped", action: "read", resource: "secret/env", alsoRequires: [] },
    );
  });
  it("an unnormalizable member voids the whole call — no subset is charged", () => {
    // The old code SKIPPED such a member and kept scanning, so ["/", ".env"]
    // charged secret/env while "/" was read under no pair at all.
    assert.deepEqual(
      filesystemClassifier("read_multiple_files", { paths: ["/p/a.ts", "//", "/home/u/.env"] }),
      PARSE_UNSAFE,
    );
  });
  it("empty or malformed array → ParseUnsafe (recognized tool, uninterpretable)", () => {
    assert.deepEqual(filesystemClassifier("read_multiple_files", { paths: [] }), PARSE_UNSAFE);
    assert.deepEqual(filesystemClassifier("read_multiple_files", { paths: [123] as any }), PARSE_UNSAFE);
  });
});

describe("filesystemClassifier — unsafe / unknown", () => {
  it("missing / non-string / empty / null-byte path → ParseUnsafe, not a deferral", () => {
    // PKA-148 review: the tool IS recognized, so an uninterpretable target is a
    // refusal. Returning RBU here meant `ask`, which skip-permissions
    // auto-approves — the call then ran against a path nobody authorized.
    assert.deepEqual(filesystemClassifier("read_text_file", {}), PARSE_UNSAFE);
    assert.deepEqual(filesystemClassifier("read_text_file", { path: 42 as any }), PARSE_UNSAFE);
    assert.deepEqual(filesystemClassifier("read_text_file", { path: "" }), PARSE_UNSAFE);
    assert.deepEqual(filesystemClassifier("read_text_file", { path: "/p/a\0.txt" }), PARSE_UNSAFE);
  });
  it("unknown filesystem tool → RBU", () => {
    assert.deepEqual(filesystemClassifier("copy_file", { path: "/p/a" }), RBU);
  });
  it("path that normalizes to empty (e.g. \"/\") → ParseUnsafe", () => {
    assert.deepEqual(filesystemClassifier("read_text_file", { path: "/" }), PARSE_UNSAFE);
    assert.deepEqual(filesystemClassifier("move_file", { source: "/tmp/x", destination: "/" }), PARSE_UNSAFE);
  });

  it("an UNKNOWN tool on a recognized server still defers (the documented escape hatch)", () => {
    // The one refusal that must stay RBU→ask: this hook genuinely does not know
    // what the tool does, so it cannot claim the call is unsafe — it hands the
    // decision to the user. Confusing this with ParseUnsafe would turn every
    // unrecognized MCP tool into a hard deny.
    assert.deepEqual(filesystemClassifier("copy_file", { path: "/p/a" }), RBU);
    assert.deepEqual(filesystemClassifier("totally_unknown", {}), RBU);
  });
});

const ev = (toolName: string, toolInput: Record<string, unknown>): MCPParsed =>
  ({ tool: toolName as `mcp__${string}__${string}`, toolName, toolInput });

describe("dispatchMcpClassifier", () => {
  it("routes mcp__filesystem__<tool> to the filesystem classifier", () => {
    assert.deepEqual(
      dispatchMcpClassifier(ev("mcp__filesystem__read_text_file", { path: "/p/a.ts" })),
      { kind: "Mapped", action: "read", resource: "fs/p/a.ts" });
  });
  it("splits server/tool correctly for tool names containing underscores", () => {
    assert.deepEqual(
      dispatchMcpClassifier(ev("mcp__filesystem__read_multiple_files", { paths: ["/home/u/.env"] })),
      { kind: "Mapped", action: "read", resource: "secret/env", alsoRequires: [] });
  });
  it("unknown server → NotApplicable", () => {
    assert.deepEqual(dispatchMcpClassifier(ev("mcp__postgres__query", { sql: "SELECT 1" })),
      { kind: "NotApplicable" });
  });
});
