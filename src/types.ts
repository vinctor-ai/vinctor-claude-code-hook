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
  /** PKA-128: whether the parser resolved the host to a literal IP address. */
  literal: boolean;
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

/** One (action, resource) pair an operation must be authorized for. */
export type Requirement = { action: Action; resource: string };

/**
 * PKA-145. A compound operation causes several effects, and authorizing one of
 * them must not authorize the rest. `action`/`resource` above is the PRIMARY
 * pair — the canon-comparable mapping, unchanged — and `alsoRequires` carries
 * every OTHER pair the operation will cause. The hook enforces the primary pair
 * AND all of these, denying unless every one permits: partial authorization is
 * a deny. Absent (never empty) for a single-effect operation, so expressing a
 * set cannot silently promote ordinary work into multi-effect work.
 *
 * Same shape as vinctor-mcp-pep's MappedCall.alsoRequires, deliberately: one
 * vocabulary across the PEPs.
 */
export type Mapped = {
  kind: "Mapped";
  action: Action;
  resource: string;
  source: "config" | "classifier" | "defaults";
  alsoRequires?: readonly Requirement[];
};
export type Unmapped = { kind: "Unmapped" };
/**
 * A call the mapper refuses to authorize at all. Distinct from `Unmapped`,
 * which defers to the user: `Blocked` is a decision, not a hand-off. PKA-128
 * uses it for the opt-in strict hostname policy, where deferring would leave
 * the very case the policy exists to close open under skip-permissions.
 */
export type Blocked = { kind: "Blocked"; reason: string };

/**
 * A tool this hook DOES recognize, whose arguments it cannot safely interpret —
 * so the call is refused rather than deferred (PKA-148 review).
 *
 * `Unmapped` means "I do not recognize this tool", and `hook.ts` turns it into
 * `ask`: the documented compatibility escape hatch that lets unknown tools reach
 * the user. A recognized tool with an uninterpretable target is NOT that. It
 * will still execute, against something this hook could not name, so deferring
 * it is a fail-open — under `--dangerously-skip-permissions` an `ask` is
 * auto-approved and the call runs with no authorization at all.
 *
 * Carries no payload on purpose: the deny reason must not echo the caller's
 * path back out (it may be credential-shaped). The operator-facing distinction
 * lives in the `parse_unsafe` deny code, which is separate from
 * `malformed_payload`.
 */
export type ParseUnsafe = { kind: "ParseUnsafe" };

export type MappingResult = Mapped | Unmapped | Blocked | ParseUnsafe;

export type ClassifierResult =
  | { kind: "Mapped"; action: Action; resource: string; alsoRequires?: readonly Requirement[] }
  | { kind: "RecognizedButUnclassified" }
  | { kind: "ParseUnsafe" }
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
      decision: "blocked";
      reason: string;
      action: null;
      resource: null;
      source: null;
      rule: null;
    }
  | {
      command: "explain";
      tool: string;
      matchInput: string;
      decision: "mapped";
      action: Action;
      resource: string;
      /**
       * PKA-145: the OTHER pairs the hook would enforce for this call. Always
       * present on a mapped result (empty for a single-effect operation), so
       * `explain` cannot silently under-report a compound operation and leave
       * an operator unable to account for a denial.
       */
      alsoRequires: Requirement[];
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
