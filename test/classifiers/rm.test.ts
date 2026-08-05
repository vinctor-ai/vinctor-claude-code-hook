import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { rmClassifier } from "../../src/classifiers/rm.js";
import { dispatchClassifier } from "../../src/classifiers/index.js";

// Canon: rm / rmdir → delete:fs/<path>. Path normalization and the
// sensitive-path overlay match the filesystem MCP classifier.

describe("classifier: rm/rmdir → delete:fs/<path>", () => {
  it("single absolute path", () => {
    assert.deepEqual(rmClassifier("rm /home/dev/project/notes.txt"),
      { kind: "Mapped", action: "delete", resource: "fs/home/dev/project/notes.txt" });
    assert.deepEqual(rmClassifier("rmdir /home/dev/project/old-dir"),
      { kind: "Mapped", action: "delete", resource: "fs/home/dev/project/old-dir" });
  });
  it("flags are skipped; relative ./ is normalized", () => {
    assert.deepEqual(rmClassifier("rm -rf ./build"),
      { kind: "Mapped", action: "delete", resource: "fs/build" });
    assert.deepEqual(rmClassifier("rm -f --verbose /tmp/x.log"),
      { kind: "Mapped", action: "delete", resource: "fs/tmp/x.log" });
  });
  it("sensitive paths classify over secret/<kind> (overlay, same as fs MCP)", () => {
    assert.deepEqual(rmClassifier("rm /home/u/.env"),
      { kind: "Mapped", action: "delete", resource: "secret/env" });
    assert.deepEqual(rmClassifier("rm -f /home/u/.ssh/id_rsa"),
      { kind: "Mapped", action: "delete", resource: "secret/ssh" });
  });
  it("multi-target rm has no single resource → RBU (adapter policy per canon)", () => {
    assert.equal(rmClassifier("rm a.txt b.txt").kind, "RecognizedButUnclassified");
  });
  it("no path at all → RBU", () => {
    assert.equal(rmClassifier("rm -rf").kind, "RecognizedButUnclassified");
  });
  it("shell-expansion tokens abstain (a glob would read as a scope wildcard)", () => {
    // Unchanged, and the reason is specific to expansion: the SHELL decides
    // what these name, so which file is deleted is genuinely unknown here.
    // That is a coverage gap, which is what the abstain hatch is for.
    assert.equal(rmClassifier("rm *.txt").kind, "RecognizedButUnclassified");
    assert.equal(rmClassifier("rm $HOME/x").kind, "RecognizedButUnclassified");
  });
  it("PKA-157: `.`/`..` fold to a real resource instead of abstaining", () => {
    // These three used to be RBU, grouped with the globs above as if they were
    // the same kind of unknown. They are not: nothing is expanded, and the
    // classifier can say exactly which file `rm a/../b` deletes. Abstaining
    // sent an ordinary deletion to the user as unclassifiable.
    assert.deepEqual(rmClassifier("rm a/../b"),
      { kind: "Mapped", action: "delete", resource: "fs/b" });
    assert.deepEqual(rmClassifier("rm /home/u/x/../.env"),
      { kind: "Mapped", action: "delete", resource: "secret/env" });
    assert.deepEqual(rmClassifier("rm /tmp/./x.log"),
      { kind: "Mapped", action: "delete", resource: "fs/tmp/x.log" });
  });
  it("PKA-157/190: a target outside the root is a hard deny, NOT the abstain hatch", () => {
    // The other half, and the half that matters. These were also RBU, and RBU
    // becomes `ask` — which `--dangerously-skip-permissions` auto-approves. So
    // `rm /a/../../etc/passwd` was a deletion outside the root that the hook
    // reported it had deferred to the user, and that ran unauthorized.
    // ParseUnsafe is a hard deny: the tool is recognised, the target is not
    // expressible, and that is a parse failure rather than a coverage gap.
    for (const cmd of ["rm ../sibling/file", "rm /a/../../etc/passwd", "rm ..", "rm /a/../..", "rm /", "rm ."]) {
      assert.deepEqual(rmClassifier(cmd), { kind: "ParseUnsafe" }, cmd);
    }
  });
  it("out-of-family input returns NotApplicable (defensive)", () => {
    assert.equal(rmClassifier("git push").kind, "NotApplicable");
  });
  it("dispatches from the registry by first token", () => {
    assert.equal(dispatchClassifier("rm", "rm /tmp/x").kind, "Mapped");
    assert.equal(dispatchClassifier("rmdir", "rmdir /tmp/d").kind, "Mapped");
  });
});
