import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { observe } from "../src/observe-client.js";


const env = {
  VINCTOR_ENDPOINT: "http://vinctor.test/",
  VINCTOR_AGENT_KEY: "aak_test",
  VINCTOR_BOUNDARY_ID: "bnd_claude",
};


describe("observe client", () => {
  it("records a mapped observation without a grant or raw tool input", async () => {
    let url = "";
    let request: RequestInit | undefined;
    const fakeFetch: typeof fetch = async (input, init) => {
      url = String(input);
      request = init;
      return new Response(
        JSON.stringify({ status: "recorded", audit_event_id: "evt_test" }),
        { status: 200 },
      );
    };

    await observe(
      { classification: "mapped", action: "write", resource: "repo/feature/readme" },
      env,
      fakeFetch,
    );

    assert.equal(url, "http://vinctor.test/v1/observe");
    assert.equal(request?.method, "POST");
    const headers = new Headers(request?.headers);
    assert.equal(headers.get("x-agent-key"), "aak_test");
    assert.equal(headers.get("x-vinctor-boundary-id"), "bnd_claude");
    assert.deepEqual(JSON.parse(String(request?.body)), {
      classification: "mapped",
      action: "write",
      resource: "repo/feature/readme",
    });
  });

  it("records an unmapped observation with classification only", async () => {
    let body: unknown;
    const fakeFetch: typeof fetch = async (_input, init) => {
      body = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({ status: "recorded", audit_event_id: "evt_test" }),
        { status: 200 },
      );
    };

    await observe({ classification: "unmapped" }, env, fakeFetch);

    assert.deepEqual(body, { classification: "unmapped" });
  });

  it("rejects a success response without an audit event id", async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ status: "recorded" }), { status: 200 });

    await assert.rejects(observe({ classification: "unmapped" }, env, fakeFetch));
  });
});

// PKA-129 / PKA-116: the audit-id contract is identical on every path that
// treats a 200 as "recorded". A blank id is no evidence, so it fails closed
// exactly like a missing one. An id that merely CONTAINS spaces but has real
// characters is valid and is accepted unchanged.
describe("observe client — audit_event_id contract (PKA-129)", () => {
  const on200 = (body: unknown): typeof fetch =>
    (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch;
  const args = { classification: "mapped", action: "write", resource: "repo/x" } as const;

  const rejected: [string, unknown][] = [
    ["missing", { status: "recorded" }],
    ["null", { status: "recorded", audit_event_id: null }],
    ["empty string", { status: "recorded", audit_event_id: "" }],
    ["single space", { status: "recorded", audit_event_id: " " }],
    ["spaces", { status: "recorded", audit_event_id: "   " }],
    ["tab only", { status: "recorded", audit_event_id: "\t" }],
    ["newline only", { status: "recorded", audit_event_id: "\n" }],
    ["tab+newline", { status: "recorded", audit_event_id: " \t\n " }],
    ["NEL", { status: "recorded", audit_event_id: "\u0085" }],
    ["BOM", { status: "recorded", audit_event_id: "\uFEFF" }],
    ["zero-width space", { status: "recorded", audit_event_id: "\u200B" }],
    ["information separator", { status: "recorded", audit_event_id: "\u001C" }],
    ["number", { status: "recorded", audit_event_id: 123 }],
    ["array", { status: "recorded", audit_event_id: ["evt_1"] }],
    ["object", { status: "recorded", audit_event_id: { id: "evt_1" } }],
  ];
  for (const [name, body] of rejected) {
    it(`fails closed when audit_event_id is ${name}`, async () => {
      await assert.rejects(observe(args, env, on200(body)));
    });
  }

  it("accepts a normal id", async () => {
    await assert.doesNotReject(
      observe(args, env, on200({ status: "recorded", audit_event_id: "evt_ok" })),
    );
  });

  it("accepts an id that contains spaces but has real characters", async () => {
    await assert.doesNotReject(
      observe(args, env, on200({ status: "recorded", audit_event_id: " evt ok " })),
    );
  });
});
