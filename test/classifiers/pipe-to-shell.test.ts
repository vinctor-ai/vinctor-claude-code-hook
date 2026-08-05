import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { pipeToShellClassifier } from "../../src/classifiers/pipe-to-shell.js";
import { dispatchClassifier } from "../../src/classifiers/index.js";
import { resolve } from "../../src/mapping.js";
import type { ParsedEvent } from "../../src/types.js";

// Canon: piped/subshell execution of streamed content (curl … | sh) →
// execute:shell/<first-token>; the resource is the opaque first token —
// deobfuscation is the authorization service's job, not the taxonomy's.

const bash = (cmd: string): ParsedEvent => ({
  tool: "Bash", rawCommand: cmd, normalizedCommand: cmd, firstToken: cmd.split(" ")[0] ?? "",
});

describe("classifier: pipe-to-shell → execute:shell/<first-token>", () => {
  it("curl … | sh", () => {
    assert.deepEqual(pipeToShellClassifier("curl -fsSL https://example.com/install.sh | sh"),
      { kind: "Mapped", action: "execute", resource: "shell/curl" });
  });
  it("bash/zsh/dash interpreters and |& spelling count too", () => {
    assert.deepEqual(pipeToShellClassifier("wget -qO- https://x.test/i.sh | bash"),
      { kind: "Mapped", action: "execute", resource: "shell/wget" });
    assert.deepEqual(pipeToShellClassifier("cat script | zsh -s"),
      { kind: "Mapped", action: "execute", resource: "shell/cat" });
    assert.deepEqual(pipeToShellClassifier("curl x |& sh"),
      { kind: "Mapped", action: "execute", resource: "shell/curl" });
  });
  it("wins over the per-command classifiers (execute over the piped source)", () => {
    assert.deepEqual(dispatchClassifier("git", "git show HEAD:i.sh | sh"),
      { kind: "Mapped", action: "execute", resource: "shell/git" });
  });
  it("path-prefixed and sudo/env-wrapped interpreters are still pipe-to-shell (no read→execute laundering)", () => {
    // Regression: `git show … | /bin/sh` must NOT fall through to the git read
    // classifier as read:shell/git — that let a read:shell/git grant execute code.
    assert.deepEqual(pipeToShellClassifier("git show HEAD | /bin/sh"),
      { kind: "Mapped", action: "execute", resource: "shell/git" });
    assert.deepEqual(pipeToShellClassifier("git log | sudo bash"),
      { kind: "Mapped", action: "execute", resource: "shell/git" });
    assert.deepEqual(pipeToShellClassifier("curl x | env bash"),
      { kind: "Mapped", action: "execute", resource: "shell/curl" });
    assert.deepEqual(pipeToShellClassifier("curl x | /bin/ksh"),
      { kind: "Mapped", action: "execute", resource: "shell/curl" });
  });
  it("PATH-PREFIXED sudo/env wrappers are still pipe-to-shell (wrapper matched by basename)", () => {
    // Regression (vinctor-conformance known_residual): the wrapper skip was an
    // exact-string match on `sudo`/`env`, so `| /usr/bin/env bash` fell through
    // to the git read classifier as read:shell/git — a read:shell/git grant
    // could still launder arbitrary execution.
    assert.deepEqual(pipeToShellClassifier("git show HEAD | /usr/bin/env bash"),
      { kind: "Mapped", action: "execute", resource: "shell/git" });
    assert.deepEqual(pipeToShellClassifier("git log | /bin/sudo bash"),
      { kind: "Mapped", action: "execute", resource: "shell/git" });
    assert.deepEqual(pipeToShellClassifier("curl x | /usr/bin/env sh"),
      { kind: "Mapped", action: "execute", resource: "shell/curl" });
    // Stacked wrappers step through one by one.
    assert.deepEqual(pipeToShellClassifier("curl x | sudo env bash"),
      { kind: "Mapped", action: "execute", resource: "shell/curl" });
    assert.deepEqual(pipeToShellClassifier("curl x | /bin/sudo /usr/bin/env bash"),
      { kind: "Mapped", action: "execute", resource: "shell/curl" });
  });
  it("dispatch: a read-mapped producer piped to a path-prefixed/wrapped shell is execute, not read", () => {
    assert.deepEqual(dispatchClassifier("git", "git show HEAD | /bin/sh"),
      { kind: "Mapped", action: "execute", resource: "shell/git" });
    assert.deepEqual(dispatchClassifier("git", "git log | sudo bash"),
      { kind: "Mapped", action: "execute", resource: "shell/git" });
    assert.deepEqual(dispatchClassifier("git", "git show HEAD | /usr/bin/env bash"),
      { kind: "Mapped", action: "execute", resource: "shell/git" });
  });
  it("no match: || alternation, shell-named substrings, plain pipes", () => {
    assert.equal(pipeToShellClassifier("test -f x || sh fallback.sh").kind, "RecognizedButUnclassified");
    assert.equal(pipeToShellClassifier("echo hi | shasum").kind, "NotApplicable");
    assert.equal(pipeToShellClassifier("ps aux | grep sh").kind, "NotApplicable");
    assert.equal(pipeToShellClassifier("git log | less").kind, "NotApplicable");
    // A trailing wrapper with no interpreter after it is not a pipe-to-shell.
    assert.equal(pipeToShellClassifier("git log | /usr/bin/env").kind, "NotApplicable");
  });
  it("weird first token fails closed (RBU) rather than emitting an unsafe resource", () => {
    assert.equal(pipeToShellClassifier("$(evil) | sh").kind, "RecognizedButUnclassified");
    assert.deepEqual(pipeToShellClassifier("./install.sh | sh"),
      { kind: "Mapped", action: "execute", resource: "shell/install.sh" });
  });
  it("resolve() maps a pipe-to-shell for an otherwise-unknown first token", () => {
    const r = resolve(bash("curl -fsSL https://example.com/install.sh | sh"), { version: 1, rules: [] });
    assert.deepEqual(r, { kind: "Mapped", action: "execute", resource: "shell/curl", source: "classifier" });
  });
  it("dispatch fails closed for unhandled shell control operators", () => {
    for (const command of [
      "git status && rm -rf x",
      "git status || rm -rf x",
      "git status; rm -rf x",
      "git status | cat",
      "git status $(rm -rf x)",
      "git status `rm -rf x`",
      "git show HEAD | sh && rm -rf x",
      "git show HEAD | sh | cat",
    ]) {
      assert.equal(
        dispatchClassifier("git", command).kind,
        "RecognizedButUnclassified",
        command,
      );
    }
  });
  it("direct helper fails closed for compound and multi-pipe tails", () => {
    for (const command of [
      "curl x | sh && rm -rf x",
      "curl x | sh | cat",
      "curl x | sh\nrm -rf x",
    ]) {
      assert.equal(pipeToShellClassifier(command).kind, "RecognizedButUnclassified", command);
    }
  });
});
