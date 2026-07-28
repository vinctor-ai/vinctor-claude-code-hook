import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { simulate } from "../src/simulate-client.js";

const ENV = {
  VINCTOR_ENDPOINT: "http://vinctor.test/",
  VINCTOR_AGENT_KEY: "aak_test",
  VINCTOR_GRANT_REF: "grt_test",
  VINCTOR_BOUNDARY_ID: "bnd_claude",
};

describe("simulate client", () => {
  it("sends the strict request and accepts a recorded deny calculation", async () => {
    let url = "";
    let body: unknown;
    let boundary: string | null = null;
    const fakeFetch: typeof fetch = async (input, init) => {
      url = String(input);
      body = JSON.parse(String(init?.body));
      boundary = new Headers(init?.headers).get("x-vinctor-boundary-id");
      return new Response(
        JSON.stringify({
          status: "simulated",
          would_decision: "deny",
          audit_event_id: "evt_simulated",
        }),
        { status: 200 },
      );
    };

    const result = await simulate(
      { action: "deploy", resource: "container/docker.io/acme/api" },
      ENV,
      fakeFetch,
    );

    assert.equal(result, "deny");
    assert.equal(url, "http://vinctor.test/v1/simulate");
    assert.equal(boundary, "bnd_claude");
    assert.deepEqual(body, {
      grant_ref: "grt_test",
      action: "deploy",
      resource: "container/docker.io/acme/api",
    });
  });

  it("rejects an unverified success body", async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ status: "simulated", would_decision: "deny" }), {
        status: 200,
      });

    await assert.rejects(
      simulate({ action: "deploy", resource: "container/x" }, ENV, fakeFetch),
    );
  });
});

// PKA-129 / PKA-116: same audit-id contract on the simulate path.
describe("simulate client — audit_event_id contract (PKA-129)", () => {
  const on200 = (body: unknown): typeof fetch =>
    (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch;
  const args = { action: "write", resource: "repo/x" } as const;
  const base = { status: "simulated", would_decision: "permit" };

  const rejected: [string, unknown][] = [
    ["missing", { ...base }],
    ["null", { ...base, audit_event_id: null }],
    ["empty string", { ...base, audit_event_id: "" }],
    ["single space", { ...base, audit_event_id: " " }],
    ["spaces", { ...base, audit_event_id: "   " }],
    ["tab only", { ...base, audit_event_id: "\t" }],
    ["newline only", { ...base, audit_event_id: "\n" }],
    ["NEL", { ...base, audit_event_id: "\u0085" }],
    ["BOM", { ...base, audit_event_id: "\uFEFF" }],
    ["zero-width space", { ...base, audit_event_id: "\u200B" }],
    ["information separator", { ...base, audit_event_id: "\u001C" }],
    ["number", { ...base, audit_event_id: 123 }],
    ["array", { ...base, audit_event_id: ["evt_1"] }],
    ["object", { ...base, audit_event_id: { id: "evt_1" } }],
  ];
  for (const [name, body] of rejected) {
    it(`fails closed when audit_event_id is ${name}`, async () => {
      await assert.rejects(simulate(args, ENV, on200(body)));
    });
  }

  it("accepts a normal id", async () => {
    assert.equal(await simulate(args, ENV, on200({ ...base, audit_event_id: "evt_ok" })), "permit");
  });

  it("accepts an id that contains spaces but has real characters", async () => {
    assert.equal(
      await simulate(args, ENV, on200({ ...base, audit_event_id: " evt ok " })),
      "permit",
    );
  });
});
