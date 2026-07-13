import micromatch from "micromatch";
import type { Rule, SupportedTool, ToolName } from "./types.js";
import { dispatchClassifier, dispatchMcpClassifier } from "./classifiers/index.js";
import { allDefaultsInOrder } from "./defaults/index.js";
import type { HookConfig, MappingResult, MCPParsed, ParsedEvent } from "./types.js";

function isMcpEvent(e: ParsedEvent): e is MCPParsed {
  return e.tool.startsWith("mcp__");
}

export function evaluateRule(rule: Rule, tool: ToolName | SupportedTool, input: string): boolean {
  if (rule.tool !== tool) return false;
  switch (rule.matchType) {
    case "exact":
      return input === rule.pattern;
    case "prefix":
      return input === rule.pattern || input.startsWith(rule.pattern + " ");
    case "glob":
      return micromatch.isMatch(input, rule.pattern, { dot: true });
  }
}

const MATCHTYPE_RANK: Record<Rule["matchType"], number> = {
  exact: 0,
  prefix: 1,
  glob: 2,
};

function literalTokenCount(pattern: string): number {
  return pattern.split(/\s+/).filter((tok) => !tok.includes("*")).length;
}

function wildcardCount(pattern: string): number {
  return (pattern.match(/\*/g) ?? []).length;
}

export function sortBySpecificity(rules: Rule[]): Rule[] {
  return [...rules].sort((a, b) => {
    const r = MATCHTYPE_RANK[a.matchType] - MATCHTYPE_RANK[b.matchType];
    if (r !== 0) return r;
    const lt = literalTokenCount(b.pattern) - literalTokenCount(a.pattern);
    if (lt !== 0) return lt;
    const wc = wildcardCount(a.pattern) - wildcardCount(b.pattern);
    if (wc !== 0) return wc;
    return b.pattern.length - a.pattern.length;
  });
}

export function getInputForRule(rule: Rule, event: ParsedEvent): string | null {
  switch (event.tool) {
    case "Bash":
      return event.normalizedCommand;
    case "Read":
    case "Write":
    case "Edit":
    case "MultiEdit":
      return event.normalizedPath;
    case "WebFetch":
      return event.host;
    case "WebSearch":
      return event.query;
    default: {
      // MCP — `mcp__${string}__${string}` is the only remaining ParsedEvent branch.
      if (!rule.inputField) return event.toolName;
      const val = event.toolInput[rule.inputField];
      if (typeof val !== "string") return null;
      if (val.length === 0) return null;
      if (val.includes("\0")) return null;
      return val;
    }
  }
}

export function resolve(event: ParsedEvent, config: HookConfig): MappingResult {
  // 1. operator config
  const configCandidates = config.rules.filter((r) => {
    if (r.tool !== event.tool) return false;
    const ruleInput = getInputForRule(r, event);
    if (ruleInput === null) return false;
    return evaluateRule(r, event.tool, ruleInput);
  });
  if (configCandidates.length > 0) {
    const top = sortBySpecificity(configCandidates)[0]!;
    return { kind: "Mapped", action: top.action, resource: top.resource, source: "config" };
  }

  // 2-MCP. built-in MCP classifier (operator config already had priority above).
  if (isMcpEvent(event)) {
    const cls = dispatchMcpClassifier(event);
    if (cls.kind === "Mapped") {
      return { kind: "Mapped", action: cls.action, resource: cls.resource, source: "classifier" };
    }
    return { kind: "Unmapped" };
  }

  // 2a. WebFetch universal built-in
  if (event.tool === "WebFetch") {
    return {
      kind: "Mapped",
      action: "send",
      resource: `net/${event.scope}/${event.host}`,
      source: "defaults",
    };
  }

  // 2. built-in: classifier-aware refinement for Bash
  if (event.tool === "Bash") {
    const cls = dispatchClassifier(event.firstToken, event.normalizedCommand, event.cwd);
    if (cls.kind === "Mapped") {
      return { kind: "Mapped", action: cls.action, resource: cls.resource, source: "classifier" };
    }
    if (cls.kind === "RecognizedButUnclassified") {
      return { kind: "Unmapped" };
    }
    // NotApplicable -> fall through to defaults
  }

  // 2b/3. default patterns
  const defaultCandidates = allDefaultsInOrder().filter((r) => {
    if (r.tool !== event.tool) return false;
    const ruleInput = getInputForRule(r, event);
    if (ruleInput === null) return false;
    return evaluateRule(r, event.tool, ruleInput);
  });
  if (defaultCandidates.length > 0) {
    const top = sortBySpecificity(defaultCandidates)[0]!;
    return { kind: "Mapped", action: top.action, resource: top.resource, source: "defaults" };
  }

  return { kind: "Unmapped" };
}
