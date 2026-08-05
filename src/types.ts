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
/**
 * PKA-165. WHY a call did not map. The classifier has always known the
 * difference — `RecognizedButUnclassified` is a deliberate refusal to guess,
 * `NotApplicable` is "nothing here covers this" — but both collapsed into a bare
 * `Unmapped`, so `explain` and the hook's own directive said the same thing for
 * a refusal and for a coverage hole. An operator could not tell whether to write
 * a rule, widen a grant, or stop.
 *
 * Two values, because there are two operator-distinguishable situations:
 *
 * - `recognized_unclassified` — this hook recognized the operation and declined
 *   to name its target. `git push origin main` is the canonical case: the remote
 *   `origin` resolves through git config this hook cannot read, so guessing a
 *   repository would be worse than refusing. The call is deferred, not denied.
 * - `unrecognized` — no rule, classifier or default matched at all. A genuine
 *   coverage gap, and the one an operator config rule is meant to close.
 *
 * The same two values are used by vinctor-codex-hook, deliberately: one
 * vocabulary across the PEPs, even though the two hosts deliver it differently
 * (Claude Code carries it on the `ask` reason; Codex has no `ask` and abstains,
 * so it carries it on the diagnostic channel instead).
 *
 * NOT the same question as "was my rule considered?" — a rule can be pre-empted
 * under either reason. `ExplainResult.shadowedRules` answers that one (PKA-254).
 */
export type UnmappedReason = "recognized_unclassified" | "unrecognized";

export type Unmapped = { kind: "Unmapped"; reason: UnmappedReason };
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

/**
 * PKA-254: what the BUILT-INS alone would have decided, with operator config
 * removed. Reported whenever a config rule DID decide, so "my rule took effect"
 * is visible together with what it displaced — the direction PKA-143 recorded.
 * `null` when config did not decide, where it would only restate the decision.
 */
export type BuiltinOutcome =
  | { decision: "mapped"; action: Action; resource: string; source: "classifier" | "defaults" }
  | { decision: "unmapped"; reason: UnmappedReason }
  | { decision: "blocked"; reason: string }
  | { decision: "parse_unsafe" };

/**
 * PKA-254: a config rule that MATCHED this event and still did not produce the
 * decision, because a built-in resolved the call before the config layer ran.
 *
 * Reported from real use: an operator wrote a `git push` prefix rule with deny
 * intent, watched it not take effect, and had nothing to consult — `explain`
 * printed the same bare `unmapped` it prints for a command it has never heard
 * of. The rule was never "wrong"; it was never reached.
 */
export type ShadowedRule = { rule: ExplainRule; shadowedBy: "builtin" };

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
      /** PKA-254: config rules that matched but lost to a built-in. */
      shadowedRules: ShadowedRule[];
      /** PKA-254: what the built-ins alone would have decided; null when config did not win. */
      builtinOutcome: BuiltinOutcome | null;
    }
  | {
      command: "explain";
      tool: string;
      matchInput: string;
      decision: "unmapped";
      /** PKA-165: a deliberate refusal to guess, or a genuine coverage gap. */
      reason: UnmappedReason;
      action: null;
      resource: null;
      source: null;
      rule: null;
      /** PKA-254: config rules that matched but lost to a built-in. */
      shadowedRules: ShadowedRule[];
      builtinOutcome: null;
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
