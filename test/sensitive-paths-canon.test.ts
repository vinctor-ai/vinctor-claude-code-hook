import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEvent } from "../src/parser.js";
import { resolve } from "../src/mapping.js";
import { normalizePathToken } from "../src/classifiers/sensitive-paths.js";
import type { HookConfig } from "../src/types.js";

/**
 * PKA-106 acceptance: the sensitive-path fold is canon, not adapter lore.
 *
 * `test/fixtures/sensitive-paths.json` is vendored byte-for-byte from
 * vinctor-conformance, which is the single source of truth for how a path
 * spelling classifies. The overlay is the ONLY gate behind the documented
 * guarantee that an operator can grant a broad `read:fs/**` while withholding
 * `secret/**`, and the same escape has now been found three times (PKA-100
 * case/separator and PKA-133 trailing dot/space, both in vinctor-mcp-pep;
 * PKA-106 here, where the fold was never implemented at all).
 *
 * The vectors run through this adapter's REAL parse + resolve pipeline, not
 * through `classifySensitivePath` in isolation: what an operator is exposed to
 * is the resource the MAPPER emits, and the classifier being right while the
 * mapper hands it a different string would be invisible to a unit test.
 *
 * Every credential-shaped string below is a DECOY. This suite classifies
 * strings; it never opens, reads or creates any file they name, and must never
 * be changed to.
 */

type Vector = { path: string; resource: string; why: string };
type Fixture = { version: number; vectors: Vector[] };

const FIXTURE_URL = new URL("../../test/fixtures/sensitive-paths.json", import.meta.url);
const PROVENANCE_URL = new URL("../../test/fixtures/sensitive-paths.provenance.json", import.meta.url);
const fixtureBytes = readFileSync(FIXTURE_URL);
const fixture = JSON.parse(fixtureBytes.toString("utf8")) as Fixture;
const provenance = JSON.parse(readFileSync(PROVENANCE_URL, "utf8")) as { source: string; sha256: string };
const CURRENT_SENSITIVE_PATHS_SHA256 =
  "9b908c1213d041943d6d091d4ce310c9ef5794e75714235966e3748ecb5cea8c";

const EMPTY_CONFIG: HookConfig = { version: 1, rules: [] };

type Pair = { action: string; resource: string };

/** The native MCP filesystem call an agent would make for `path`. */
function readEvent(path: string): Record<string, unknown> {
  return {
    hook_event_name: "PreToolUse",
    tool_name: "mcp__filesystem__read_text_file",
    tool_input: { path },
  };
}

/** Run one path through the real mapper and return its (action, resource). */
function classify(path: string): Pair {
  const mapping = resolve(parseEvent(readEvent(path)), EMPTY_CONFIG);
  assert.equal(mapping.kind, "Mapped", `${JSON.stringify(path)}: expected a mapping`);
  if (mapping.kind !== "Mapped") throw new Error("unreachable");
  return { action: mapping.action, resource: mapping.resource };
}

/** The complete required set of a mapping, as sorted "action resource" keys. */
function requiredKeys(event: Record<string, unknown>): string[] {
  const mapping = resolve(parseEvent(event), EMPTY_CONFIG);
  assert.equal(mapping.kind, "Mapped", "expected a mapping");
  if (mapping.kind !== "Mapped") throw new Error("unreachable");
  return [
    ...new Set(
      [{ action: mapping.action, resource: mapping.resource }, ...(mapping.alsoRequires ?? [])].map(
        (p) => `${p.action} ${p.resource}`,
      ),
    ),
  ].sort();
}

/**
 * The canon states paths in resource-path form (no leading slash); an MCP
 * filesystem call carries an absolute path. Prefixing "/" is the inverse of
 * the normalizer's leading-slash strip, which the premise test below proves
 * rather than assumes.
 */
const nativePath = (canonPath: string): string => `/${canonPath}`;

describe("canonical sensitive-path vectors (PKA-106)", () => {
  it("the vendored fixture matches its recorded provenance hash", () => {
    // Byte-identical copies only prove parity at copy time. This pins the
    // vendored bytes to the canonical source, so editing the fixture in THIS
    // repo without re-vendoring fails CI instead of drifting silently from the
    // canon and the sibling hook (same mechanism as PKA-114 / PKA-145).
    const actual = createHash("sha256").update(fixtureBytes).digest("hex");
    assert.equal(provenance.sha256, CURRENT_SENSITIVE_PATHS_SHA256);
    assert.equal(
      actual,
      CURRENT_SENSITIVE_PATHS_SHA256,
      `vendored fixture does not match ${provenance.source}; re-vendor from vinctor-conformance ` +
        "and update sha256 in sensitive-paths.provenance.json (and the sibling hook)",
    );
  });

  it("records where the canonical fixture came from", () => {
    assert.match(provenance.source, /^github\.com\/pkachuc\/vinctor-conformance@[0-9a-f]{7,40} /);
  });

  it("loads a non-trivial fixture set", () => {
    assert.equal(fixture.version, 1);
    assert.ok(fixture.vectors.length >= 50, `only ${fixture.vectors.length} vectors`);
  });

  it("pins BOTH directions, so the fold cannot be 'classify everything as a secret'", () => {
    const secrets = fixture.vectors.filter((v) => v.resource.startsWith("secret/"));
    const files = fixture.vectors.filter((v) => v.resource.startsWith("fs/"));
    assert.ok(secrets.length >= 30, `only ${secrets.length} secret vectors`);
    assert.ok(files.length >= 15, `only ${files.length} fs vectors`);
    assert.ok(
      files.some((v) => /[. ]$/.test(v.path)),
      "no fs vector carries the trailing dot/space the fold strips",
    );
  });

  it("PREMISE: every vector reaches the classifier with its canon spelling intact", () => {
    // The recurring failure mode on this card is a vector that never reaches
    // the condition under test — a normalizer that trims the trailing space,
    // rewrites the backslash, or drops the leading dot would make the fold
    // vectors pass (or fail) for a reason that has nothing to do with the
    // fold. So: assert that what the mapper hands to the overlay is EXACTLY
    // the canon string, before asserting anything about the verdict.
    for (const v of fixture.vectors) {
      assert.equal(
        normalizePathToken(nativePath(v.path)),
        v.path,
        `${JSON.stringify(v.path)}: the native event does not reach the overlay verbatim`,
      );
    }
  });

  it("PREMISE: the fs/ vectors prove the emitted resource is the path verbatim", () => {
    // The other half of the premise: an `fs/` vector only pins "the fold did
    // not fire" if the mapper renders the path unchanged. If the mapper
    // folded the path into the resource (the sharp edge this card must not
    // hit), these would read fs/notes.txt and fs/readme.md instead.
    const verbatim = fixture.vectors.filter((v) => v.resource === `fs/${v.path}`);
    assert.ok(verbatim.length >= 15, `only ${verbatim.length} verbatim fs vectors`);
    assert.ok(verbatim.some((v) => /[A-Z]/.test(v.path)), "no fs vector carries upper case");
    assert.ok(verbatim.some((v) => / $/.test(v.path)), "no fs vector carries a trailing space");
  });

  for (const v of fixture.vectors) {
    it(`${JSON.stringify(v.path)} → ${v.resource} (${v.why})`, () => {
      assert.deepEqual(classify(nativePath(v.path)), { action: "read", resource: v.resource });
    });
  }
});

/**
 * PKA-106 / PKA-148 interaction — the regression this card exists to close.
 *
 * Before PKA-148, a `read_multiple_files` list whose members all looked
 * ordinary was `RecognizedButUnclassified`, i.e. a human gate. PKA-148 made it
 * a full requirement set, which is correct — but with no case fold a
 * credential spelled `.ENV` is a VALID `fs/` resource, so `read:fs/home/*`
 * matches it and the PDP PERMITS. The gate did not get weaker; it disappeared.
 * On macOS APFS and Windows NTFS `open("/home/u/.ENV")` returns the real
 * `.env`.
 *
 * These paths are DECOY STRINGS.
 */
describe("read_multiple_files: the ask → allow transition stays closed (PKA-106)", () => {
  const readMany = (paths: string[]): Record<string, unknown> => ({
    hook_event_name: "PreToolUse",
    tool_name: "mcp__filesystem__read_multiple_files",
    tool_input: { paths },
  });

  it("the reported exploit: an ordinary member plus a case-variant credential", () => {
    assert.deepEqual(requiredKeys(readMany(["/repo/a.txt", "/home/u/.ENV"])), [
      "read fs/repo/a.txt",
      "read secret/env",
    ]);
  });

  it("PREMISE: the exploit's fs/ resource is gone AND the ordinary member is still charged", () => {
    // Guards the vacuous pass: if the whole call had become unmappable, or if
    // the list had collapsed to one member, the assertion above could be
    // satisfied for the wrong reason. `fs/home/u/.ENV` is the resource a
    // broad `read:fs/home/*` grant matched; it must not be charged at all,
    // and the non-sensitive member must still be.
    const keys = requiredKeys(readMany(["/repo/a.txt", "/home/u/.ENV"]));
    assert.ok(!keys.includes("read fs/home/u/.ENV"), `still charges the escaped resource: ${keys}`);
    assert.ok(keys.includes("read fs/repo/a.txt"), `lost the ordinary member: ${keys}`);
  });

  for (const [path, resource] of [
    ["/home/u/.ENV", "secret/env"],
    ["/w/.Env", "secret/env"],
    ["/certs/SERVER.PEM", "secret/ssh"],
    ["/home/u/.AWS/Credentials", "secret/aws"],
  ] as const) {
    it(`a list containing ${path} charges ${resource}`, () => {
      assert.deepEqual(requiredKeys(readMany(["/repo/a.txt", path])), [
        "read fs/repo/a.txt",
        `read ${resource}`,
      ]);
    });
  }

  it("a case-variant credential is still the PRIMARY pair, as a sensitive member must be", () => {
    // PKA-148 keeps the first credential-shaped path as the primary pair. A
    // fold that classified the member but left the primary on the ordinary
    // file would change which denial reason an operator ever sees.
    const mapping = resolve(parseEvent(readMany(["/repo/a.txt", "/home/u/.ENV"])), EMPTY_CONFIG);
    assert.equal(mapping.kind, "Mapped");
    if (mapping.kind !== "Mapped") throw new Error("unreachable");
    assert.deepEqual({ action: mapping.action, resource: mapping.resource }, {
      action: "read",
      resource: "secret/env",
    });
  });
});
