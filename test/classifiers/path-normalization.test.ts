import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { filesystemClassifier } from "../../src/classifiers/mcp/filesystem.js";
import { rmClassifier } from "../../src/classifiers/rm.js";
import { secretReaderClassifier } from "../../src/classifiers/secret-reader.js";
import { normalizePathToken } from "../../src/classifiers/sensitive-paths.js";

/**
 * PKA-157 / PKA-159 / PKA-190 — what `.` and `..` path SEGMENTS mean.
 *
 * The canon decision and its 20 vectors live in vinctor-conformance
 * `fixtures/path-normalization.json`. They are MIRRORED here rather than
 * vendored: vendoring records a provenance sha that must name a commit
 * reachable from vinctor-conformance `main`, and the canon PR is still open, so
 * the only sha available today is a PR-branch sha. Pinning one of those is what
 * PKA-132 cost us — the branch is deleted on merge and nobody can re-derive
 * what the vendored bytes were meant to be. Replacing this table with the
 * vendored fixture + provenance is the follow-up, tracked on PKA-157.
 *
 * The rule, in three parts:
 *   1. FOLD `.` and in-bounds `..`. One file, one resource, whichever spelling
 *      the caller used — otherwise a grant written against one spelling misses
 *      the other, and so does an audit query.
 *   2. REFUSE escape above the root, or normalize-to-nothing, decided on the
 *      FOLDED path so `/a/../..` is caught.
 *   3. A refusal is a PARSE FAILURE, not a coverage gap: `ParseUnsafe` (a hard
 *      deny), never `RecognizedButUnclassified` (which becomes `ask`, and
 *      `--dangerously-skip-permissions` auto-approves `ask`).
 *
 * Every credential-shaped path below is a DECOY STRING: classified, never opened.
 */
const VECTORS: Array<{ path: string; normalized: string | null; resource: string | null }> = [
  { path: "/a/b", normalized: "a/b", resource: "fs/a/b" },
  { path: "a/b", normalized: "a/b", resource: "fs/a/b" },
  { path: "./a/b", normalized: "a/b", resource: "fs/a/b" },
  { path: "/a/./b", normalized: "a/b", resource: "fs/a/b" },
  { path: "/a/././b", normalized: "a/b", resource: "fs/a/b" },
  { path: "/a/b/../c", normalized: "a/c", resource: "fs/a/c" },
  { path: "/a/b/c/../../d", normalized: "a/d", resource: "fs/a/d" },
  { path: "/a/b/../b", normalized: "a/b", resource: "fs/a/b" },
  { path: "/home/u/x/../.env", normalized: "home/u/.env", resource: "secret/env" },
  { path: "/home/u/./.ssh/id_rsa", normalized: "home/u/.ssh/id_rsa", resource: "secret/ssh" },
  { path: "/a/../../etc/passwd", normalized: null, resource: null },
  { path: "../etc/passwd", normalized: null, resource: null },
  { path: "..", normalized: null, resource: null },
  { path: "/..", normalized: null, resource: null },
  { path: "/a/../..", normalized: null, resource: null },
  { path: ".", normalized: null, resource: null },
  { path: "/", normalized: null, resource: null },
  { path: "//", normalized: null, resource: null },
  { path: "/a//b", normalized: "a/b", resource: "fs/a/b" },
  { path: "/a/b/", normalized: "a/b", resource: "fs/a/b" },
];

describe("path normalization canon (PKA-157/159/190)", () => {
  it("the vector table exercises BOTH halves of the rule", () => {
    // A fold-only or refuse-only table would let a one-sided fix look complete.
    // Refusing everything is the specific failure mode this guards: it passes
    // every escape vector while breaking `./a/b`, and a boundary that refuses
    // ordinary work is what drove operators to the unmapped escape hatch in the
    // first place (PKA-159).
    const folds = VECTORS.filter((v) => v.resource !== null);
    const refusals = VECTORS.filter((v) => v.resource === null);
    assert.ok(folds.length >= 8, `expected fold vectors, got ${folds.length}`);
    assert.ok(refusals.length >= 6, `expected refusal vectors, got ${refusals.length}`);
  });

  describe("normalizePathToken", () => {
    for (const v of VECTORS) {
      it(`${JSON.stringify(v.path)} → ${JSON.stringify(v.normalized)}`, () => {
        assert.equal(normalizePathToken(v.path), v.normalized);
      });
    }
  });

  describe("filesystem MCP classifier", () => {
    for (const v of VECTORS) {
      const expected =
        v.resource === null
          ? { kind: "ParseUnsafe" }
          : { kind: "Mapped", action: "read", resource: v.resource };
      it(`read_text_file ${JSON.stringify(v.path)}`, () => {
        assert.deepEqual(filesystemClassifier("read_text_file", { path: v.path }), expected);
      });
    }
  });

  describe("rm classifier", () => {
    for (const v of VECTORS) {
      const expected =
        v.resource === null
          ? { kind: "ParseUnsafe" }
          : { kind: "Mapped", action: "delete", resource: v.resource };
      it(`rm ${JSON.stringify(v.path)}`, () => {
        assert.deepEqual(rmClassifier(`rm ${v.path}`), expected);
      });
    }
  });

  describe("secret-reader classifier — the third consumer (PKA-201)", () => {
    // This consumer was missing from the table, and that omission is what let
    // PKA-201 through: the canon fold was verified against the two classifiers
    // that BUILD a resource and never against the one that only MATCHES.
    //
    // Its contract is deliberately different, and the difference is the point.
    // The other two turn the folded path into `fs/${norm}`, so a path with no
    // honest resource name must be refused. This one emits a FIXED
    // `secret/<kind>` constant and never names the path, so refusing buys it
    // nothing — and cost it every credential spelled with a leading `..`, which
    // simply stopped being labelled. Hence:
    //
    //   - a `secret/*` vector maps, exactly as for the resource builders;
    //   - everything else is NotApplicable (an `fs/` path is not a secret, and
    //     so is a path that folds away to nothing);
    //   - it NEVER returns ParseUnsafe. It is not the layer that refuses.
    for (const v of VECTORS) {
      const expected =
        v.resource !== null && v.resource.startsWith("secret/")
          ? { kind: "Mapped", action: "read", resource: v.resource }
          : { kind: "NotApplicable" };
      it(`cat ${JSON.stringify(v.path)}`, () => {
        assert.deepEqual(secretReaderClassifier(`cat ${v.path}`), expected);
      });
    }

    it("an ESCAPING credential path still classifies (the clamp)", () => {
      // The canon table's only secret-with-`..` vector is in-bounds, so this
      // states the escaping case the table cannot: refusing here would not stop
      // the read, it would only stop the label.
      for (const [cmd, resource] of [
        ["cat ../.env", "secret/env"],
        ["cat ../../.aws/credentials", "secret/aws"],
        ["cat x/../../.env", "secret/env"],
        ["cat ../.ssh/id_rsa", "secret/ssh"],
      ] as const) {
        assert.deepEqual(secretReaderClassifier(cmd), { kind: "Mapped", action: "read", resource }, cmd);
      }
    });

    it("the clamp only ever ADDS matches, never invents them", () => {
      // The over-approximation argument: dropping an unmatched `..` can only
      // make more already-credential-shaped spellings match.
      for (const cmd of ["cat ../notes.txt", "cat ../../src/app.ts", "cat ../a/b"]) {
        assert.equal(secretReaderClassifier(cmd).kind, "NotApplicable", cmd);
      }
    });

    it("it never refuses — refusal belongs to the resource builders", () => {
      for (const v of VECTORS) {
        const got = secretReaderClassifier(`cat ${v.path}`);
        assert.notEqual(got.kind, "ParseUnsafe", v.path);
        assert.notEqual(got.kind, "RecognizedButUnclassified", v.path);
      }
    });
  });

  it("a refusal is never RecognizedButUnclassified", () => {
    // Clause 3, asserted as its own property rather than only as a side effect
    // of the per-vector deepEqual above. RBU becomes `ask`, and `ask` is what
    // `--dangerously-skip-permissions` auto-approves — so routing an escape
    // through it hands the call the exact silent pass the refusal exists to
    // prevent. This is the assertion that keeps PKA-159 closed.
    for (const v of VECTORS.filter((x) => x.resource === null)) {
      for (const got of [
        filesystemClassifier("read_text_file", { path: v.path }),
        rmClassifier(`rm ${v.path}`),
      ]) {
        assert.notEqual(got.kind, "RecognizedButUnclassified", v.path);
        assert.equal(got.kind, "ParseUnsafe", v.path);
      }
    }
  });

  it("folding runs BEFORE the sensitive-path overlay", () => {
    // Vectors 9 and 10 above already pin the results. This states WHY they are
    // in the table: if the fold ran after classification, `/home/u/x/../.env`
    // would emit an `fs/` resource and a broad `fs/**` grant would read a
    // credential. It is asserted here against the raw traversal spelling so the
    // ordering cannot be broken while the folded spellings still pass.
    assert.deepEqual(filesystemClassifier("read_text_file", { path: "/home/u/x/../.env" }), {
      kind: "Mapped",
      action: "read",
      resource: "secret/env",
    });
    assert.deepEqual(filesystemClassifier("write_file", { path: "/home/u/./.ssh/id_rsa" }), {
      kind: "Mapped",
      action: "write",
      resource: "secret/ssh",
    });
  });

  it("multi-path tools refuse when ANY member escapes", () => {
    // "Never move an ambiguous target", read edition: charging only the
    // expressible subset would authorize a call that still touches the
    // inexpressible path.
    assert.deepEqual(
      filesystemClassifier("read_multiple_files", { paths: ["/repo/a.txt", "/a/../../etc/passwd"] }),
      { kind: "ParseUnsafe" },
    );
    assert.deepEqual(filesystemClassifier("move_file", { source: "/repo/a", destination: ".." }), {
      kind: "ParseUnsafe",
    });
  });

  it("folding collapses two spellings of one file into ONE requirement", () => {
    // The resource-identity half of the rule, stated where it is observable:
    // the set tracks distinct effects, so a list naming the same file twice by
    // different spellings must not produce two.
    assert.deepEqual(
      filesystemClassifier("read_multiple_files", { paths: ["/a/b", "/a/x/../b", "/a/./b"] }),
      { kind: "Mapped", action: "read", resource: "fs/a/b", alsoRequires: [] },
    );
  });

  it("PKA-106's host-FS fold is unchanged and still matching-only", () => {
    // The two folds are independent and must stay that way. `normalizePathToken`
    // now folds `.`/`..` because the RESOURCE must be canonical; it still must
    // not lowercase or rewrite `\`, because its result is emitted verbatim as
    // `fs/${norm}` and doing so would invalidate every existing operator grant.
    assert.equal(normalizePathToken("/Home/U/.ENV"), "Home/U/.ENV");
    assert.equal(normalizePathToken("/workspace\\notes.txt"), "workspace\\notes.txt");
    assert.equal(normalizePathToken("/notes.txt "), "notes.txt ");
  });
});
