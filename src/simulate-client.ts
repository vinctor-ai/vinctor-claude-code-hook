import { ServiceUnavailableError } from "./errors.js";
import type { Action } from "./types.js";
import { hasUsableAuditEventId } from "./audit-event-id.js";

export const DEFAULT_SIMULATE_TIMEOUT_MS = 500;

export type SimulateEnv = {
  VINCTOR_ENDPOINT: string;
  VINCTOR_AGENT_KEY: string;
  VINCTOR_GRANT_REF: string;
  VINCTOR_BOUNDARY_ID?: string;
};

export type SimulateArgs = { action: Action; resource: string };
export type SimulatedDecision = "permit" | "deny";

export async function simulate(
  args: SimulateArgs,
  env: SimulateEnv,
  fetchFn: typeof fetch = fetch,
  timeoutMs: number = DEFAULT_SIMULATE_TIMEOUT_MS,
): Promise<SimulatedDecision> {
  const url = env.VINCTOR_ENDPOINT.replace(/\/+$/, "") + "/v1/simulate";
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Agent-Key": env.VINCTOR_AGENT_KEY,
  };
  if (env.VINCTOR_BOUNDARY_ID) {
    headers["X-Vinctor-Boundary-Id"] = env.VINCTOR_BOUNDARY_ID;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  // PKA-134: `timeoutMs` has to bound the whole call, not just the headers.
  // Clearing the timer as soon as `fetchFn` resolved left the body read below
  // outside the abort window — a peer that answers 200 and then stalls mid-body
  // hung `simulate` forever (measured: it never returned), and simulate mode is
  // awaited before the tool call proceeds. Same shape as observe-client: the
  // timer now spans the body read too.
  try {
    let response: Response;
    try {
      response = await fetchFn(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          grant_ref: env.VINCTOR_GRANT_REF,
          action: args.action,
          resource: args.resource,
        }),
        signal: controller.signal,
      });
    } catch (error) {
      throw new ServiceUnavailableError((error as Error).message);
    }

    if (response.status !== 200) {
      throw new ServiceUnavailableError(`/v1/simulate returned ${response.status}`);
    }
    try {
      const body: unknown = await response.json();
      if (body !== null && typeof body === "object") {
        const result = body as {
          status?: unknown;
          would_decision?: unknown;
          audit_event_id?: unknown;
        };
        if (
          result.status === "simulated" &&
          (result.would_decision === "permit" || result.would_decision === "deny") &&
          hasUsableAuditEventId(result.audit_event_id)
        ) {
          return result.would_decision;
        }
      }
    } catch {
      // Invalid, unreadable or aborted success body is not a recorded simulation.
    }
    throw new ServiceUnavailableError("/v1/simulate 200 without a recorded decision");
  } finally {
    clearTimeout(timer);
  }
}
