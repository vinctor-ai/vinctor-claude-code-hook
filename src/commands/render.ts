import type { BuiltinOutcome, ExplainResult, ExplainRule, ListDefaultsResult, ShadowedRule, UnmappedReason, ValidateResult } from "../types.js";
import { SETUP_COMMAND, type DoctorReport } from "./doctor.js";

const DOCTOR_GLYPH: Record<DoctorReport["checks"][number]["status"], string> = {
  pass: "✓",
  warn: "⚠",
  fail: "✗",
};

export function renderDoctorText(report: DoctorReport): string {
  const lines = ["vinctor-claude-hook doctor", ""];
  for (const c of report.checks) {
    lines.push(`${DOCTOR_GLYPH[c.status]} ${c.name}: ${c.detail}`);
  }
  lines.push("");
  lines.push(...doctorResultLines(report));
  lines.push(`Note: ${report.caveat}`);
  return lines.join("\n");
}

/**
 * The footer is what an operator reads first, so it carries the distinction the
 * report already makes: an unconfigured install is red, but it is red for a
 * different reason than a broken one, and it gets the next command rather than
 * a hunt through the lines above.
 */
function doctorResultLines(report: DoctorReport): string[] {
  switch (report.outcome) {
    case "ok":
      return ["Result: no blocking problems."];
    case "not_configured":
      return [
        "Result: ✗ not configured — the hook is installed, but nothing is being authorized yet.",
        `Next: run \`${SETUP_COMMAND}\` and export the VINCTOR_* values it prints.`,
      ];
    case "problem":
      return ["Result: ✗ blocking problem(s) above."];
  }
}

export function renderValidateText(res: ValidateResult): string {
  if (res.ok) {
    if (res.note) return `✓ ${res.note} (${res.configPath})`;
    return `✓ Valid — ${res.ruleCount} rule${res.ruleCount === 1 ? "" : "s"} (${res.configPath})`;
  }
  const lines = [`✗ Invalid config (${res.configPath}) — ${res.errors.length} error${res.errors.length === 1 ? "" : "s"}:`];
  for (const e of res.errors) {
    lines.push(`  ✗ ${e.message}`);
  }
  return lines.join("\n");
}

/** PKA-165: what each unmapped reason means, and what to do about it. */
const UNMAPPED_REASON_TEXT: Record<UnmappedReason, string> = {
  recognized_unclassified:
    "This hook recognized the operation but declined to name its target — a refusal to guess, not a coverage gap. Rewriting the call so the target is explicit (e.g. a push URL instead of a named remote) is what makes it classifiable.",
  unrecognized:
    "Nothing matched: no config rule, classifier or default covers this call. A config rule is the documented way to close that gap.",
};

function formatRule(rule: ExplainRule): string {
  const field = rule.inputField ? ` [inputField=${rule.inputField}]` : "";
  return `${rule.tool} ${rule.matchType} "${rule.pattern}"${field} -> ${rule.action}:${rule.resource}`;
}

function formatBuiltinOutcome(o: BuiltinOutcome): string {
  switch (o.decision) {
    case "mapped":
      return `${o.action}:${o.resource} (via ${o.source})`;
    case "unmapped":
      return `unmapped (${o.reason})`;
    case "blocked":
      return `blocked (${o.reason})`;
    case "parse_unsafe":
      return "a parse_unsafe deny";
  }
}

/**
 * PKA-254. The reported defect: an operator wrote a `git push` prefix rule,
 * watched it not take effect, and had nothing to consult. These lines are that
 * missing thing — the rule matched, and a built-in decided before the config
 * layer was reached.
 */
function renderShadowedRules(shadowed: readonly ShadowedRule[]): string[] {
  if (shadowed.length === 0) return [];
  const lines = [
    `  shadowed: ${shadowed.length} config rule${shadowed.length === 1 ? "" : "s"} matched this input but did NOT decide it —`,
    `            a built-in resolved the call before the operator-config layer ran.`,
  ];
  for (const s of shadowed) lines.push(`            ${formatRule(s.rule)}`);
  lines.push(`            Precedence is documented in docs/configuration.md.`);
  return lines;
}

export function renderExplainText(res: ExplainResult): string {
  if (res.decision === "parse_error") {
    return `Event could not be parsed: ${res.errorCode}\n  ${res.message}`;
  }
  if (res.decision === "config_error") {
    const lines = [`Config is invalid (${res.configPath}); fix it before explaining:`];
    for (const e of res.errors) lines.push(`  ✗ ${e.message}`);
    return lines.join("\n");
  }
  const lines = [
    `Tool:     ${res.tool}`,
    `Input:    ${res.matchInput}`,
  ];
  if (res.decision === "unmapped") {
    // PKA-165: the two unmapped outcomes call for different operator actions, so
    // they must not render as the same sentence.
    lines.push(`Decision: UNMAPPED (${res.reason}) → the hook would return "ask"`);
    lines.push(`  ${UNMAPPED_REASON_TEXT[res.reason]}`);
    lines.push(...renderShadowedRules(res.shadowedRules));
    return lines.join("\n");
  }
  if (res.decision === "blocked") {
    // PKA-128: a refusal is a decision an operator must be able to see and act
    // on — which host, and that a rule naming it would authorize it.
    lines.push(`Decision: BLOCKED (${res.reason})`);
    lines.push(`  input:    ${res.matchInput}`);
    lines.push(
      "  The strict hostname policy withholds the built-in for a host that is not a",
    );
    lines.push(
      "  literal IP. An operator config rule naming this host still authorizes it.",
    );
    return lines.join("\n");
  }
  lines.push(`Decision: MAPPED (via ${res.source})`);
  lines.push(`  action:   ${res.action}`);
  lines.push(`  resource: ${res.resource}`);
  if (res.rule) {
    lines.push(`  rule:     ${formatRule(res.rule)}`);
  }
  // PKA-254: the operator's rule won — say what it displaced, so the precedence
  // is visible from the side where config beats a built-in too.
  if (res.builtinOutcome) {
    lines.push(`  beat:     built-ins alone would have decided ${formatBuiltinOutcome(res.builtinOutcome)}`);
  }
  lines.push(...renderShadowedRules(res.shadowedRules));
  // PKA-145: a compound operation is several enforce calls, and `explain` has to
  // show all of them — otherwise an operator debugging a denial sees one pair
  // that looks fine and cannot account for the deny.
  if (res.alsoRequires.length > 0) {
    lines.push(`  also requires:`);
    for (const req of res.alsoRequires) {
      lines.push(`    ${req.action} : ${req.resource}`);
    }
  }
  const pairs = [{ action: res.action, resource: res.resource }, ...res.alsoRequires];
  lines.push(
    pairs.length === 1
      ? `Would call /v1/enforce with { action: "${res.action}", resource: "${res.resource}" }. (explain does not call the service.)`
      : `Would make ${pairs.length} /v1/enforce calls — ${pairs
          .map((p) => `{ action: "${p.action}", resource: "${p.resource}" }`)
          .join(", ")} — and only proceeds if all of them permit; the first deny ends the call. (explain does not call the service.)`,
  );
  return lines.join("\n");
}

export function renderListDefaultsText(res: ListDefaultsResult): string {
  const lines: string[] = [
    "Built-in coverage. Mandatory shell safety runs before operator config, and",
    "the authorization service makes the final permit/deny decision; this is only",
    "what the hook maps out of the box. Use `explain` for a specific call.",
    "",
    "Bash classifiers (recognized static commands map only selected high-impact",
    "operations; unsafe or unresolved forms fall to `ask`):",
    `  ${res.bashClassifiers.join(", ")}`,
    "",
    "Pattern defaults (exact built-in rules):",
  ];
  for (const r of res.patternDefaults) {
    lines.push(`  ${r.tool} ${r.matchType} "${r.pattern}" → ${r.action} : ${r.resource}`);
  }
  lines.push("");
  lines.push("MCP server classifiers (recognized tools; any other tool on these");
  lines.push("servers, and all other MCP servers, fall to `ask`):");
  for (const [server, tools] of Object.entries(res.mcpServers)) {
    lines.push(`  ${server} (${tools.length}): ${tools.join(", ")}`);
  }
  lines.push("");
  lines.push(`WebFetch: ${res.webFetch}`);
  return lines.join("\n");
}
