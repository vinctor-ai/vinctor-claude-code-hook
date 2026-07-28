import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseAndClassifyUrl } from "../src/url.js";
import { ParseUnsafeError } from "../src/errors.js";

/**
 * PKA-114 acceptance: shared fixtures prevent Claude/Codex divergence.
 *
 * `test/fixtures/host-classification.json` is byte-identical in
 * vinctor-claude-code-hook and vinctor-codex-hook, and both repos run it
 * through this same suite. A host-classification change made on one surface
 * and not mirrored on the other fails here instead of drifting silently.
 */
type Vector = {
  url: string;
  scope?: "internal" | "external";
  literal?: boolean;
  throws?: boolean;
  why: string;
};
type Fixture = { version: number; vectors: Vector[] };

const FIXTURE_URL = new URL("../../test/fixtures/host-classification.json", import.meta.url);
const PROVENANCE_URL = new URL(
  "../../test/fixtures/host-classification.provenance.json",
  import.meta.url,
);
const fixtureBytes = readFileSync(FIXTURE_URL);
const fixture = JSON.parse(fixtureBytes.toString("utf8")) as Fixture;
const provenance = JSON.parse(readFileSync(PROVENANCE_URL, "utf8")) as {
  source: string;
  sha256: string;
};
const CURRENT_HOST_CLASSIFICATION_SHA256 =
  "5167af12bf25bb8b3bf2db372faffcfd1e69dca9c9378bacfb7853f8a69ad31c";

describe("shared host-classification fixtures (PKA-114)", () => {
  it("the vendored fixture matches its recorded provenance hash", () => {
    // PKA-114: byte-identical copies only prove parity at copy time. This pins
    // the vendored bytes to the canonical source, so editing the fixture in
    // THIS repo without re-vendoring fails CI instead of drifting silently
    // from the sibling hook.
    const actual = createHash("sha256").update(fixtureBytes).digest("hex");
    assert.equal(provenance.sha256, CURRENT_HOST_CLASSIFICATION_SHA256);
    assert.equal(
      actual,
      CURRENT_HOST_CLASSIFICATION_SHA256,
      `vendored fixture does not match ${provenance.source}; re-vendor from vinctor-conformance ` +
        "and update sha256 in host-classification.provenance.json (and the sibling hook)",
    );
  });

  it("records where the canonical fixture came from", () => {
    assert.match(provenance.source, /^github\.com\/pkachuc\/vinctor-conformance@[0-9a-f]{7,40} /);
  });

  it("loads a non-trivial fixture set", () => {
    assert.equal(fixture.version, 1);
    assert.ok(fixture.vectors.length >= 40, `only ${fixture.vectors.length} vectors`);
  });

  for (const vector of fixture.vectors) {
    it(`${vector.url} → ${vector.throws ? "rejected" : vector.scope} (${vector.why})`, () => {
      if (vector.throws) {
        assert.throws(() => parseAndClassifyUrl(vector.url), ParseUnsafeError);
        return;
      }
      assert.equal(parseAndClassifyUrl(vector.url).scope, vector.scope);
    });
  }

  it("every vector declares an expectation", () => {
    for (const vector of fixture.vectors) {
      assert.ok(
        vector.throws === true || vector.scope === "internal" || vector.scope === "external",
        `vector ${vector.url} declares neither scope nor throws`,
      );
    }
  });
});

// PKA-128: `literal` is the fact the strict hostname policy keys on, so both
// hooks must derive it identically from the canonical vectors. Classification
// itself is unchanged by the policy — this only pins the flag.
describe("literal-IP flag matches the canonical vectors (PKA-128)", () => {
  for (const vector of fixture.vectors.filter((v) => !v.throws)) {
    it(`${vector.url} literal=${vector.literal}`, () => {
      assert.equal(
        parseAndClassifyUrl(vector.url).literal,
        vector.literal,
        `${vector.url}: adapter and canon disagree on whether the host is a literal IP`,
      );
    });
  }

  it("every non-throwing vector declares the flag", () => {
    for (const vector of fixture.vectors.filter((v) => !v.throws)) {
      assert.equal(typeof vector.literal, "boolean", `${vector.url} has no literal flag`);
    }
  });
});
