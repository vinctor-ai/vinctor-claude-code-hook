import { ServiceUnavailableError } from "./errors.js";
import type { Action } from "./types.js";
import { hasUsableAuditEventId } from "./audit-event-id.js";


export const DEFAULT_OBSERVE_TIMEOUT_MS = 500;

export type ObserveEnv = {
  VINCTOR_ENDPOINT: string;
  VINCTOR_AGENT_KEY: string;
  VINCTOR_BOUNDARY_ID?: string;
};

export type ObserveArgs =
  | { classification: "mapped"; action: Action; resource: string }
  | {
      classification: "unmapped";
      outcome?: "blocked_unmapped";
      tool_name?: string;
      action?: Action;
      resource?: string;
    };


export async function observe(
  args: ObserveArgs,
  env: ObserveEnv,
  fetchFn: typeof fetch = fetch,
  timeoutMs: number = DEFAULT_OBSERVE_TIMEOUT_MS,
): Promise<void> {
  const url = env.VINCTOR_ENDPOINT.replace(/\/+$/, "") + "/v1/observe";
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Agent-Key": env.VINCTOR_AGENT_KEY,
  };
  if (env.VINCTOR_BOUNDARY_ID) {
    headers["X-Vinctor-Boundary-Id"] = env.VINCTOR_BOUNDARY_ID;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  // PKA-107: the blocked-unmapped observation is AWAITED before the hook returns
  // its verdict, so `timeoutMs` has to bound the whole call, not just the
  // headers. Clearing the timer as soon as `fetchFn` resolved left the body read
  // unbounded — a peer that answers 200 and then stalls mid-body hung the hook
  // forever (measured: it never returned). The timer now spans the body read too,
  // so the abort signal tears down a stalled response as well as a stalled
  // connect.
  try {
    let response: Response;
    try {
      response = await fetchFn(url, {
        method: "POST",
        headers,
        body: JSON.stringify(args),
        signal: controller.signal,
      });
    } catch (error) {
      throw new ServiceUnavailableError((error as Error).message);
    }

    if (response.status !== 200) {
      throw new ServiceUnavailableError(`/v1/observe returned ${response.status}`);
    }
    try {
      const body: unknown = await response.json();
      if (body !== null && typeof body === "object") {
        const result = body as { status?: unknown; audit_event_id?: unknown };
        if (
          result.status === "recorded" &&
          hasUsableAuditEventId(result.audit_event_id)
        ) {
          return;
        }
      }
    } catch {
      // Invalid, unreadable or aborted success body is not a recorded observation.
    }
    throw new ServiceUnavailableError("/v1/observe 200 without a recorded audit event");
  } finally {
    clearTimeout(timer);
  }
}
