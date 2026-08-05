import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import {
  filesystemClassifier,
  filesystemTools,
  FILESYSTEM_TOOL_PATH_PARAMS,
  UNDER_DECLARED_BY_DESIGN,
  PROBE_LIST_LENGTH,
  pathPositionCount,
  declaredPairCount,
  type PathSelector,
} from "../../../src/classifiers/mcp/filesystem.js";
import { normalizePathToken, classifySensitivePath } from "../../../src/classifiers/sensitive-paths.js";
import { MCP_SERVERS_WITHOUT_PATH_DECLARATIONS } from "../../../src/classifiers/index.js";

/**
 * PKA-145 — a STRUCTURAL invariant, not another list of operations.
 *
 * Per-operation tests pin the shapes we already know about; they fail on revert
 * but cover only those shapes. A reviewer demonstrated the gap by adding a new
 * under-declared compound tool (`copy_file`, reading source and destination,
 * declaring only the destination write) and the whole suite stayed green.
 *
 * A first version of this invariant closed that, and a second review showed it
 * was gameable three ways. All three are closed here:
 *
 *   1. It was asserted on `filesystemClassifier()` only. The mapper wraps the
 *      classifier, and operator config was dropping a requirement AFTER it — so
 *      the invariant passed while `resolve()` violated it. The resolve-level
 *      assertion lives in test/multi-effect-structural-resolve.test.ts, and it
 *      alone would have caught that defect.
 *   2. The probe used non-sensitive decoys and treated "declined to map" as a
 *      pass, so a tool that maps ONLY sensitive input was never examined. The
 *      probe now sweeps sensitive and non-sensitive decoys in every combination,
 *      and a multi-position tool that declines for EVERY combination is itself a
 *      failure — that is a dishonest declaration, not a fail-closed classifier.
 *   3. Array and nested parameters escaped entirely, because "two or more
 *      parameters" never applied to one array-valued parameter. The declaration
 *      now carries each parameter's SHAPE and the probe builds a real input from
 *      it, so path POSITIONS are counted rather than parameter names.
 *
 * Every probe path is a decoy string classified in-process. Nothing is created,
 * opened or read.
 */

type Pair = { action: string; resource: string };

// Decoy path vocabulary. `plain` folds to fs/<path>; the others exercise the
// sensitive overlay, which is where an under-charged endpoint actually hurts.
const DECOYS = ["plain", "ssh", "env"] as const;
type Decoy = (typeof DECOYS)[number];

function decoyPath(kind: Decoy, slot: string): string {
  switch (kind) {
    case "plain":
      return `/probe/${slot}-decoy.txt`;
    case "ssh":
      return `/probe/${slot}/.ssh/id_rsa`;
    case "env":
      return `/probe/${slot}/.env`;
  }
}

/** The resource this adapter must charge for a single path — the overlay's own fold. */
function expectedResource(path: string): string {
  const norm = normalizePathToken(path);
  // Every probe path is planted by this file and is an ordinary `/probe/...`
  // path, so a refusal here means the GENERATOR produced something
  // inexpressible — a bug in the probe, not a result to assert against.
  assert.ok(norm !== null, `probe planted an unnormalizable path: ${path}`);
  return classifySensitivePath(norm) ?? `fs/${norm}`;
}

/** Every path a probe plants for one parameter, given its declared shape. */
/** A path a probe planted, with every (action, resource) pair it must require. */
type Planted = { path: string; pairs: string[] };

const pairsFor = (path: string, actions: readonly string[]): Planted => ({
  path,
  pairs: actions.map((a) => `${a} ${expectedResource(path)}`),
});

function plantedFor(param: PathSelector, kind: Decoy): { value: unknown; planted: Planted[] } {
  switch (param.shape) {
    case "path": {
      const path = decoyPath(kind, param.name);
      return { value: path, planted: [pairsFor(path, param.actions)] };
    }
    case "path-list": {
      const paths = Array.from({ length: PROBE_LIST_LENGTH }, (_, i) =>
        decoyPath(kind, `${param.name}${i}`),
      );
      return { value: paths, planted: paths.map((path) => pairsFor(path, param.actions)) };
    }
    case "path-object-list": {
      const planted: Planted[] = [];
      const value = Array.from({ length: PROBE_LIST_LENGTH }, (_, i) =>
        Object.fromEntries(
          param.keys.map(({ key, actions }) => {
            const path = decoyPath(kind, `${param.name}${i}${key}`);
            planted.push(pairsFor(path, actions));
            return [key, path];
          }),
        ),
      );
      return { value, planted };
    }
  }
}

/** All decoy assignments across a tool's parameters (cartesian, bounded by 3^n). */
function probeInputs(
  params: readonly PathSelector[],
): { input: Record<string, unknown>; planted: Planted[] }[] {
  let combos: { input: Record<string, unknown>; planted: Planted[] }[] = [{ input: {}, planted: [] }];
  for (const param of params) {
    const next: typeof combos = [];
    for (const combo of combos) {
      for (const kind of DECOYS) {
        const built = plantedFor(param, kind);
        next.push({
          input: { ...combo.input, [param.name]: built.value },
          planted: [...combo.planted, ...built.planted],
        });
      }
    }
    combos = next;
  }
  return combos;
}

function requiredPairs(res: ReturnType<typeof filesystemClassifier>): Set<string> | null {
  if (res.kind !== "Mapped") return null;
  const pairs: Pair[] = [{ action: res.action, resource: res.resource }, ...(res.alsoRequires ?? [])];
  return new Set(pairs.map((x) => `${x.action} ${x.resource}`));
}

const multiPositionTools = (): [string, readonly PathSelector[]][] =>
  Object.entries(FILESYSTEM_TOOL_PATH_PARAMS).filter(
    ([tool, params]) => pathPositionCount(params) > 1 && !UNDER_DECLARED_BY_DESIGN.has(tool),
  );

describe("filesystem classifier — structural multi-effect invariant (PKA-145)", () => {
  it("every mapped tool declares the path parameters it reads", () => {
    assert.deepEqual(
      Object.keys(FILESYSTEM_TOOL_PATH_PARAMS).sort(),
      [...filesystemTools].sort(),
      "FILESYSTEM_TOOL_PATH_PARAMS must have exactly one entry per mapped tool — " +
        "a tool added to the action table without declaring its path parameters " +
        "can ship an undeclared compound effect",
    );
    for (const [tool, params] of Object.entries(FILESYSTEM_TOOL_PATH_PARAMS)) {
      const names = params.map((x) => x.name);
      assert.equal(new Set(names).size, names.length, `${tool}: duplicate path parameter`);
      for (const param of params) {
        assert.ok(param.name.length > 0, `${tool}: empty path parameter name`);
        if (param.shape === "path-object-list") {
          assert.ok(param.keys.length > 0, `${tool}: object-list parameter declares no keys`);
        }
      }
    }
  });

  it("the deliberate exceptions are exactly the ones on the record", () => {
    // Adding to this set is how a tool escapes the invariant, so it must be a
    // reviewable diff and not a silent gap in a predicate. PKA-148 closed the
    // last entry (read_multiple_files); the set is empty and must stay empty
    // unless a new exception ships with the card that closes it.
    assert.deepEqual([...UNDER_DECLARED_BY_DESIGN.keys()].sort(), []);
    for (const [tool, why] of UNDER_DECLARED_BY_DESIGN) {
      assert.ok(tool in FILESYSTEM_TOOL_PATH_PARAMS, `${tool}: exception for a tool that does not exist`);
      assert.match(why, /PKA-\d+/, `${tool}: an exception must name the card that closes it`);
    }
  });

  it("a tool with several path positions requires a resource for EVERY one of them", () => {
    const multi = multiPositionTools();
    assert.ok(multi.length > 0, "no multi-position tool found — the invariant would be vacuous");

    for (const [tool, params] of multi) {
      let mappedAtLeastOnce = false;
      for (const { input, planted } of probeInputs(params)) {
        const required = requiredPairs(filesystemClassifier(tool, input));
        if (required === null) continue; // declining THIS input is fail-closed
        mappedAtLeastOnce = true;
        for (const { path, pairs } of planted) {
          for (const pair of pairs) {
            assert.ok(
              required.has(pair),
              `${tool} reads ${JSON.stringify(path)} but its required set lacks "${pair}" ` +
                `(got ${JSON.stringify([...required])}). Every VERB a position causes must be ` +
                "required individually — a resource appearing is not enough.",
            );
          }
        }
      }
      // Gaming vector 2: "declines for everything" is not a pass. A tool that
      // never maps under any probe has a declaration that does not describe it.
      assert.ok(
        mappedAtLeastOnce,
        `${tool} declares ${pathPositionCount(params)} path positions but mapped no probe input — ` +
          "the declaration does not match what the classifier reads",
      );
    }
  });

  it("a tool with one path position stays single-effect", () => {
    // The other half: the invariant must not be satisfiable by making everything
    // multi-effect.
    for (const [tool, params] of Object.entries(FILESYSTEM_TOOL_PATH_PARAMS)) {
      if (declaredPairCount(params) !== 1) continue;
      for (const { input } of probeInputs(params)) {
        const res = filesystemClassifier(tool, input);
        if (res.kind !== "Mapped") continue;
        assert.equal(
          "alsoRequires" in res,
          false,
          `${tool} declares one (position, action) pair but carries alsoRequires`,
        );
      }
    }
  });

  it("omitting ANY declared parameter prevents mapping", () => {
    // Drift guard, now covering multi-path tools too: this is the same
    // "never move an ambiguous target" rule the classifier states, and it stops a
    // declaration naming a parameter the code ignores from looking like coverage.
    for (const [tool, params] of Object.entries(FILESYSTEM_TOOL_PATH_PARAMS)) {
      if (params.length === 0 || UNDER_DECLARED_BY_DESIGN.has(tool)) continue;
      const full = probeInputs(params)[0]!.input;
      for (const param of params) {
        const withoutOne = { ...full };
        delete withoutOne[param.name];
        assert.notEqual(
          filesystemClassifier(tool, withoutOne).kind,
          "Mapped",
          `${tool} maps without its declared path parameter "${param.name}"`,
        );
      }
    }
  });

  it("the probe harness builds each declared shape correctly", () => {
    // The harness is what the invariant rests on, so its own shape-building is
    // pinned — otherwise a shape could be declared and silently mis-probed.
    const single = plantedFor({ name: "path", shape: "path", actions: ["read"] }, "plain");
    assert.equal(typeof single.value, "string");
    assert.deepEqual(single.planted.map((x) => x.pairs), [["read fs/probe/path-decoy.txt"]]);

    const list = plantedFor({ name: "paths", shape: "path-list", actions: ["read"] }, "env");
    assert.ok(Array.isArray(list.value));
    assert.equal(list.planted.length, PROBE_LIST_LENGTH);
    assert.deepEqual(list.planted[0]!.pairs, ["read secret/env"]);

    const objects = plantedFor(
      {
        name: "ops",
        shape: "path-object-list",
        keys: [
          { key: "source", actions: ["read", "delete"] },
          { key: "destination", actions: ["write"] },
        ],
      },
      "ssh",
    );
    assert.ok(Array.isArray(objects.value));
    assert.equal((objects.value as unknown[]).length, PROBE_LIST_LENGTH);
    assert.equal(objects.planted.length, PROBE_LIST_LENGTH * 2);
    assert.deepEqual(
      Object.keys((objects.value as Record<string, string>[])[0]!),
      ["source", "destination"],
    );
    assert.deepEqual(objects.planted[0]!.pairs, ["read secret/ssh", "delete secret/ssh"]);

    assert.equal(pathPositionCount([{ name: "a", shape: "path", actions: ["read"] }]), 1);
    assert.equal(declaredPairCount([{ name: "a", shape: "path", actions: ["read", "delete"] }]), 2);
    assert.equal(pathPositionCount([{ name: "a", shape: "path-list", actions: ["read"] }]), PROBE_LIST_LENGTH);
    assert.equal(
      pathPositionCount([
        { name: "a", shape: "path-object-list", keys: [{ key: "x", actions: ["read"] }, { key: "y", actions: ["write"] }] },
      ]),
      PROBE_LIST_LENGTH * 2,
    );
  });

  it("the MCP servers without a path declaration are exactly the ones on the record", () => {
    // Registering a new MCP server classifier must not silently inherit
    // "no multi-path tools here".
    // github declares the same claim in its own (non-path) terms; see
    // test/classifiers/mcp/github-structural.test.ts. slack was reviewed for
    // this class and is clean.
    assert.deepEqual([...MCP_SERVERS_WITHOUT_PATH_DECLARATIONS].sort(), ["slack"]);
  });
});
