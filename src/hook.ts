import { loadConfig } from "./config.js";
import { enforce, type EnforceEnv } from "./enforce-client.js";
import {
  HookError,
  InvalidConfigError,
  MalformedPayloadError,
  MissingAuthEnvError,
  ServiceUnavailableError,
  ParseUnsafeError,
  ActionDeniedError,
} from "./errors.js";
import { resolve } from "./mapping.js";
import { observe, type ObserveArgs } from "./observe-client.js";
import { allow, ask, denyFor } from "./output.js";
import { HostnamePolicyError } from "./errors.js";
import { parseEvent } from "./parser.js";
import { simulate, type SimulateEnv } from "./simulate-client.js";
import type { Action, HookOutput, Requirement } from "./types.js";

export type HookDeps = {
  env: Record<string, string | undefined>;
  fetchFn: typeof fetch;
  configPath: string;
  stderr?: (message: string) => void;
};

export async function handleEvent(input: unknown, deps: HookDeps): Promise<HookOutput> {
  const mode = enforcementMode(deps.env.VINCTOR_ENFORCEMENT_MODE);
  const permissiveMode = mode !== "enforce";
  let parsed;
  try {
    parsed = parseEvent(input);
  } catch (e) {
    return permissiveMode
      ? observeAndAllow([{ classification: "unmapped" }], deps)
      : errorOutput(e);
  }

  let config;
  try {
    config = loadConfig({ path: deps.configPath, env: deps.env });
  } catch (e) {
    return permissiveMode
      ? observeAndAllow([{ classification: "unmapped" }], deps)
      : errorOutput(e);
  }

  const effectiveConfigPath = deps.env.VINCTOR_CLAUDE_CODE_HOOK_CONFIG || deps.configPath;
  const mapping = resolve(parsed, config, effectiveConfigPath, {
    hostnamePolicy: deps.env.VINCTOR_NET_HOSTNAME_POLICY,
  });
  if (mode === "observe") {
    // PKA-145: observe NEVER BLOCKS, so for a compound operation every effect
    // actually happens — a move's source read and source delete included. An
    // audit record carrying only the primary pair therefore says a three-effect
    // operation was single-effect, which is the class of defect this whole
    // change exists to remove. Loop like enforce and simulate do; `ObserveArgs`
    // needs no change to carry them, one event per pair.
    return observeAndAllow(
      mapping.kind === "Mapped"
        ? requiredPairs(mapping).map((pair) => ({
            classification: "mapped" as const,
            action: pair.action,
            resource: pair.resource,
          }))
        : [{ classification: "unmapped" as const }],
      deps,
    );
  }
  if (mode === "simulate") {
    if (mapping.kind === "Unmapped") {
      return observeAndAllow([{ classification: "unmapped" }], deps);
    }
    // PKA-128: a strict-policy refusal is a decision, not something to simulate
    // past — simulate mode must not turn it into an allow.
    if (mapping.kind === "Blocked") {
      return denyFor(new HostnamePolicyError(mapping.reason));
    }
    // PKA-148 review: a refusal is a decision, not something to simulate past.
    // Simulate rehearses what enforce WOULD do; turning a hard deny into an
    // allow here would mean promoting a tool from simulate to enforce silently
    // changes a call from allowed to denied, which is the opposite of what a
    // rehearsal is for. Observe keeps its documented never-blocks contract.
    if (mapping.kind === "ParseUnsafe") {
      await observeBlockedUnmapped(
        { classification: "unmapped", outcome: "blocked_unmapped", tool_name: parsed.tool },
        deps,
      );
      return denyFor(new ParseUnsafeError("tool arguments could not be safely interpreted"));
    }
    if (!isPromotedTool(parsed.tool, deps.env.VINCTOR_ENFORCE_TOOLS)) {
      return simulateAndAllow(mapping, deps);
    }
  }
  if (mapping.kind === "Blocked") {
    // PKA-128: a refusal, not a hand-off. `ask` would defer to the user, and
    // under skip-permissions that leaves open the exact case the operator
    // turned strict on to close.
    await observeBlockedUnmapped(
      { classification: "unmapped", outcome: "blocked_unmapped", tool_name: parsed.tool },
      deps,
    );
    return denyFor(new HostnamePolicyError(mapping.reason));
  }

  // PKA-148 review: a tool we RECOGNIZE whose target we cannot express is a hard
  // deny, and no pair reaches /v1/enforce — authorizing the expressible subset
  // would permit a call that still touches the inexpressible one. The audit
  // record is best-effort and awaited, but a failed observation can never turn
  // this into an allow: `observeBlockedUnmapped` swallows its own errors and the
  // deny is returned unconditionally afterwards.
  if (mapping.kind === "ParseUnsafe") {
    await observeBlockedUnmapped(
      { classification: "unmapped", outcome: "blocked_unmapped", tool_name: parsed.tool },
      deps,
    );
    return denyFor(new ParseUnsafeError("tool arguments could not be safely interpreted"));
  }

  if (mapping.kind === "Unmapped") {
    await observeBlockedUnmapped(
      { classification: "unmapped", outcome: "blocked_unmapped", tool_name: parsed.tool },
      deps,
    );
    // PKA-165: the directive is still `ask` for BOTH unmapped reasons — this is
    // a deferral either way, and nothing about the verdict changes. Only the
    // reason the user is shown differs, so a deliberate refusal to guess reads
    // as one instead of as "never heard of it".
    return ask(mapping.reason);
  }

  return enforceMapped(mapping, deps);
}

async function enforceMapped(
  mapping: { action: Action; resource: string; alsoRequires?: readonly Requirement[] },
  deps: HookDeps,
): Promise<HookOutput> {
  // Mapped — now check auth env before calling /v1/enforce.
  const endpoint = deps.env.VINCTOR_ENDPOINT;
  const agentKey = deps.env.VINCTOR_AGENT_KEY;
  const grantRef = deps.env.VINCTOR_GRANT_REF;
  if (!endpoint || !agentKey || !grantRef) {
    return denyFor(new MissingAuthEnvError("required env not set"));
  }
  const env: EnforceEnv = {
    VINCTOR_ENDPOINT: endpoint,
    VINCTOR_AGENT_KEY: agentKey,
    VINCTOR_GRANT_REF: grantRef,
    VINCTOR_BOUNDARY_ID: deps.env.VINCTOR_BOUNDARY_ID,
  };

  try {
    // PKA-145: enforce the WHOLE required set — the primary pair plus every
    // additional effect the operation will cause. Sequential and
    // short-circuiting, exactly like vinctor-mcp-pep's gateChecks: the first
    // pair the PDP refuses ends the call, so partial authorization is a deny
    // rather than an allow on the cheapest effect.
    // PKA-148 review (LOW): what this loop does NOT record. Checks run in
    // requirement order and stop at the first denial, so for a DENIED call the
    // PDP only ever saw the pairs up to that point — the audit trail shows a
    // prefix of the required set, not the whole set the call would have caused.
    // The verdict is unaffected (any denial denies), but "which effects were
    // evaluated" is order-dependent, and the primary pair is chosen by a
    // reporting convention (first sensitive path / source fork), so two calls
    // with the same effect set can leave different records. Tracked as PKA-158;
    // not changed here because it is an execution-model change, not a fix.
    for (const check of requiredPairs(mapping)) {
      await enforce(check, env, deps.fetchFn);
    }
    return allow();
  } catch (e) {
    return errorOutput(e);
  }
}

/** The complete set a mapping must be authorized for; primary pair first. */
function requiredPairs(mapping: {
  action: Action;
  resource: string;
  alsoRequires?: readonly Requirement[];
}): Requirement[] {
  return [{ action: mapping.action, resource: mapping.resource }, ...(mapping.alsoRequires ?? [])];
}

async function simulateAndAllow(
  args: { action: Action; resource: string; alsoRequires?: readonly Requirement[] },
  deps: HookDeps,
): Promise<HookOutput> {
  const endpoint = deps.env.VINCTOR_ENDPOINT;
  const agentKey = deps.env.VINCTOR_AGENT_KEY;
  const grantRef = deps.env.VINCTOR_GRANT_REF;
  if (endpoint && agentKey && grantRef) {
    const env: SimulateEnv = {
      VINCTOR_ENDPOINT: endpoint,
      VINCTOR_AGENT_KEY: agentKey,
      VINCTOR_GRANT_REF: grantRef,
      VINCTOR_BOUNDARY_ID: deps.env.VINCTOR_BOUNDARY_ID,
    };
    // PKA-145: rehearse the same set enforce would check, so promoting a tool
    // from simulate to enforce does not surface pairs the dry run never showed.
    // Wrapping the whole loop in ONE try dropped pairs 2..n on a failure at pair
    // 1 — the exact audit-completeness bug this change exists to remove,
    // reintroduced one function away from the comment saying so. Each pair is
    // delivered independently, and they run concurrently because a rehearsal is
    // a RECORD, not a gate: nothing here can block, so there is no verdict to
    // short-circuit and no reason to pay N x the timeout in latency.
    const results = await Promise.allSettled(
      requiredPairs(args).map((check) => simulate(check, env, deps.fetchFn)),
    );
    if (results.some((r) => r.status === "rejected")) {
      deps.stderr?.(
        "vinctor-claude-hook: simulate delivery failed; tool execution was allowed",
      );
      // Simulation mode never blocks tool execution. Audit continuity remains
      // operator-visible and can be checked before promoting another tool.
    }
  } else {
    deps.stderr?.(
      "vinctor-claude-hook: simulate not attempted because required configuration is missing; tool execution was allowed",
    );
  }
  return allow();
}

async function observeAndAllow(argsList: readonly ObserveArgs[], deps: HookDeps): Promise<HookOutput> {
  const endpoint = deps.env.VINCTOR_ENDPOINT;
  const agentKey = deps.env.VINCTOR_AGENT_KEY;
  if (endpoint && agentKey) {
    // PKA-145: one observation per effect, and a failed delivery does NOT drop
    // the remaining records — the point is that the audit log shows a compound
    // operation as compound, so losing pairs 2..n to a transient failure on pair
    // 1 would defeat it.
    //
    // Concurrent, deliberately. An observation is a RECORD, not a gate: nothing
    // here can block the tool call, so there is no verdict to short-circuit.
    // Sequentially awaiting N calls that are each bounded by the 500ms observe
    // timeout made a 4-effect move stall the tool for ~2s where a single-effect
    // one stalls ~0.5s — a latency regression introduced by making the audit
    // record complete. `allSettled` keeps both properties: complete record,
    // one timeout's worth of latency. Enforce stays sequential because it IS a
    // gate and must short-circuit on the first deny.
    const results = await Promise.allSettled(
      argsList.map((args) =>
        observe(
          args,
          {
            VINCTOR_ENDPOINT: endpoint,
            VINCTOR_AGENT_KEY: agentKey,
            VINCTOR_BOUNDARY_ID: deps.env.VINCTOR_BOUNDARY_ID,
          },
          deps.fetchFn,
        ),
      ),
    );
    if (results.some((r) => r.status === "rejected")) {
      deps.stderr?.(
        "vinctor-claude-hook: observe delivery failed; tool execution was allowed",
      );
    }
  } else {
    deps.stderr?.(
      "vinctor-claude-hook: observe not attempted because required configuration is missing; tool execution was allowed",
    );
  }
  return allow();
}

/**
 * Report a blocked mapping gap to the central audit log (PKA-107).
 *
 * AWAITED, not fire-and-forget. `handleEvent` resolving is what lets the CLI
 * entrypoint reach `process.exit`, and that tears the process down on the next
 * microtask — so a `void observe(...)` here never actually left the machine, and
 * neither did its stderr diagnostic. The denial simply never reached the audit
 * log in production. Awaiting is affordable because `observe` is bounded by
 * DEFAULT_OBSERVE_TIMEOUT_MS (500ms), and that bound now spans the response body
 * read as well as the connect. The verdict itself is never changed by this.
 */
async function observeBlockedUnmapped(args: ObserveArgs, deps: HookDeps): Promise<void> {
  const endpoint = deps.env.VINCTOR_ENDPOINT;
  const agentKey = deps.env.VINCTOR_AGENT_KEY;
  if (!endpoint || !agentKey) {
    // Same audit gap as a failed delivery — the denial never reaches the log —
    // so it gets the same operator-visible diagnostic the observe and simulate
    // paths emit, rather than an invisible early return.
    deps.stderr?.(
      "vinctor-claude-hook: blocked-unmapped observation not attempted because required configuration is missing",
    );
    return;
  }
  try {
    await observe(
      args,
      {
        VINCTOR_ENDPOINT: endpoint,
        VINCTOR_AGENT_KEY: agentKey,
        VINCTOR_BOUNDARY_ID: deps.env.VINCTOR_BOUNDARY_ID,
      },
      deps.fetchFn,
    );
  } catch {
    deps.stderr?.("vinctor-claude-hook: blocked-unmapped observation failed");
  }
}

function errorOutput(e: unknown): HookOutput {
  if (e instanceof HookError) return denyFor(e);
  // Anything unexpected becomes service_unavailable rather than crashing the hook.
  return denyFor(new ServiceUnavailableError(String(e)));
}

function enforcementMode(value: string | undefined): "observe" | "simulate" | "enforce" {
  if (value === "observe" || value === "simulate") return value;
  return "enforce";
}

function isPromotedTool(tool: string, configured: string | undefined): boolean {
  if (!configured) return false;
  return configured.split(",").some((candidate) => candidate.trim() === tool);
}
