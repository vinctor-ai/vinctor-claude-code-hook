import type { ExplainResult, ListDefaultsResult, ValidateResult } from "../types.js";
import type { DoctorReport } from "./doctor.js";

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
  lines.push(report.ok ? "Result: no blocking problems." : "Result: ✗ blocking problem(s) above.");
  lines.push(`Note: ${report.caveat}`);
  return lines.join("\n");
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
    lines.push(`Decision: UNMAPPED → the hook would return "ask" (no rule or built-in matched)`);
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
    lines.push(`  rule:     ${res.rule.tool} ${res.rule.matchType} "${res.rule.pattern}"${res.rule.inputField ? ` [inputField=${res.rule.inputField}]` : ""}`);
  }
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
