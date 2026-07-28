import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { gitClassifier } from "../../src/classifiers/git.js";

describe("classifier: git — local reads (canon: read shell/git)", () => {
  it("status/log/diff/show/fetch → read:shell/git", () => {
    for (const cmd of ["git status", "git log --oneline", "git diff HEAD~1", "git show", "git fetch https://github.com/acme/api.git"]) {
      assert.deepEqual(gitClassifier(cmd), { kind: "Mapped", action: "read", resource: "shell/git" }, cmd);
    }
  });
  it("other observational subcommands classify as reads too (adapter policy)", () => {
    for (const cmd of ["git blame src/a.ts", "git describe --tags", "git rev-parse HEAD"]) {
      assert.deepEqual(gitClassifier(cmd), { kind: "Mapped", action: "read", resource: "shell/git" }, cmd);
    }
  });
});

describe("classifier: git — local writes (canon: write shell/git)", () => {
  it("add/commit/stash/pull/clone → write:shell/git", () => {
    for (const cmd of ["git add -A", "git commit -m wip", "git stash", "git pull https://github.com/acme/api.git main", "git clone https://github.com/acme/api.git"]) {
      assert.deepEqual(gitClassifier(cmd), { kind: "Mapped", action: "write", resource: "shell/git" }, cmd);
    }
  });
});

describe("classifier: git — push (canon: github/<owner>/<repo>/contents from the push remote)", () => {
  it("push to an explicit github URL → write:github/<o>/<r>/contents", () => {
    assert.deepEqual(gitClassifier("git push https://github.com/acme/api.git main"),
      { kind: "Mapped", action: "write", resource: "github/acme/api/contents" });
    assert.deepEqual(gitClassifier("git push https://github.com/acme/api main"),
      { kind: "Mapped", action: "write", resource: "github/acme/api/contents" });
    assert.deepEqual(gitClassifier("git push git@github.com:acme/api.git main"),
      { kind: "Mapped", action: "write", resource: "github/acme/api/contents" });
    assert.deepEqual(gitClassifier("git push ssh://git@github.com/acme/api.git main"),
      { kind: "Mapped", action: "write", resource: "github/acme/api/contents" });
  });
  it("force spellings bind to `git push --force` → delete (destroys the remote ref's history)", () => {
    for (const cmd of [
      "git push --force https://github.com/acme/api.git feat/x",
      "git push -f https://github.com/acme/api.git feat/x",
      "git push --force-with-lease https://github.com/acme/api.git feat/x",
    ]) {
      assert.deepEqual(gitClassifier(cmd), { kind: "Mapped", action: "delete", resource: "github/acme/api/contents" }, cmd);
    }
  });
  it("force spellings with a named remote stay destructive over shell/git", () => {
    for (const cmd of [
      "git push -f origin main",
      "git push --force-with-lease origin main",
      "git push --force-with-lease=main:deadbeef origin main",
      "git push origin +main:main",
    ]) {
      assert.deepEqual(gitClassifier(cmd), { kind: "Mapped", action: "delete", resource: "shell/git" }, cmd);
    }
  });
  it("non-force bare remote NAME is not resolvable context-free → RBU", () => {
    assert.equal(gitClassifier("git push origin main").kind, "RecognizedButUnclassified");
    assert.equal(gitClassifier("git push").kind, "RecognizedButUnclassified");
    assert.equal(gitClassifier("git push -u origin main").kind, "RecognizedButUnclassified");
  });
  it("non-github URL remotes → RBU (no canon grammar to bind)", () => {
    assert.equal(gitClassifier("git push https://gitlab.com/acme/api.git main").kind, "RecognizedButUnclassified");
    assert.equal(gitClassifier("git push git@bitbucket.org:acme/api.git main").kind, "RecognizedButUnclassified");
  });
  it("traversal-ish or malformed owner/repo segments → RBU", () => {
    assert.equal(gitClassifier("git push https://github.com/../api.git main").kind, "RecognizedButUnclassified");
    assert.equal(gitClassifier("git push https://github.com/acme/..").kind, "RecognizedButUnclassified");
    assert.equal(gitClassifier("git push https://github.com/acme").kind, "RecognizedButUnclassified");
  });
});

describe("classifier: git — destructive locals (canon: delete shell/git)", () => {
  it("git reset --hard → delete:shell/git", () => {
    assert.deepEqual(gitClassifier("git reset --hard HEAD~3"), { kind: "Mapped", action: "delete", resource: "shell/git" });
  });
  it("git branch -D → delete:shell/git", () => {
    assert.deepEqual(gitClassifier("git branch -D feature/old"), { kind: "Mapped", action: "delete", resource: "shell/git" });
  });
  it("git clean -f (and -fd/-df) → delete:shell/git", () => {
    for (const cmd of ["git clean -f", "git clean -fd", "git clean -df"]) {
      assert.deepEqual(gitClassifier(cmd), { kind: "Mapped", action: "delete", resource: "shell/git" }, cmd);
    }
  });
  it("plain git reset / git branch stay NotApplicable", () => {
    assert.equal(gitClassifier("git reset HEAD~1").kind, "NotApplicable");
    assert.equal(gitClassifier("git branch -a").kind, "NotApplicable");
  });
});

describe("classifier: git — everything else", () => {
  it("unclassified subcommands are NotApplicable (defaults get a shot)", () => {
    assert.equal(gitClassifier("git bisect start").kind, "NotApplicable");
    assert.equal(gitClassifier("git checkout -b feat/x").kind, "NotApplicable");
  });
  it("out-of-family input returns NotApplicable (defensive)", () => {
    assert.equal(gitClassifier("npm publish").kind, "NotApplicable");
    assert.equal(gitClassifier("ls -la").kind, "NotApplicable");
  });
});
