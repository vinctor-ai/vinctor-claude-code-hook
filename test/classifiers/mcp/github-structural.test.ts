import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { resolve } from "../../../src/mapping.js";
import { parseEvent } from "../../../src/parser.js";
import {
  githubTools,
  GITHUB_MULTI_EFFECT,
  type GithubProbe,
} from "../../../src/classifiers/mcp/github.js";
import { slackTools } from "../../../src/classifiers/mcp/slack.js";
import type { HookConfig } from "../../../src/types.js";

/**
 * PKA-149 — the multi-effect invariant for github and slack, asserted against
 * the enforcement plan resolve() actually produces (not the classifier in
 * isolation), and comparing full (action, resource) pairs so a dropped VERB on
 * an already-present resource is caught.
 *
 * github had no positive contract before: fork_repository copied the source and
 * created a repo in the destination namespace while charging one pair, and the
 * predecessor invariant let it sit exempt because the namespace had no canon
 * form. PKA-150 gave it github/<owner>/_/repo; the exemption is gone and the
 * full set is declared in GITHUB_MULTI_EFFECT and proven here.
 *
 * slack was never guarded at all — clean today, but nothing stopped a future
 * multi-effect slack tool shipping silently. Every mapped slack tool is asserted
 * single-effect for the same reason github's non-declared tools are.
 *
 * Decoy identifiers only; nothing is fetched and no network is touched.
 */

const NO_CONFIG: HookConfig = { version: 1, rules: [] };
const PROBE: GithubProbe = { owner: "acme", repo: "api", organization: "decoy-org" };

// A rich input so a tool maps under the probe wherever it can: every segment a
// scope might read, plus the method arg the multi-method dispatcher needs.
const githubInput = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  owner: PROBE.owner,
  repo: PROBE.repo,
  organization: PROBE.organization,
  issue_number: 7,
  pull_number: 42,
  method: "run_workflow",
  workflow_id: "ci.yml",
  ...extra,
});

const slackInput: Record<string, unknown> = {
  channel_id: "C0123ABCD",
  filter_in_channel: "C0123ABCD",
  text: "decoy",
  timestamp: "1720000000.000100",
};

function plan(server: string, tool: string, input: Record<string, unknown>): string[] | null {
  const mapping = resolve(
    parseEvent({ hook_event_name: "PreToolUse", tool_name: `mcp__${server}__${tool}`, tool_input: input }),
    NO_CONFIG,
  );
  if (mapping.kind !== "Mapped") return null; // declining to map is fail-closed
  return [{ action: mapping.action, resource: mapping.resource }, ...(mapping.alsoRequires ?? [])].map(
    (p) => `${p.action} ${p.resource}`,
  );
}

const key = (p: { action: string; resource: string }): string => `${p.action} ${p.resource}`;

describe("github multi-effect contract, asserted against resolve() (PKA-149)", () => {
  it("every declared multi-effect tool is a real github tool", () => {
    for (const tool of Object.keys(GITHUB_MULTI_EFFECT)) {
      assert.ok(githubTools.includes(tool), `${tool}: declared multi-effect but not a mapped tool`);
    }
  });

  it("a declared tool's resolve() plan equals its full declared set, exactly", () => {
    for (const [tool, effects] of Object.entries(GITHUB_MULTI_EFFECT)) {
      const expected = effects(PROBE).map(key).sort();
      const actual = plan("github", tool, githubInput());
      assert.ok(actual, `${tool}: expected a mapping under the probe`);
      assert.deepEqual(
        [...new Set(actual)].sort(),
        expected,
        `${tool}: resolve()'s plan must equal the declared (action, resource) set — a dropped ` +
          "effect or a dropped verb on a present resource both fail here",
      );
    }
  });

  it("THE FIX, pinned: fork_repository charges source fork + source read + destination namespace write", () => {
    assert.deepEqual(plan("github", "fork_repository", githubInput())!.sort(), [
      "read github/acme/api/contents",
      "write github/acme/api/fork",
      "write github/decoy-org/_/repo",
    ]);
  });

  /**
   * PKA-148 review (MEDIUM): the cardinality checks below used to `continue` on
   * a tool that failed to map, which made them vacuous — forcing `push_files`
   * to RBU in an isolated copy left this suite GREEN. "Declined to map" is
   * fail-closed for THAT call, but it is not evidence about the tool's effect
   * set, and a tool silently losing its mapping is exactly the drift this suite
   * exists to catch.
   *
   * So every tool must map under the rich probe. Measured 2026-07-28: all 94
   * github tools and all 21 slack tools do, so these lists are empty — an
   * intentional non-mapper has to be a reviewable line with a reason, not an
   * `if (x === null) continue`.
   */
  const GITHUB_PROBE_EXEMPT: ReadonlyMap<string, string> = new Map();
  const SLACK_PROBE_EXEMPT: ReadonlyMap<string, string> = new Map();

  it("the probe exemptions are exactly the ones on the record, each with a reason", () => {
    for (const [tool, why] of [...GITHUB_PROBE_EXEMPT, ...SLACK_PROBE_EXEMPT]) {
      assert.ok(why.length > 0, `${tool}: an exemption must say why`);
    }
    assert.deepEqual([...GITHUB_PROBE_EXEMPT.keys()], [], "github probe exemptions must stay empty");
    assert.deepEqual([...SLACK_PROBE_EXEMPT.keys()], [], "slack probe exemptions must stay empty");
  });

  it("every OTHER mapped github tool MAPS under the probe and charges exactly one pair", () => {
    // The cardinality bound: a new multi-effect tool cannot ship as a silent
    // multi-charger, and a single-effect tool cannot grow a second pair, without
    // a declaration in GITHUB_MULTI_EFFECT. `pairs !== null` first, so a tool
    // that stops mapping fails here instead of being skipped.
    let checked = 0;
    for (const tool of githubTools) {
      if (tool in GITHUB_MULTI_EFFECT) continue;
      if (GITHUB_PROBE_EXEMPT.has(tool)) continue;
      const pairs = plan("github", tool, githubInput());
      assert.ok(
        pairs !== null,
        `${tool} does not map under the canonical probe. If that is intentional, add it to ` +
          "GITHUB_PROBE_EXEMPT with a reason; otherwise its mapping was lost.",
      );
      assert.equal(pairs.length, 1, `${tool} charges ${JSON.stringify(pairs)} but is not declared multi-effect`);
      checked += 1;
    }
    // Non-vacuity: the sweep must actually have covered the tool table.
    assert.ok(checked >= 90, `only ${checked} github tools checked — the sweep is nearly vacuous`);
  });

  it("every mapped slack tool MAPS under the probe and charges exactly one pair", () => {
    let checked = 0;
    for (const tool of slackTools) {
      if (SLACK_PROBE_EXEMPT.has(tool)) continue;
      const pairs = plan("slack", tool, slackInput);
      assert.ok(
        pairs !== null,
        `${tool} does not map under the canonical probe. If that is intentional, add it to ` +
          "SLACK_PROBE_EXEMPT with a reason; otherwise its mapping was lost.",
      );
      assert.equal(pairs.length, 1, `${tool} charges ${JSON.stringify(pairs)} — slack has no multi-effect declaration`);
      checked += 1;
    }
    assert.ok(checked >= 20, `only ${checked} slack tools checked — the sweep is nearly vacuous`);
  });
});
