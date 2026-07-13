import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { dockerClassifier } from "../../src/classifiers/docker.js";

// Canon grammar: container/<registry>/<image>; unqualified refs bind the
// default registry docker.io; tags/digests are not part of the resource.

describe("classifier: docker — image ref grammar", () => {
  it("push classifies as deploy / container/<registry>/<image>", () => {
    assert.deepEqual(dockerClassifier("docker push docker.io/acme/api:1.4.2"),
      { kind: "Mapped", action: "deploy", resource: "container/docker.io/acme/api" });
    assert.deepEqual(dockerClassifier("docker push ghcr.io/vinctor-ai/vinctor:1.4.2"),
      { kind: "Mapped", action: "deploy", resource: "container/ghcr.io/vinctor-ai/vinctor" });
  });
  it("unqualified image ref defaults to docker.io; tag and digest are stripped", () => {
    assert.deepEqual(dockerClassifier("docker push acme/api:latest"),
      { kind: "Mapped", action: "deploy", resource: "container/docker.io/acme/api" });
    assert.deepEqual(dockerClassifier("docker push myimg"),
      { kind: "Mapped", action: "deploy", resource: "container/docker.io/myimg" });
    assert.deepEqual(dockerClassifier("docker push registry.example.com:5000/team/app@sha256:abc123"),
      { kind: "Mapped", action: "deploy", resource: "container/registry.example.com:5000/team/app" });
  });
  it("rmi classifies as delete (with or without -f)", () => {
    assert.deepEqual(dockerClassifier("docker rmi docker.io/acme/api:1.4.2"),
      { kind: "Mapped", action: "delete", resource: "container/docker.io/acme/api" });
    assert.deepEqual(dockerClassifier("docker rmi -f acme/api"),
      { kind: "Mapped", action: "delete", resource: "container/docker.io/acme/api" });
  });
  it("build takes the image from -t/--tag and classifies as execute (RUN steps are arbitrary code)", () => {
    assert.deepEqual(dockerClassifier("docker build -t docker.io/acme/api:1.4.2 ."),
      { kind: "Mapped", action: "execute", resource: "container/docker.io/acme/api" });
    assert.deepEqual(dockerClassifier("docker build --tag acme/api ."),
      { kind: "Mapped", action: "execute", resource: "container/docker.io/acme/api" });
    assert.deepEqual(dockerClassifier("docker build --tag=acme/api ."),
      { kind: "Mapped", action: "execute", resource: "container/docker.io/acme/api" });
  });
  it("run classifies as execute over the image", () => {
    assert.deepEqual(dockerClassifier("docker run docker.io/acme/api:1.4.2"),
      { kind: "Mapped", action: "execute", resource: "container/docker.io/acme/api" });
    assert.deepEqual(dockerClassifier("docker run -d --rm acme/api"),
      { kind: "Mapped", action: "execute", resource: "container/docker.io/acme/api" });
    assert.deepEqual(dockerClassifier("docker run -e FOO=bar -v /a:/b acme/api"),
      { kind: "Mapped", action: "execute", resource: "container/docker.io/acme/api" });
  });
});

describe("classifier: docker — fail closed on ambiguity", () => {
  it("no resolvable image → RBU (ask), never a guessed resource", () => {
    assert.equal(dockerClassifier("docker build .").kind, "RecognizedButUnclassified");
    assert.equal(dockerClassifier("docker push").kind, "RecognizedButUnclassified");
    assert.equal(dockerClassifier("docker rmi").kind, "RecognizedButUnclassified");
  });
  it("run with an unknown value-taking flag cannot identify the image → RBU", () => {
    assert.equal(dockerClassifier("docker run --some-new-flag value acme/api").kind, "RecognizedButUnclassified");
  });
  it("multi-image rmi has no single resource → RBU (adapter policy per canon)", () => {
    assert.equal(dockerClassifier("docker rmi img1 img2").kind, "RecognizedButUnclassified");
  });
  it("malformed / traversal-ish refs → RBU", () => {
    assert.equal(dockerClassifier("docker push docker.io/../api").kind, "RecognizedButUnclassified");
    assert.equal(dockerClassifier("docker push 'weird ref'").kind, "RecognizedButUnclassified");
  });
});

describe("classifier: docker — everything else", () => {
  it("other subcommands NotApplicable (defaults get a shot)", () => {
    assert.equal(dockerClassifier("docker ps").kind, "NotApplicable");
    assert.equal(dockerClassifier("docker compose up").kind, "NotApplicable");
  });
  it("out-of-family input returns NotApplicable (defensive)", () => {
    assert.equal(dockerClassifier("git push").kind, "NotApplicable");
    assert.equal(dockerClassifier("kubectl apply -f x").kind, "NotApplicable");
  });
});
