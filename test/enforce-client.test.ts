import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { enforce } from "../src/enforce-client.js";
import {
  ActionDeniedError,
  ServiceUnavailableError,
  GrantRevokedError,
  GrantExpiredError,
  GrantNotActiveError,
} from "../src/errors.js";

type FetchArgs = { url: string; init: RequestInit };
function mockFetch(args: FetchArgs[], make: () => Response): typeof fetch {
  return async (url, init) => {
    args.push({ url: String(url), init: init ?? {} });
    return make();
  };
}

const env = {
  VINCTOR_ENDPOINT: "http://vinctor.test/",
  VINCTOR_AGENT_KEY: "aak_test",
  VINCTOR_GRANT_REF: "grt_test",
};

describe("enforce client", () => {
  it("sends POST /v1/enforce with X-Agent-Key and the strict body", async () => {
    const calls: FetchArgs[] = [];
    const fakeFetch = mockFetch(calls, () => new Response(JSON.stringify({ decision: "permit", audit_event_id: "evt_test" }), { status: 200 }));
    await enforce({ action: "deploy", resource: "npm/package" }, env, fakeFetch);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, "http://vinctor.test/v1/enforce");
    assert.equal(calls[0]!.init.method, "POST");
    const headers = new Headers(calls[0]!.init.headers);
    assert.equal(headers.get("x-agent-key"), "aak_test");
    assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), {
      grant_ref: "grt_test", action: "deploy", resource: "npm/package",
    });
  });

  it("sends X-Vinctor-Boundary-Id when VINCTOR_BOUNDARY_ID is set", async () => {
    const calls: FetchArgs[] = [];
    const fakeFetch = mockFetch(calls, () => new Response(JSON.stringify({ decision: "permit", audit_event_id: "evt_test" }), { status: 200 }));
    await enforce(
      { action: "deploy", resource: "npm/package" },
      { ...env, VINCTOR_BOUNDARY_ID: "bnd_demo" },
      fakeFetch,
    );

    const headers = new Headers(calls[0]!.init.headers);
    assert.equal(headers.get("x-vinctor-boundary-id"), "bnd_demo");
  });

  it("returns void on 200 permit", async () => {
    const fakeFetch = mockFetch([], () => new Response(JSON.stringify({ decision: "permit", audit_event_id: "evt_test" }), { status: 200 }));
    await assert.doesNotReject(enforce({ action: "deploy", resource: "npm/package" }, env, fakeFetch));
  });

  it("throws ActionDeniedError on 403 deny", async () => {
    const fakeFetch = mockFetch([], () => new Response(JSON.stringify({ decision: "deny", error: "action_denied" }), { status: 403 }));
    await assert.rejects(enforce({ action: "deploy", resource: "npm/package" }, env, fakeFetch), ActionDeniedError);
  });

  // F5: lifecycle deny codes from the 403 `error` machine code map to distinct
  // errors; everything else (boundary_*, unknown, missing, non-JSON) → ActionDenied.
  const deny403 = (body: unknown) =>
    mockFetch([], () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status: 403 }));

  it("throws GrantRevokedError on 403 error=grant_revoked", async () => {
    await assert.rejects(
      enforce({ action: "deploy", resource: "npm/package" }, env, deny403({ error: "grant_revoked", reason: "grant grt_x is revoked" })),
      GrantRevokedError,
    );
  });
  it("throws GrantExpiredError on 403 error=grant_expired", async () => {
    await assert.rejects(
      enforce({ action: "deploy", resource: "npm/package" }, env, deny403({ error: "grant_expired" })),
      GrantExpiredError,
    );
  });
  it("throws GrantNotActiveError on 403 error=grant_not_active", async () => {
    await assert.rejects(
      enforce({ action: "deploy", resource: "npm/package" }, env, deny403({ error: "grant_not_active" })),
      GrantNotActiveError,
    );
  });
  it("403 with an unknown/boundary error code → ActionDeniedError (closed map)", async () => {
    await assert.rejects(
      enforce({ action: "deploy", resource: "npm/package" }, env, deny403({ error: "boundary_write_denied" })),
      ActionDeniedError,
    );
  });
  it("403 with no error field or non-JSON body → ActionDeniedError", async () => {
    await assert.rejects(enforce({ action: "deploy", resource: "npm/package" }, env, deny403({ decision: "deny" })), ActionDeniedError);
    await assert.rejects(enforce({ action: "deploy", resource: "npm/package" }, env, deny403("nope")), ActionDeniedError);
  });

  it("throws ServiceUnavailableError on 5xx", async () => {
    const fakeFetch = mockFetch([], () => new Response("oops", { status: 503 }));
    await assert.rejects(enforce({ action: "deploy", resource: "npm/package" }, env, fakeFetch), ServiceUnavailableError);
  });

  it("throws ServiceUnavailableError on network error", async () => {
    const fakeFetch: typeof fetch = async () => { throw new Error("ECONNREFUSED"); };
    await assert.rejects(enforce({ action: "deploy", resource: "npm/package" }, env, fakeFetch), ServiceUnavailableError);
  });

  it("throws ServiceUnavailableError on unexpected 4xx (e.g., 404 grant_not_found)", async () => {
    const fakeFetch = mockFetch([], () => new Response(JSON.stringify({ error: "grant_not_found" }), { status: 404 }));
    await assert.rejects(enforce({ action: "deploy", resource: "npm/package" }, env, fakeFetch), ServiceUnavailableError);
  });

  it("throws ServiceUnavailableError when the request exceeds timeoutMs", async () => {
    // fakeFetch never resolves on its own; aborts via signal.
    const fakeFetch: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        const signal = init?.signal;
        if (signal) {
          signal.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }
      });
    await assert.rejects(
      enforce({ action: "deploy", resource: "npm/package" }, env, fakeFetch, /* timeoutMs */ 25),
      ServiceUnavailableError,
    );
  });
});
