import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { resolve } from "../src/mapping.js";
import { parseEvent } from "../src/parser.js";
import {
  FILESYSTEM_TOOL_PATH_PARAMS,
  UNDER_DECLARED_BY_DESIGN,
  PROBE_LIST_LENGTH,
  pathPositionCount,
  declaredPairCount,
  type PathSelector,
} from "../src/classifiers/mcp/filesystem.js";
import { normalizePathToken, classifySensitivePath } from "../src/classifiers/sensitive-paths.js";
import type { HookConfig } from "../src/types.js";

/**
 * PKA-145 — the structural invariant at the level that actually matters.
 *
 * The classifier-level version of this check passed while `resolve()` violated
 * it, because operator config is applied AROUND the classifier and was dropping
 * a requirement afterwards. `hook.ts` enforces what `resolve()` returns, not what
 * the classifier returns, so this is where the invariant belongs.
 *
 * The predicate is the same one: a tool with several declared path positions must
 * produce a required set naming EVERY one of them. What changes is that it runs
 * through the whole mapper, under each shape of operator rule — including the
 * `inputField` shape that matches on one endpoint while the effect that used to
 * disappear was on the other.
 *
 * Applying this predicate to `resolve()` alone would have caught that defect.
 *
 * Every probe path is a decoy string classified in-process; nothing is opened.
 */

const DECOYS = ["plain", "ssh", "env"] as const;
type Decoy = (typeof DECOYS)[number];

const decoyPath = (kind: Decoy, slot: string): string =>
  kind === "plain" ? `/probe/${slot}-decoy.txt` : `/probe/${slot}/${kind === "ssh" ? ".ssh/id_rsa" : ".env"}`;

const expectedResource = (path: string): string => {
  const norm = normalizePathToken(path);
  // Decoy paths are planted by this file and are all ordinary `/probe/...`
  // paths; a refusal means the generator produced something inexpressible.
  assert.ok(norm !== null, `probe planted an unnormalizable path: ${path}`);
  return classifySensitivePath(norm) ?? `fs/${norm}`;
};

/** A path a probe planted, with every (action, resource) pair it must require. */
type Planted = { path: string; pairs: string[] };

const pairsFor = (path: string, actions: readonly string[]): Planted => ({
  path,
  pairs: actions.map((a) => `${a} ${expectedResource(path)}`),
});

function plantedFor(param: PathSelector, kind: Decoy): { value: unknown; planted: Planted[] } {
  if (param.shape === "path") {
    const path = decoyPath(kind, param.name);
    return { value: path, planted: [pairsFor(path, param.actions)] };
  }
  if (param.shape === "path-list") {
    const paths = Array.from({ length: PROBE_LIST_LENGTH }, (_, i) => decoyPath(kind, `${param.name}${i}`));
    return { value: paths, planted: paths.map((path) => pairsFor(path, param.actions)) };
  }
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

const NO_CONFIG: HookConfig = { version: 1, rules: [] };

/** The operator-rule shapes a real config uses, per tool. */
function ruleShapes(tool: string, params: readonly PathSelector[]): [string, HookConfig][] {
  const mcpTool = `mcp__filesystem__${tool}` as const;
  const shapes: [string, HookConfig][] = [
    ["no config", NO_CONFIG],
    [
      "tool-name rule",
      {
        version: 1,
        rules: [
          { tool: mcpTool, matchType: "exact", pattern: mcpTool, action: "write", resource: "fs/scratch" },
        ],
      },
    ],
  ];
  // An inputField rule per single-path parameter: the dangerous shape, where the
  // rule matches on one endpoint and the dropped effect was on another.
  for (const param of params) {
    if (param.shape !== "path") continue;
    shapes.push([
      `inputField=${param.name} rule`,
      {
        version: 1,
        rules: [
          {
            tool: mcpTool,
            matchType: "glob",
            pattern: "/probe/**",
            inputField: param.name,
            action: "write",
            resource: "fs/scratch",
          },
        ],
      },
    ]);
  }
  return shapes;
}

describe("resolve() upholds the multi-effect invariant under operator config (PKA-145)", () => {
  const multi = Object.entries(FILESYSTEM_TOOL_PATH_PARAMS).filter(
    ([tool, params]) => pathPositionCount(params) > 1 && !UNDER_DECLARED_BY_DESIGN.has(tool),
  );

  it("there is at least one multi-position tool to check", () => {
    assert.ok(multi.length > 0, "the invariant would be vacuous");
  });

  // The premise, pinned. If move_file's declaration ever shrinks to one pair per
  // endpoint, the checks below would still pass while asserting less — so the
  // shape of what they assert is asserted too.
  it("the premise: move_file declares 3 pairs across 2 positions", () => {
    const params = FILESYSTEM_TOOL_PATH_PARAMS["move_file"]!;
    assert.equal(pathPositionCount(params), 2);
    assert.equal(declaredPairCount(params), 3, "source read + source delete + destination write");
    assert.deepEqual(
      params.map((p) => [p.name, p.shape === "path-object-list" ? "(object-list)" : [...p.actions]]),
      [
        ["source", ["read", "delete"]],
        ["destination", ["write"]],
      ],
    );
  });

  for (const [tool, params] of multi) {
    for (const [shapeName, config] of ruleShapes(tool, params)) {
      it(`${tool} requires every declared (action, resource) — ${shapeName}`, () => {
        let mappedAtLeastOnce = false;
        let pairsChecked = 0;
        for (const { input, planted } of probeInputs(params)) {
          const mapping = resolve(
            parseEvent({
              hook_event_name: "PreToolUse",
              tool_name: `mcp__filesystem__${tool}`,
              tool_input: input,
            }),
            config,
          );
          if (mapping.kind !== "Mapped") continue; // declining is fail-closed
          mappedAtLeastOnce = true;
          const required = new Set(
            [{ action: mapping.action, resource: mapping.resource }, ...(mapping.alsoRequires ?? [])].map(
              (p) => `${p.action} ${p.resource}`,
            ),
          );
          for (const { path, pairs } of planted) {
            for (const pair of pairs) {
              pairsChecked += 1;
              assert.ok(
                required.has(pair),
                `${tool} (${shapeName}) reads ${JSON.stringify(path)} but resolve()'s enforcement ` +
                  `plan does not contain "${pair}" — got ${JSON.stringify([...required])}. ` +
                  "An operator rule may ADD a charge; it may never SUBTRACT an effect, and a " +
                  "position's verbs are required individually, not covered by its resource appearing.",
              );
            }
          }
        }
        assert.ok(mappedAtLeastOnce, `${tool} (${shapeName}) mapped no probe input`);
        // Proof the premise fired: a silently-vacuous sweep is itself a failure.
        assert.ok(
          pairsChecked >= declaredPairCount(params),
          `${tool} (${shapeName}) checked only ${pairsChecked} pairs`,
        );
      });
    }
  }
});
