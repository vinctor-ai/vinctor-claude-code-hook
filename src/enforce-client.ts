import {
  ActionDeniedError,
  ServiceUnavailableError,
  GrantRevokedError,
  GrantExpiredError,
  GrantNotActiveError,
  type HookError,
} from "./errors.js";
import type { Action } from "./types.js";
import { hasUsableAuditEventId } from "./audit-event-id.js";

export const DEFAULT_TIMEOUT_MS = 500;

// Closed map: the only 403 `error` machine codes we surface as a distinct deny.
// Everything else (scope-miss "action_denied", boundary_*, unknown, missing) →
// ActionDeniedError. We read ONLY this enumerable code — never the 403 body's
// free-text `reason`/`grant_id`/`audit_event_id`, which carry the grant id. A
// server code that is not a key here can never reach the model-facing message.
const DENY_BY_403_ERROR: Record<string, () => HookError> = {
  grant_revoked: () => new GrantRevokedError("/v1/enforce 403 grant_revoked"),
  grant_expired: () => new GrantExpiredError("/v1/enforce 403 grant_expired"),
  grant_not_active: () => new GrantNotActiveError("/v1/enforce 403 grant_not_active"),
};

async function denyErrorFor403(res: Response): Promise<HookError> {
  let code: unknown;
  try {
    const body: unknown = await res.json();
    if (body !== null && typeof body === "object") {
      code = (body as { error?: unknown }).error;
    }
  } catch {
    // non-JSON / unreadable body → generic action_denied
  }
  if (typeof code === "string") {
    const make = DENY_BY_403_ERROR[code];
    if (make) return make();
  }
  return new ActionDeniedError("/v1/enforce 403");
}

export type EnforceEnv = {
  VINCTOR_ENDPOINT: string;
  VINCTOR_AGENT_KEY: string;
  VINCTOR_GRANT_REF: string;
  VINCTOR_BOUNDARY_ID?: string;
};

export type EnforceArgs = { action: Action; resource: string };

function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, "") + path;
}

export async function enforce(
  args: EnforceArgs,
  env: EnforceEnv,
  fetchFn: typeof fetch = fetch,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<void> {
  const url = joinUrl(env.VINCTOR_ENDPOINT, "/v1/enforce");
  const body = JSON.stringify({
    grant_ref: env.VINCTOR_GRANT_REF,
    action: args.action,
    resource: args.resource,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  // PKA-134: `timeoutMs` has to bound the WHOLE call, and this one is awaited on
  // the verdict path. Clearing the timer as soon as `fetchFn` resolved — i.e.
  // when the response HEADERS arrive — left every body read below outside the
  // abort window, on the 200 permit path and the 403 deny path alike. A peer
  // that answers `200` with a `Content-Length` and then stops sending hung
  // `enforce` forever (measured: never returned), so the hook produced no
  // verdict at all rather than the fail-closed deny the design promises. Same
  // shape as observe-client: the timer now spans the body reads, so the abort
  // signal tears down a stalled response as well as a stalled connect.
  try {
    let res: Response;
    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "X-Agent-Key": env.VINCTOR_AGENT_KEY,
      };
      if (env.VINCTOR_BOUNDARY_ID) {
        headers["X-Vinctor-Boundary-Id"] = env.VINCTOR_BOUNDARY_ID;
      }
      res = await fetchFn(url, {
        method: "POST",
        headers,
        body,
        signal: controller.signal,
      });
    } catch (e) {
      throw new ServiceUnavailableError((e as Error).message);
    }

    if (res.status === 200) {
      // D-8: a permit is read from the response-body decision, not inferred from
      // the bare HTTP 200. The core always emits {decision:"permit", audit_event_id}
      // on a permit; a 200 that is not a verifiable permit fails closed (throwing
      // ServiceUnavailableError, which the hook maps to a block). We read these
      // fields ONLY to gate the call and never surface their values — same no-echo
      // discipline as the 403 path.
      let permitted = false;
      try {
        const body: unknown = await res.json();
        if (body !== null && typeof body === "object") {
          const b = body as { decision?: unknown; audit_event_id?: unknown };
          permitted =
            b.decision === "permit" &&
            hasUsableAuditEventId(b.audit_event_id);
        }
      } catch {
        // non-JSON / unreadable / aborted body → fail closed
      }
      if (permitted) return;
      throw new ServiceUnavailableError("/v1/enforce 200 without a verifiable permit");
    }
    if (res.status === 403) {
      throw await denyErrorFor403(res);
    }
    throw new ServiceUnavailableError(`/v1/enforce returned ${res.status}`);
  } finally {
    clearTimeout(timer);
  }
}
