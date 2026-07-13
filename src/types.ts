import type { DenyCode } from "./errors.js";
export type { DenyCode };

export type PreToolUseEvent = {
  hook_event_name: "PreToolUse";
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  permission_mode?: string;
  tool_name: string;
  tool_input: Record<string, unknown>;
  tool_use_id?: string;
};

export type Action = "read" | "write" | "execute" | "deploy" | "delete" | "send";

export type V01Tool = "Bash" | "Read" | "Write" | "Edit" | "MultiEdit";
export type WebTool = "WebFetch" | "WebSearch";
export type MCPToolName = `mcp__${string}__${string}`;
export type ToolName = V01Tool | WebTool | MCPToolName;

// Back-compat alias for v0.1.0 imports
export type SupportedTool = V01Tool;

export type MatchType = "exact" | "prefix" | "glob";

export type Rule = {
  tool: ToolName;
  matchType: MatchType;
  pattern: string;
  inputField?: string;
  action: Action;
  resource: string;
};

export type HookConfig = { version: 1; rules: Rule[] };

export type BashParsed = {
  tool: "Bash";
  rawCommand: string;
  normalizedCommand: string;
  firstToken: string;
  /** Event cwd, when present and sane — classifiers may resolve command context from it. */
  cwd?: string;
};

export type FileParsed = {
  tool: "Read" | "Write" | "Edit" | "MultiEdit";
  rawPath: string;
  normalizedPath: string;
};

export type WebFetchParsed = {
  tool: "WebFetch";
  rawUrl: string;
  host: string;
  scope: "internal" | "external";
};

export type WebSearchParsed = {
  tool: "WebSearch";
  query: string;
};

export type MCPParsed = {
  tool: MCPToolName;
  toolName: string;
  toolInput: Record<string, unknown>;
};

export type ParsedEvent = BashParsed | FileParsed | WebFetchParsed | WebSearchParsed | MCPParsed;

export type Mapped = {
  kind: "Mapped";
  action: Action;
  resource: string;
  source: "config" | "classifier" | "defaults";
};
export type Unmapped = { kind: "Unmapped" };
export type MappingResult = Mapped | Unmapped;

export type ClassifierResult =
  | { kind: "Mapped"; action: Action; resource: string }
  | { kind: "RecognizedButUnclassified" }
  | { kind: "NotApplicable" };

export type Decision = "allow" | "deny" | "ask";

export type HookOutput = {
  hookSpecificOutput: {
    hookEventName: "PreToolUse";
    permissionDecision: Decision;
    permissionDecisionReason?: string;
  };
};

// --- validate / explain subcommand result types ---

export type ConfigError = {
  ruleIndex: number | null; // null for top-level errors (version, rules array, JSON parse)
  field: string | null;     // e.g. "action", "inputField"; null for top-level
  message: string;
};

export type ValidateResult = {
  command: "validate";
  configPath: string;
  ok: boolean;
  ruleCount: number;
  errors: ConfigError[];
  note?: string;
};

export type ListDefaultsResult = {
  command: "list-defaults";
  patternDefaults: Array<{ tool: string; matchType: MatchType; pattern: string; action: Action; resource: string }>;
  bashClassifiers: string[];
  mcpServers: Record<string, string[]>;
  webFetch: string;
};

export type ExplainRule = {
  tool: string;
  matchType: MatchType;
  pattern: string;
  inputField?: string;
  action: Action;
  resource: string;
};

export type ExplainResult =
  | {
      command: "explain";
      tool: string;
      matchInput: string;
      decision: "mapped";
      action: Action;
      resource: string;
      source: "config" | "classifier" | "defaults";
      rule: ExplainRule | null;
    }
  | {
      command: "explain";
      tool: string;
      matchInput: string;
      decision: "unmapped";
      action: null;
      resource: null;
      source: null;
      rule: null;
    }
  | {
      command: "explain";
      decision: "parse_error";
      errorCode: "malformed_payload" | "parse_unsafe";
      message: string;
    }
  | {
      command: "explain";
      decision: "config_error";
      configPath: string;
      errors: ConfigError[];
    };
