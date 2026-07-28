import { describe, it, after } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { npmClassifier } from "../../src/classifiers/npm.js";

// Canon: npm test/run/install/ci → execute:shell/<first-token> (lifecycle and
// package scripts run arbitrary code); npm publish → deploy:pkg/npm/<name>,
// the name resolved from <cwd>/package.json — it is not in the command text.

const scratch: string[] = [];
function pkgDir(name: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "vinctor-npm-test-"));
  scratch.push(dir);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0" }));
  return dir;
}
after(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true });
});

describe("classifier: npm/pnpm/yarn — script execution", () => {
  it("test/run/install/ci → execute:shell/<head>", () => {
    assert.deepEqual(npmClassifier("npm test"), { kind: "Mapped", action: "execute", resource: "shell/npm" });
    assert.deepEqual(npmClassifier("npm run build"), { kind: "Mapped", action: "execute", resource: "shell/npm" });
    assert.deepEqual(npmClassifier("npm install"), { kind: "Mapped", action: "execute", resource: "shell/npm" });
    assert.deepEqual(npmClassifier("npm ci"), { kind: "Mapped", action: "execute", resource: "shell/npm" });
    assert.deepEqual(npmClassifier("pnpm install"), { kind: "Mapped", action: "execute", resource: "shell/pnpm" });
    assert.deepEqual(npmClassifier("yarn test"), { kind: "Mapped", action: "execute", resource: "shell/yarn" });
  });
  it("other subcommands stay NotApplicable (defaults get a shot)", () => {
    assert.equal(npmClassifier("npm view left-pad").kind, "NotApplicable");
    assert.equal(npmClassifier("npm whoami").kind, "NotApplicable");
  });
});

describe("classifier: npm publish → deploy:pkg/npm/<name> from <cwd>/package.json", () => {
  it("resolves plain and scoped names", () => {
    assert.deepEqual(npmClassifier("npm publish", pkgDir("left-pad")),
      { kind: "Mapped", action: "deploy", resource: "pkg/npm/left-pad" });
    assert.deepEqual(npmClassifier("npm publish --tag beta", pkgDir("left-pad")),
      { kind: "Mapped", action: "deploy", resource: "pkg/npm/left-pad" });
    assert.deepEqual(npmClassifier("npm publish", pkgDir("@acme/api-client")),
      { kind: "Mapped", action: "deploy", resource: "pkg/npm/@acme/api-client" });
    assert.deepEqual(npmClassifier("pnpm publish", pkgDir("left-pad")),
      { kind: "Mapped", action: "deploy", resource: "pkg/npm/left-pad" });
    assert.deepEqual(npmClassifier("yarn publish", pkgDir("left-pad")),
      { kind: "Mapped", action: "deploy", resource: "pkg/npm/left-pad" });
  });
  it("fails closed (RBU) when the name cannot be resolved honestly", () => {
    const empty = mkdtempSync(join(tmpdir(), "vinctor-npm-empty-"));
    scratch.push(empty);
    assert.equal(npmClassifier("npm publish", empty).kind, "RecognizedButUnclassified"); // no package.json
    const bad = mkdtempSync(join(tmpdir(), "vinctor-npm-bad-"));
    scratch.push(bad);
    writeFileSync(join(bad, "package.json"), "{not json");
    assert.equal(npmClassifier("npm publish", bad).kind, "RecognizedButUnclassified"); // unparseable
    assert.equal(npmClassifier("npm publish", pkgDir(42)).kind, "RecognizedButUnclassified"); // non-string name
    assert.equal(npmClassifier("npm publish", pkgDir("../evil")).kind, "RecognizedButUnclassified"); // invalid npm name
    assert.equal(npmClassifier("npm publish", pkgDir("UPPER")).kind, "RecognizedButUnclassified"); // invalid npm name
  });
  it("a positional publish target is not attributed to the cwd package → RBU", () => {
    assert.equal(npmClassifier("npm publish ./some-dir", pkgDir("left-pad")).kind, "RecognizedButUnclassified");
    assert.equal(npmClassifier("npm publish left-pad-1.0.0.tgz", pkgDir("left-pad")).kind, "RecognizedButUnclassified");
  });
  it("package.json is read from the given cwd, not from a parent", () => {
    const dir = pkgDir("left-pad");
    const sub = join(dir, "packages", "inner");
    mkdirSync(sub, { recursive: true });
    assert.equal(npmClassifier("npm publish", sub).kind, "RecognizedButUnclassified");
  });
});

describe("classifier: npx → execute:shell/npx (canon)", () => {
  it("npx runs an arbitrary fetched binary", () => {
    assert.deepEqual(npmClassifier("npx cowsay"), { kind: "Mapped", action: "execute", resource: "shell/npx" });
    assert.deepEqual(npmClassifier("npx -y create-thing@latest init"), { kind: "Mapped", action: "execute", resource: "shell/npx" });
  });
});

describe("classifier: npm — out of family", () => {
  it("out-of-family input returns NotApplicable (defensive)", () => {
    assert.equal(npmClassifier("git push").kind, "NotApplicable");
    assert.equal(npmClassifier("ls -la").kind, "NotApplicable");
  });
});
