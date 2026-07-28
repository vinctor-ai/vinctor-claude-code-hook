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
  it("shell-expansion / traversal tokens fail closed (globs would read as scope wildcards)", () => {
    assert.equal(rmClassifier("rm *.txt").kind, "RecognizedButUnclassified");
    assert.equal(rmClassifier("rm $HOME/x").kind, "RecognizedButUnclassified");
    assert.equal(rmClassifier("rm ../sibling/file").kind, "RecognizedButUnclassified");
    assert.equal(rmClassifier("rm a/../b").kind, "RecognizedButUnclassified");
    assert.equal(rmClassifier("rm /").kind, "RecognizedButUnclassified");
  });
  it("out-of-family input returns NotApplicable (defensive)", () => {
    assert.equal(rmClassifier("git push").kind, "NotApplicable");
  });
  it("dispatches from the registry by first token", () => {
    assert.equal(dispatchClassifier("rm", "rm /tmp/x").kind, "Mapped");
    assert.equal(dispatchClassifier("rmdir", "rmdir /tmp/d").kind, "Mapped");
  });
});
