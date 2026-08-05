import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { ghClassifier } from "../../src/classifiers/gh.js";
import { dispatchClassifier } from "../../src/classifiers/index.js";

// Canon: gh subcommands are CLI analogs of the GitHub API operations and
// classify identically over github/<owner>/<repo>/<kind>. The target repo
// comes from the --repo/-R flag; without it the repo resolves from local git
// config we do not read → RBU (never mutate an ambiguous target).

describe("classifier: gh — canon repo grammar", () => {
  it("gh pr merge → deploy:github/<o>/<r>/pr (CLI analog of merge_pull_request)", () => {
    assert.deepEqual(ghClassifier("gh pr merge 42 --repo acme/api"),
      { kind: "Mapped", action: "deploy", resource: "github/acme/api/pr" });
    assert.deepEqual(ghClassifier("gh pr merge 42 -R acme/api --squash"),
      { kind: "Mapped", action: "deploy", resource: "github/acme/api/pr" });
    assert.deepEqual(ghClassifier("gh pr merge 42 --repo=acme/api"),
      { kind: "Mapped", action: "deploy", resource: "github/acme/api/pr" });
  });
  it("gh release create → deploy:github/<o>/<r>/release", () => {
    assert.deepEqual(ghClassifier("gh release create v1.2.0 --repo acme/api"),
      { kind: "Mapped", action: "deploy", resource: "github/acme/api/release" });
  });
  it("gh secret set → write:github/<o>/<r>/secret", () => {
    assert.deepEqual(ghClassifier("gh secret set DEPLOY_TOKEN --repo acme/api"),
      { kind: "Mapped", action: "write", resource: "github/acme/api/secret" });
  });
  it("HOST/OWNER/REPO and URL forms of --repo bind the same target", () => {
    assert.deepEqual(ghClassifier("gh pr merge 42 --repo github.com/acme/api"),
      { kind: "Mapped", action: "deploy", resource: "github/acme/api/pr" });
    assert.deepEqual(ghClassifier("gh release create v1 --repo https://github.com/acme/api"),
      { kind: "Mapped", action: "deploy", resource: "github/acme/api/release" });
  });
});

describe("classifier: gh — fail closed on ambiguity", () => {
  it("without --repo the target repo is not resolvable context-free → RBU (ask)", () => {
    assert.equal(ghClassifier("gh pr merge 42").kind, "RecognizedButUnclassified");
    assert.equal(ghClassifier("gh release create v1.2.0 --notes hi").kind, "RecognizedButUnclassified");
    assert.equal(ghClassifier("gh secret set TOKEN").kind, "RecognizedButUnclassified");
  });
  it("malformed / traversal-ish --repo values → RBU", () => {
    assert.equal(ghClassifier("gh pr merge 42 --repo acme").kind, "RecognizedButUnclassified");
    assert.equal(ghClassifier("gh pr merge 42 --repo ../evil").kind, "RecognizedButUnclassified");
    assert.equal(ghClassifier("gh pr merge 42 --repo acme/..").kind, "RecognizedButUnclassified");
    assert.equal(ghClassifier("gh pr merge 42 --repo").kind, "RecognizedButUnclassified");
  });
});

describe("classifier: gh — everything else", () => {
  it("gh api -> NotApplicable (too generic)", () => {
    assert.equal(ghClassifier("gh api /user").kind, "NotApplicable");
  });
  it("other gh subcommands NotApplicable (defaults get a shot)", () => {
    assert.equal(ghClassifier("gh pr view 42 --repo acme/api").kind, "NotApplicable");
    assert.equal(ghClassifier("gh repo clone acme/api").kind, "NotApplicable");
  });
  it("out-of-family input returns NotApplicable (defensive)", () => {
    assert.equal(ghClassifier("git push").kind, "NotApplicable");
    assert.equal(ghClassifier("ls -la").kind, "NotApplicable");
  });
});

describe("classifier registry", () => {
  it("dispatches by first token", () => {
    assert.equal(dispatchClassifier("git", "git push --force https://github.com/acme/api.git main").kind, "Mapped");
    assert.equal(dispatchClassifier("npm", "npm test").kind, "Mapped");
    assert.equal(dispatchClassifier("docker", "docker push docker.io/acme/api:1.0").kind, "Mapped");
    assert.equal(dispatchClassifier("gh", "gh release create v1 --repo acme/api").kind, "Mapped");
  });
  it("unknown family returns NotApplicable", () => {
    assert.equal(dispatchClassifier("foo", "foo bar").kind, "NotApplicable");
  });
});
