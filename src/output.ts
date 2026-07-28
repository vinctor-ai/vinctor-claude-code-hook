import type { DenyCode, HookError } from "./errors.js";
import type { HookOutput } from "./types.js";

export const ASK_REASON =
  "Vinctor authorization could not classify this tool call, so the decision was deferred to you. To route calls like this through authorization automatically, add a matching rule to the hook config (.vinctor/claude-code-hook.json)." as const;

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

export function ask(): HookOutput {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "ask",
      permissionDecisionReason: ASK_REASON,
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
