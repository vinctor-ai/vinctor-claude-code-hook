import { canonicaliseHostPattern } from "./url.js";
import micromatch from "micromatch";
import type { Rule, SupportedTool, ToolName } from "./types.js";
import {
  classifyShellControlFlow,
  dispatchClassifier,
  dispatchMcpClassifier,
  mcpToolReadsSeveralPaths,
} from "./classifiers/index.js";
import { resolveStaticGitInvocation } from "./classifiers/git.js";
import { scanStaticShellWords } from "./classifiers/shell-words.js";
import { allDefaultsInOrder } from "./defaults/index.js";
import type { HookConfig, Mapped, MappingResult, Requirement, MCPParsed, ParsedEvent } from "./types.js";

function isMcpEvent(e: ParsedEvent): e is MCPParsed {
  return e.tool.startsWith("mcp__");
}

/**
 * PKA-165: the two unmapped outcomes, named. Every `Unmapped` this file returns
 * goes through one of these, so the reason is chosen at the site that KNOWS it
 * rather than reconstructed downstream — the reconstruction is what was
 * impossible before, and why `explain` and the hook both said "unmapped" for a
 * refusal and for a coverage hole alike.
 *
 * The mapping from the classifier's own vocabulary is mechanical:
 * `RecognizedButUnclassified` -> recognized_unclassified, `NotApplicable` ->
 * unrecognized. Sites that refuse WITHOUT consulting a classifier (unscannable
 * shell words, a code reinterpreter, an unsafe git invocation) are refusals in
 * exactly the same sense — this hook saw the operation and declined to name its
 * target — so they take recognized_unclassified too.
 */
const UNMAPPED_RECOGNIZED = { kind: "Unmapped", reason: "recognized_unclassified" } as const;
const UNMAPPED_UNRECOGNIZED = { kind: "Unmapped", reason: "unrecognized" } as const;

const SHELL_REINTERPRETERS = new Set(["sh", "ash", "bash", "zsh", "dash", "ksh", "csh", "tcsh", "fish"]);
const UNBOUNDED_EXECUTORS = new Set(["ssh", "awk", "gawk", "mawk", "nawk"]);
const CODE_REINTERPRETER_FLAGS: Readonly<Record<string, readonly RegExp[]>> = {
  node: [/^-e(?:$|.)/, /^--eval(?:=|$)/, /^-p(?:$|.)/, /^--print(?:=|$)/],
  nodejs: [/^-e(?:$|.)/, /^--eval(?:=|$)/, /^-p(?:$|.)/, /^--print(?:=|$)/],
  perl: [/^-[eE](?:$|.)/],
  php: [/^-r(?:$|.)/],
  ruby: [/^-e(?:$|.)/],
  lua: [/^-e(?:$|.)/],
  r: [/^-e(?:$|.)/, /^--expression(?:=|$)/],
  rscript: [/^-e(?:$|.)/, /^--expression(?:=|$)/],
  su: [/^-c(?:$|.)/, /^--command(?:=|$)/],
  env: [/^-[^-]*S(?:$|.)/, /^--split-string(?:=|$)/],
};

function isUnsafeShellReinterpreter(words: readonly string[]): boolean {
  const basename = (word: string): string => word.slice(word.lastIndexOf("/") + 1);
  return words.some((word, index) => {
    const executable = basename(word).toLowerCase();
    if (executable === "eval") return true;
    if (UNBOUNDED_EXECUTORS.has(executable)) return true;
    const codeFlags = /^python(?:\d+(?:\.\d+)*)?$/.test(executable)
      ? [/^-c(?:$|.)/]
      : CODE_REINTERPRETER_FLAGS[executable];
    if (codeFlags?.some((flag) => words.slice(index + 1).some((arg) => flag.test(arg)))) return true;
    if (!SHELL_REINTERPRETERS.has(executable)) return false;
    return words.slice(index + 1).some((arg) => /^-[^-]*c/.test(arg));
  });
}

/**
 * PKA-128: only the exact value "strict" opts in. An unset, empty, misspelled
 * or differently-cased value is the documented default, so a typo can never
 * silently turn enforcement on OR off.
 */
export function isStrictHostnamePolicy(raw: string | undefined): boolean {
  return raw === "strict";
}

export function evaluateRule(rule: Rule, tool: ToolName | SupportedTool, input: string): boolean {
  if (rule.tool !== tool) return false;
  // PKA-114: a WebFetch pattern is a HOST NAME, and the host we match it
  // against has already been lower-cased, punycoded and stripped of its DNS
  // root dot. Canonicalise the pattern through the SAME transforms — any
  // asymmetry between rule and input is a silent operator-side fail-open, since
  // the rule stops matching and the call falls through to the permissive
  // `net/external/<host>` built-in. Every other tool's pattern is a command or
  // path where case and a trailing dot are meaningful, so it stays byte-exact.
  const pattern = tool === "WebFetch" ? canonicaliseHostPattern(rule.pattern) : rule.pattern;
  switch (rule.matchType) {
    case "exact":
      return input === pattern;
    case "prefix":
      return input === pattern || input.startsWith(pattern + " ");
    case "glob":
      return micromatch.isMatch(input, pattern, { dot: true });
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

/**
 * The pattern specificity is measured on. PKA-114: WebFetch patterns are ranked
 * canonicalised, because matching canonicalises them — otherwise a trailing DNS
 * root dot is a free length point and `example.com.` outranks the `example.com`
 * the operator actually wrote, handing the weaker of two matching rules the win.
 */
function rankedPattern(rule: Rule): string {
  return rule.tool === "WebFetch" ? canonicaliseHostPattern(rule.pattern) : rule.pattern;
}

export function sortBySpecificity(rules: Rule[]): Rule[] {
  return [...rules].sort((a, b) => {
    const r = MATCHTYPE_RANK[a.matchType] - MATCHTYPE_RANK[b.matchType];
    if (r !== 0) return r;
    const pa = rankedPattern(a);
    const pb = rankedPattern(b);
    const lt = literalTokenCount(pb) - literalTokenCount(pa);
    if (lt !== 0) return lt;
    const wc = wildcardCount(pa) - wildcardCount(pb);
    if (wc !== 0) return wc;
    return pb.length - pa.length;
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

/**
 * PKA-145: an operator rule may ADD a charge; it may never SUBTRACT an effect.
 *
 * Operator config is resolved BEFORE the built-in classifiers, so a rule naming
 * a tool used to return a `Mapped` with no `alsoRequires` at all: the classifier
 * that builds move_file's three-effect set was never reached, and the original
 * exploit came back verbatim through config.
 *
 * The first fix unioned only `cls.alsoRequires`, which was still wrong. The
 * classifier deliberately OMITS the destination write from `alsoRequires` when
 * it equals its own primary pair — an assumption that holds only while the
 * primary IS the classifier's. Once config replaced the primary, that omitted
 * pair was never restored, so every config match silently dropped exactly one
 * requirement. For a sensitive DESTINATION that is a real effect: a plausible
 * rule ("a move whose source is under /tmp is a scratch write", matching on
 * `source`) let a /tmp-confined grant write into `~/.ssh`.
 *
 * So the classifier's FULL required set is unioned in — its primary pair
 * included — minus the rule's own pair. The operator's rule adds its charge on
 * top; it cannot remove an effect the operation will still cause. This is
 * exactly what resolveApplyPatch does per-op, where nothing is lost.
 *
 * A refusal is also not overridable. When the classifier DECLINES a call for a
 * tool it recognises as reading several paths, that is the safety decision
 * "never move an ambiguous target" — config must not turn it into a single-pair
 * permit. Single-path and unrecognised tools keep the documented escape hatch
 * where operator config is the only way to map them.
 *
 * A single-effect tool has nothing to union: its classifier primary IS the whole
 * effect, so unioning it back would double-charge every renamed read. Those
 * mappings are byte-identical to before.
 */
function withClassifierRequirements(mapped: Mapped, event: ParsedEvent): MappingResult {
  if (!isMcpEvent(event)) return mapped;
  const cls = dispatchMcpClassifier(event);
  // PKA-148 review: a refusal outranks an operator rename. The classifier
  // recognized this tool and could not express its target, so the call must not
  // be turned into a single-pair permit by a rule that matched on the tool name.
  // This is the same "config may ADD a charge, never SUBTRACT an effect" rule,
  // taken to its limit: config cannot subtract the refusal either.
  if (cls.kind === "ParseUnsafe") return { kind: "ParseUnsafe" };
  if (cls.kind !== "Mapped") {
    return mcpToolReadsSeveralPaths(event) ? UNMAPPED_RECOGNIZED : mapped;
  }
  if (cls.alsoRequires === undefined) return mapped; // single-effect: a rename is a rename
  const also: Requirement[] = [];
  for (const req of [{ action: cls.action, resource: cls.resource }, ...cls.alsoRequires]) {
    if (req.action === mapped.action && req.resource === mapped.resource) continue; // the rule's own pair
    if (also.some((c) => c.action === req.action && c.resource === req.resource)) continue;
    also.push(req);
  }
  return also.length > 0 ? { ...mapped, alsoRequires: also } : mapped;
}

export type ResolveOptions = {
  /** Raw VINCTOR_NET_HOSTNAME_POLICY value; anything but "strict" is the default. */
  hostnamePolicy?: string | undefined;
};

export function resolve(
  event: ParsedEvent,
  config: HookConfig,
  protectedConfigPath?: string,
  options: ResolveOptions = {},
): MappingResult {
  let bashClassifier: ReturnType<typeof dispatchClassifier> | undefined;
  if (event.tool === "Bash") {
    const controlFlow = classifyShellControlFlow(event.rawCommand, event.normalizedCommand);
    if (controlFlow.kind === "RecognizedButUnclassified") return UNMAPPED_RECOGNIZED;
    if (controlFlow.kind === "Mapped") {
      return { kind: "Mapped", action: controlFlow.action, resource: controlFlow.resource, source: "classifier" };
    }
    const shellWords = scanStaticShellWords(event.rawCommand);
    if (!shellWords.safe) return UNMAPPED_RECOGNIZED;
    if (isUnsafeShellReinterpreter(shellWords.words)) return UNMAPPED_RECOGNIZED;
    const gitInvocation = resolveStaticGitInvocation(shellWords.words);
    switch (gitInvocation.kind) {
      case "NotGit":
        if (shellWords.commented) return UNMAPPED_RECOGNIZED;
        bashClassifier = dispatchClassifier(event.firstToken, event.normalizedCommand, event.cwd, event.rawCommand);
        break;
      case "Unsafe":
        return UNMAPPED_RECOGNIZED;
      case "Command":
        bashClassifier = dispatchClassifier("git", gitInvocation.words.join(" "), event.cwd, event.rawCommand);
        if (bashClassifier.kind === "NotApplicable") return UNMAPPED_UNRECOGNIZED;
        if (
          gitInvocation.words[1] === "push" &&
          bashClassifier.kind === "Mapped" &&
          bashClassifier.action === "delete"
        ) {
          return {
            kind: "Mapped",
            action: bashClassifier.action,
            resource: bashClassifier.resource,
            source: "classifier",
          };
        }
        break;
    }
    // PKA-204: a Bash classifier refusal is checked HERE, ahead of operator
    // config and the defaults, because it outranks both. The MCP branch already
    // states the rule — config may ADD a charge, never SUBTRACT an effect, and
    // a refusal is an effect it cannot subtract (withClassifierRequirements,
    // above) — but that function returns early for non-MCP events, so on Bash
    // the refusal was reachable only at step 2, BELOW config. Two ways out
    // followed: a config rule matching the command turned `rm /` into a
    // single-pair permit, and with no rule the refusal degraded to `Unmapped`
    // -> `ask`, which `--dangerously-skip-permissions` auto-approves. Both are
    // the fail-open PKA-128 closed, re-entered through the Bash door.
    if (bashClassifier?.kind === "ParseUnsafe") return { kind: "ParseUnsafe" };
  }

  // 1. operator config
  const configCandidates = config.rules.filter((r) => {
    if (r.tool !== event.tool) return false;
    const ruleInput = getInputForRule(r, event);
    if (ruleInput === null) return false;
    return evaluateRule(r, event.tool, ruleInput);
  });
  if (configCandidates.length > 0) {
    const top = sortBySpecificity(configCandidates)[0]!;
    return withClassifierRequirements(
      { kind: "Mapped", action: top.action, resource: top.resource, source: "config" },
      event,
    );
  }

  // 2-MCP. built-in MCP classifier (operator config already had priority above).
  if (isMcpEvent(event)) {
    const cls = dispatchMcpClassifier(event);
    if (cls.kind === "Mapped") {
      // PKA-145: carry the classifier's full requirement set through. Dropping
      // it here would restore the defect one layer up.
      return {
        kind: "Mapped",
        action: cls.action,
        resource: cls.resource,
        source: "classifier",
        ...(cls.alsoRequires && cls.alsoRequires.length > 0 ? { alsoRequires: cls.alsoRequires } : {}),
      };
    }
    // A recognized tool we cannot interpret is refused; only a tool we do not
    // recognize falls through to the `ask` escape hatch (PKA-148 review).
    if (cls.kind === "ParseUnsafe") return { kind: "ParseUnsafe" };
    return cls.kind === "RecognizedButUnclassified" ? UNMAPPED_RECOGNIZED : UNMAPPED_UNRECOGNIZED;
  }

  // 2a. WebFetch universal built-in
  if (event.tool === "WebFetch") {
    // PKA-128: under the opt-in strict policy the universal built-in is
    // withheld for the one case this hook cannot account for — a host that is
    // not a literal IP AND classifies external, i.e. a public NAME whose
    // resolved destination we never see. Literal addresses are fully accounted
    // for by classification, and reserved internal names already classify
    // internal, so an external-only grant never covered them; both keep their
    // mapping. Operator config ran above, so a named host is still authorized.
    if (isStrictHostnamePolicy(options.hostnamePolicy) && !event.literal && event.scope === "external") {
      return { kind: "Blocked", reason: "hostname_not_literal" };
    }
    return {
      kind: "Mapped",
      action: "send",
      resource: `net/${event.scope}/${event.host}`,
      source: "defaults",
    };
  }

  // 2. built-in: classifier-aware refinement for Bash
  if (event.tool === "Bash") {
    const cls = bashClassifier ?? dispatchClassifier(event.firstToken, event.normalizedCommand, event.cwd, event.rawCommand);
    if (cls.kind === "Mapped") {
      return { kind: "Mapped", action: cls.action, resource: cls.resource, source: "classifier" };
    }
    // No ParseUnsafe branch here: the Bash block above returns on it before
    // config, so this step cannot observe one. Mutation-tested — adding a check
    // here survives every test, which is what unreachable code looks like.
    if (cls.kind === "RecognizedButUnclassified") {
      return UNMAPPED_RECOGNIZED;
    }
    // NotApplicable -> fall through to defaults
  }

  // 2b/3. default patterns
  const defaultCandidates = allDefaultsInOrder(protectedConfigPath).filter((r) => {
    if (r.tool !== event.tool) return false;
    const ruleInput = getInputForRule(r, event);
    if (ruleInput === null) return false;
    return evaluateRule(r, event.tool, ruleInput);
  });
  if (defaultCandidates.length > 0) {
    const top = sortBySpecificity(defaultCandidates)[0]!;
    return withClassifierRequirements(
      { kind: "Mapped", action: top.action, resource: top.resource, source: "defaults" },
      event,
    );
  }

  return UNMAPPED_UNRECOGNIZED;
}
