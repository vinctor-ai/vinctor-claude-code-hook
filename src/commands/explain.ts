import { readFileSync } from "node:fs";
import { collectConfigErrors } from "../config.js";
import { HookError } from "../errors.js";
import { evaluateRule, getInputForRule, resolve, sortBySpecificity } from "../mapping.js";
import { parseEvent } from "../parser.js";
import type { BuiltinOutcome, ExplainResult, HookConfig, ParsedEvent, Rule, ShadowedRule } from "../types.js";

export type RunExplainOpts = {
  // The event JSON comes from a file path OR raw content (e.g. piped on stdin).
  // Exactly one is required; eventRaw wins if both are given.
  eventPath?: string;
  eventRaw?: string;
  configPath: string;
  env: Record<string, string | undefined>;
  readFile?: (path: string) => string;
};

export function runExplain(opts: RunExplainOpts): ExplainResult {
  const readFile = opts.readFile ?? ((p: string) => readFileSync(p, "utf8"));

  // 1. Obtain the event JSON from raw content or a file. A missing/unreadable/
  //    non-JSON event is a caller mistake — let it throw so the CLI maps it to exit 2.
  let eventRaw: string;
  if (opts.eventRaw !== undefined) {
    eventRaw = opts.eventRaw;
  } else if (opts.eventPath !== undefined) {
    eventRaw = readFile(opts.eventPath);
  } else {
    throw new Error("explain requires an event (a file path or JSON on stdin)");
  }
  let eventJson: unknown;
  try {
    eventJson = JSON.parse(eventRaw);
  } catch (e) {
    throw new Error(`event file is not valid JSON: ${(e as Error).message}`);
  }

  // 2. Resolve + load config. Absent → built-ins only. Present but invalid →
  //    config_error.
  const configPath = resolveConfigPath(opts);
  const configRead = tryReadConfig(readFile, configPath);
  if (configRead.kind === "invalid") {
    return { command: "explain", decision: "config_error", configPath, errors: configRead.errors };
  }
  const config: HookConfig = configRead.config;

  // 3. Parse the event.
  let parsed: ParsedEvent;
  try {
    parsed = parseEvent(eventJson);
  } catch (e) {
    if (e instanceof HookError && (e.code === "malformed_payload" || e.code === "parse_unsafe")) {
      return { command: "explain", decision: "parse_error", errorCode: e.code, message: e.message };
    }
    throw e;
  }

  // 4. Resolve the mapping. matchInput is the string a config rule would match
  //    against (a representative neutral rule yields the tool's natural input).
  const matchInput = getInputForRule(neutralRule(parsed.tool), parsed) ?? "";
  // PKA-128: explain must answer for the SAME policy the hook would apply, or
  // an operator debugging a strict deny is shown a mapping that will not happen.
  const hostnamePolicy = opts.env.VINCTOR_NET_HOSTNAME_POLICY;
  const mapping = resolve(parsed, config, undefined, { hostnamePolicy });

  // PKA-254: which config rules MATCHED this event, independent of whether any
  // of them decided it. `resolve` returns only the winning pair, so the fact
  // that a rule was considered and lost was unrecoverable from its output —
  // which is exactly what the operator had no way to consult.
  const matchedConfigRules = matchingConfigRules(parsed, config);
  const decidedByConfig = mapping.kind === "Mapped" && mapping.source === "config";
  // A rule is SHADOWED when it matched and config did not decide. There is only
  // one way for that to happen: a built-in resolved the call before the config
  // layer ran (the Bash classifier gate, or a classifier refusal that config may
  // not subtract). When config DID decide, the runners-up merely lost the
  // specificity sort to another config rule — ordinary precedence among peers,
  // not shadowing, and reporting it as such would be false.
  const shadowedRules: ShadowedRule[] = decidedByConfig
    ? []
    : matchedConfigRules.map((rule) => ({ rule, shadowedBy: "builtin" as const }));

  if (mapping.kind === "Unmapped") {
    return {
      command: "explain",
      tool: parsed.tool,
      matchInput,
      decision: "unmapped",
      // PKA-165: the whole point. A refusal to guess and a coverage hole were
      // byte-identical here.
      reason: mapping.reason,
      action: null,
      resource: null,
      source: null,
      rule: null,
      shadowedRules,
      builtinOutcome: null,
    };
  }
  if (mapping.kind === "Blocked") {
    // PKA-128: report the refusal explicitly. `explain` exists so an operator
    // can see WHY a call will be blocked before it happens.
    return { command: "explain", tool: parsed.tool, matchInput, decision: "blocked", reason: mapping.reason, action: null, resource: null, source: null, rule: null };
  }
  // PKA-148 review: explain must report what the hook will actually DO. A
  // recognized tool with an uninterpretable target is denied, not deferred, so
  // reporting it as `unmapped` here would tell an operator the call reaches the
  // user when it is in fact refused. The message is deliberately generic — the
  // caller's path may be credential-shaped and must not be echoed back.
  if (mapping.kind === "ParseUnsafe") {
    return {
      command: "explain",
      decision: "parse_error",
      errorCode: "parse_unsafe",
      message: "tool arguments could not be safely interpreted; the call is denied",
    };
  }
  return {
    command: "explain",
    tool: parsed.tool,
    matchInput,
    decision: "mapped",
    action: mapping.action,
    resource: mapping.resource,
    alsoRequires: [...(mapping.alsoRequires ?? [])],
    source: mapping.source,
    rule: mapping.source === "config" ? (matchedConfigRules[0] ?? null) : null,
    shadowedRules,
    // PKA-254: the precedence runs both ways. When a config rule wins, show what
    // it displaced — PKA-143 recorded config overriding a built-in mapping, and
    // that direction was as invisible as the reverse.
    builtinOutcome: decidedByConfig ? builtinOnlyOutcome(parsed, hostnamePolicy) : null,
  };
}

/**
 * The mapping the BUILT-INS alone would produce — the same `resolve`, with the
 * operator's rules removed. Pure and cheap (no I/O), and it re-uses the real
 * resolver rather than restating its precedence, so it cannot drift from it.
 */
function builtinOnlyOutcome(parsed: ParsedEvent, hostnamePolicy: string | undefined): BuiltinOutcome {
  const r = resolve(parsed, { version: 1, rules: [] }, undefined, { hostnamePolicy });
  switch (r.kind) {
    case "Mapped":
      return {
        decision: "mapped",
        action: r.action,
        resource: r.resource,
        // Built-ins only, so `config` is unreachable here; narrow for the type.
        source: r.source === "config" ? "defaults" : r.source,
      };
    case "Unmapped":
      return { decision: "unmapped", reason: r.reason };
    case "Blocked":
      return { decision: "blocked", reason: r.reason };
    case "ParseUnsafe":
      return { decision: "parse_unsafe" };
  }
}

function resolveConfigPath(opts: RunExplainOpts): string {
  const override = opts.env.VINCTOR_CLAUDE_CODE_HOOK_CONFIG;
  if (typeof override === "string" && override.length > 0) return override;
  return opts.configPath;
}

type ConfigRead =
  | { kind: "ok"; config: HookConfig }
  | { kind: "invalid"; errors: ReturnType<typeof collectConfigErrors> };

function tryReadConfig(readFile: (p: string) => string, path: string): ConfigRead {
  // A config file that cannot be read (absent or unreadable) means built-ins
  // only — explain treats a throwing read as "no config".
  let raw: string;
  try {
    raw = readFile(path);
  } catch {
    return { kind: "ok", config: { version: 1, rules: [] } };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return { kind: "invalid", errors: [{ ruleIndex: null, field: null, message: `config is not valid JSON: ${(e as Error).message}` }] };
  }
  const errors = collectConfigErrors(parsed);
  if (errors.length > 0) return { kind: "invalid", errors };
  return { kind: "ok", config: parsed as HookConfig };
}

// A rule with no inputField, so getInputForRule returns the tool's natural input
// string (command / path / host / query / mcp tool name) for display.
function neutralRule(tool: string): Rule {
  return { tool: tool as Rule["tool"], matchType: "exact", pattern: "", action: "read", resource: "x" };
}

/**
 * Every config rule that matches this event, most specific first. Mirrors
 * `resolve`'s config-layer filter + specificity sort, so `[0]` is the rule
 * `resolve` would have applied had it reached the config layer.
 *
 * PKA-254: this used to return only `[0]`, and only when config had won. The
 * rules it discarded are precisely the evidence an operator needs when config
 * did NOT win — that the rule matched and something else decided first.
 */
function matchingConfigRules(parsed: ParsedEvent, config: HookConfig): Rule[] {
  const candidates = config.rules.filter((r) => {
    if (r.tool !== parsed.tool) return false;
    const input = getInputForRule(r, parsed);
    if (input === null) return false;
    return evaluateRule(r, parsed.tool, input);
  });
  return sortBySpecificity(candidates);
}
