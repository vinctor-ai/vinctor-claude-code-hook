import type { DenyCode, HookError } from "./errors.js";
import type { HookOutput, UnmappedReason } from "./types.js";

/**
 * PKA-165: one reason string per unmapped outcome, because they call for
 * different operator actions.
 *
 * `unrecognized` keeps the wording this constant has always had — nothing
 * matched, and a config rule is the documented way to close that gap.
 *
 * `recognized_unclassified` must NOT say that. A built-in can resolve a call
 * before the config layer is reached (measured: a `git push` prefix rule never
 * runs for `git push origin main`), so telling an operator to add a rule is
 * advice that can silently fail — the precise complaint behind PKA-254. It
 * points at `explain` instead, which reports whether a rule was considered.
 *
 * Neither string echoes the caller's input. The command may be credential-shaped
 * and this text is model-facing.
 */
export const ASK_REASONS: Record<UnmappedReason, string> = {
  unrecognized:
    "Vinctor authorization could not classify this tool call, so the decision was deferred to you. To route calls like this through authorization automatically, add a matching rule to the hook config (.vinctor/claude-code-hook.json).",
  recognized_unclassified:
    "Vinctor authorization recognized this tool call but could not determine what it acts on, so the decision was deferred to you. This is a deliberate refusal to guess a target, not a gap in coverage — for example a push to a named git remote, whose repository this hook cannot resolve. Run `vinctor-claude-hook explain` on the call to see whether a config rule was considered, and what decided instead.",
};

/** Back-compat: the pre-PKA-165 single reason, now the `unrecognized` wording. */
export const ASK_REASON = ASK_REASONS.unrecognized;

export const DENY_TEMPLATES: Record<DenyCode, string> = {
  malformed_payload: "Denied by Vinctor authorization: malformed_payload.",
  parse_unsafe: "Denied by Vinctor authorization: parse_unsafe.",
  hostname_not_literal: "Denied by Vinctor authorization: hostname_not_literal.",
  invalid_config: "Denied by Vinctor authorization: invalid_config.",
  missing_auth_env:
    "Denied by Vinctor authorization (fail-closed): this tool call was classified and routed for authorization, but no Vinctor service is configured (set VINCTOR_ENDPOINT, VINCTOR_AGENT_KEY, and VINCTOR_GRANT_REF). Vinctor denies what it cannot evaluate, so this is a fail-closed deny — not a setup error. Configure the service to get a real allow/deny decision.",
  service_unavailable:
    "Denied by Vinctor authorization (fail-closed): this tool call was classified and routed for authorization, but the Vinctor service could not be reached. Vinctor denies what it cannot evaluate, so this is a fail-closed deny — not a setup error. Restore the service to get a real allow/deny decision.",
  action_denied: "Denied by Vinctor authorization: action_denied.",
  grant_revoked: "Denied by Vinctor authorization: grant_revoked.",
  grant_expired: "Denied by Vinctor authorization: grant_expired.",
  grant_not_active: "Denied by Vinctor authorization: grant_not_active.",
};

export function allow(): HookOutput {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "allow",
    },
  };
}

export function ask(reason: UnmappedReason): HookOutput {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "ask",
      permissionDecisionReason: ASK_REASONS[reason],
    },
  };
}

export function denyFor(error: HookError): HookOutput {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: DENY_TEMPLATES[error.code],
    },
  };
}
