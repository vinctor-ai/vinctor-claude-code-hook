// PKA-134: the configured timeout must bound the WHOLE request/response, not
// just the header exchange.
//
// `clearTimeout` used to fire the moment `fetch` resolved — which is when the
// response HEADERS arrive — so `await response.json()` ran outside the abort
// window. A peer that answers `200 OK` with a `Content-Length` and then stops
// sending was never timed out. On the enforce path that is worse than a deny:
// the call is AWAITED for the verdict, so the hook returned no verdict at all,
// wedging the host agent with no timeout and no diagnostic. The fail-closed
// behaviour the design promises never triggered, because control never
// returned.
//
// A unit test with a mocked `fetch` cannot catch this: the defect lives in the
// interaction between the abort timer and the real body stream. So every peer
// here is a REAL loopback TCP server that writes a status line and headers by
// hand and then stalls, and the enforce assertions drive the real entrypoint
// (`node dist/src/cli.js`) as well as the client.
//
// `node --test` has no default per-test timeout, so a regression would HANG the
// suite instead of failing it. Every case below therefore races the call
// against its own watchdog and asserts the watchdog did not win — that
// assertion IS the timing assertion, and it carries ~20x headroom over the
// 500ms client bound so a slow CI runner cannot make it flaky. Nothing here
// asserts an absolute byte or millisecond value derived from a Node default.
//
// Measured on loopback, claude-code-hook, before/after the fix:
//
//   enforce  connect-stall                506ms  ->  510ms
//   enforce  headers-then-body-stall 200  HUNG   ->  504ms
//   enforce  headers-then-body-stall 403  HUNG   ->  502ms
//   enforce  no-listener                    3ms  ->    3ms
//   enforce  unresolvable                  24ms  ->   21ms
//   simulate headers-then-body-stall 200  HUNG   ->  503ms
import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { createServer, type Server, type Socket, type AddressInfo } from "node:net";
import { resolve } from "node:path";
import { enforce, DEFAULT_TIMEOUT_MS } from "../src/enforce-client.js";
import { simulate } from "../src/simulate-client.js";
import { HookError } from "../src/errors.js";
import { DENY_TEMPLATES } from "../src/output.js";

const CLI = resolve(process.cwd(), "dist/src/cli.js");

// 20x the client's own bound — generous enough that a slow runner cannot trip
// it, and far below the ~300s undici body timeout that is the only other thing
// which would ever end a stalled read. Derived from the configured timeout
// rather than hard-coded, so it tracks the client instead of drifting from it.
const WATCHDOG_MS = 20 * DEFAULT_TIMEOUT_MS;
// The child also pays Node startup and module load, so it gets more room.
const CHILD_WATCHDOG_MS = 40 * DEFAULT_TIMEOUT_MS;

// Decoy credentials only. Never a real key, and every endpoint is loopback.
const DECOY_AGENT_KEY = "aak_decoy_pka134_key";
const DECOY_GRANT_REF = "grant_decoy_pka134";

// RFC 6761 reserves `.invalid` and requires resolvers to answer NXDOMAIN, so
// this contacts no host — it is the DNS-failure arm of "fast failure".
const UNRESOLVABLE_ENDPOINT = "http://pka134-does-not-resolve.invalid";

const MAPPED_EVENT = JSON.stringify({
  hook_event_name: "PreToolUse",
  tool_name: "WebFetch",
  tool_input: { url: "https://example.com/x" },
});

type Peer = { endpoint: string; close: () => Promise<void> };

/** A raw TCP peer on loopback, so the response bytes are written by hand. */
function rawPeer(onData: ((socket: Socket) => void) | null): Promise<Peer> {
  const open: Socket[] = [];
  const server: Server = createServer((socket) => {
    open.push(socket);
    socket.on("error", () => {});
    if (onData) socket.on("data", () => onData(socket));
  });
  return new Promise((done) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      done({
        endpoint: `http://127.0.0.1:${port}`,
        close: async () => {
          for (const socket of open) socket.destroy();
          await new Promise((r) => server.close(r));
        },
      });
    });
  });
}

/** Completes the TCP handshake and then never writes a byte. */
function connectStallPeer(): Promise<Peer> {
  return rawPeer(null);
}

/**
 * The PKA-134 peer: a full status line and headers — including a
 * `Content-Length` that promises a body — and then nothing, ever. This is what
 * a compromised host, a mid-failover service, or a TCP proxy that lost its
 * upstream looks like on the wire.
 */
function headersThenBodyStallPeer(status: 200 | 403): Promise<Peer> {
  const head =
    `HTTP/1.1 ${status} ${status === 200 ? "OK" : "Forbidden"}\r\n` +
    "Content-Type: application/json\r\n" +
    "Content-Length: 128\r\n" +
    "Connection: close\r\n\r\n";
  return rawPeer((socket) => socket.write(head));
}

/** A loopback port with nothing listening on it (connection refused). */
function deadEndpoint(): Promise<string> {
  return new Promise((done) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => done(`http://127.0.0.1:${port}`));
    });
  });
}

type Settled = { timedOut: boolean; resolved: boolean; ms: number; error?: unknown };

/** Race a call against a watchdog so a regression fails the test, not hangs it. */
async function settleWithin(ms: number, call: () => Promise<unknown>): Promise<Settled> {
  const started = Date.now();
  let watchdog: NodeJS.Timeout | undefined;
  const result = await Promise.race([
    call().then(
      () => ({ ok: true }) as const,
      (error: unknown) => ({ ok: false, error }) as const,
    ),
    new Promise<{ late: true }>((r) => {
      watchdog = setTimeout(() => r({ late: true }), ms);
    }),
  ]);
  clearTimeout(watchdog);
  const elapsed = Date.now() - started;
  if ("late" in result) return { timedOut: true, resolved: false, ms: elapsed };
  if (result.ok) return { timedOut: false, resolved: true, ms: elapsed };
  return { timedOut: false, resolved: false, ms: elapsed, error: result.error };
}

/**
 * Assert the call came back inside the bound AND failed closed with `code`.
 * The second half is the point: a bounded call that returned "allow" would be a
 * worse bug than the hang.
 */
function assertFailedClosed(settled: Settled, code: string, label: string): void {
  assert.equal(
    settled.timedOut,
    false,
    `${label}: did not return within ${WATCHDOG_MS}ms — the timeout does not bound the body read`,
  );
  assert.equal(
    settled.resolved,
    false,
    `${label}: returned successfully after ${settled.ms}ms; a stalled/unreachable peer must never permit`,
  );
  const error = settled.error;
  assert.ok(error instanceof HookError, `${label}: expected a HookError, got ${String(error)}`);
  assert.equal(error.code, code, `${label}: wrong fail-closed code after ${settled.ms}ms`);
}

type Run = { stdout: string; stderr: string; code: number | null; timedOut: boolean; ms: number };

/** Run the published entrypoint end to end, exactly as Claude Code does. */
function runHook(env: Record<string, string>, stdin: string): Promise<Run> {
  const childEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith("VINCTOR_")) childEnv[k] = v;
  }
  // A path that cannot exist → built-ins only, independent of the dev's tree.
  childEnv.VINCTOR_CLAUDE_CODE_HOOK_CONFIG = "__no_such_config__.json";
  Object.assign(childEnv, env);

  const started = Date.now();
  return new Promise<Run>((res, rej) => {
    const child = spawn(process.execPath, [CLI], { env: childEnv, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const watchdog = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, CHILD_WATCHDOG_MS);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d: string) => { stdout += d; });
    child.stderr.on("data", (d: string) => { stderr += d; });
    child.on("error", (e) => { clearTimeout(watchdog); rej(e); });
    child.on("close", (code) => {
      clearTimeout(watchdog);
      res({ stdout, stderr, code, timedOut, ms: Date.now() - started });
    });
    child.stdin.end(stdin);
  });
}

function decisionOf(stdout: string): { permissionDecision: string; permissionDecisionReason?: string } {
  const parsed = JSON.parse(stdout) as {
    hookSpecificOutput: { permissionDecision: string; permissionDecisionReason?: string };
  };
  return parsed.hookSpecificOutput;
}

describe("enforce-client: the timeout bounds the body read, not just the headers (PKA-134)", () => {
  it("fails closed within the bound when a 200 stalls mid-body", async () => {
    const peer = await headersThenBodyStallPeer(200);
    try {
      const settled = await settleWithin(WATCHDOG_MS, () =>
        enforce(
          { action: "execute", resource: "ci/test" },
          {
            VINCTOR_ENDPOINT: peer.endpoint,
            VINCTOR_AGENT_KEY: DECOY_AGENT_KEY,
            VINCTOR_GRANT_REF: DECOY_GRANT_REF,
          },
        ),
      );
      assertFailedClosed(settled, "service_unavailable", "headers-then-body-stall 200");
    } finally {
      await peer.close();
    }
  });

  it("fails closed within the bound when a 403 stalls mid-body", async () => {
    // The 403 path reads the body too (to pick the machine code), so it had the
    // identical unbounded read. An unreadable/aborted body degrades to the
    // generic deny — still a deny, which is the fail-closed direction.
    const peer = await headersThenBodyStallPeer(403);
    try {
      const settled = await settleWithin(WATCHDOG_MS, () =>
        enforce(
          { action: "execute", resource: "ci/test" },
          {
            VINCTOR_ENDPOINT: peer.endpoint,
            VINCTOR_AGENT_KEY: DECOY_AGENT_KEY,
            VINCTOR_GRANT_REF: DECOY_GRANT_REF,
          },
        ),
      );
      assertFailedClosed(settled, "action_denied", "headers-then-body-stall 403");
    } finally {
      await peer.close();
    }
  });

  it("fails closed within the bound when the connect stalls", async () => {
    // Already bounded before the fix; pinned so a future change cannot regress it.
    const peer = await connectStallPeer();
    try {
      const settled = await settleWithin(WATCHDOG_MS, () =>
        enforce(
          { action: "execute", resource: "ci/test" },
          {
            VINCTOR_ENDPOINT: peer.endpoint,
            VINCTOR_AGENT_KEY: DECOY_AGENT_KEY,
            VINCTOR_GRANT_REF: DECOY_GRANT_REF,
          },
        ),
      );
      assertFailedClosed(settled, "service_unavailable", "connect-stall");
    } finally {
      await peer.close();
    }
  });

  it("fails closed fast when nothing is listening", async () => {
    const endpoint = await deadEndpoint();
    const settled = await settleWithin(WATCHDOG_MS, () =>
      enforce(
        { action: "execute", resource: "ci/test" },
        {
          VINCTOR_ENDPOINT: endpoint,
          VINCTOR_AGENT_KEY: DECOY_AGENT_KEY,
          VINCTOR_GRANT_REF: DECOY_GRANT_REF,
        },
      ),
    );
    assertFailedClosed(settled, "service_unavailable", "no-listener");
  });

  it("fails closed fast when the host cannot resolve", async () => {
    const settled = await settleWithin(WATCHDOG_MS, () =>
      enforce(
        { action: "execute", resource: "ci/test" },
        {
          VINCTOR_ENDPOINT: UNRESOLVABLE_ENDPOINT,
          VINCTOR_AGENT_KEY: DECOY_AGENT_KEY,
          VINCTOR_GRANT_REF: DECOY_GRANT_REF,
        },
      ),
    );
    assertFailedClosed(settled, "service_unavailable", "unresolvable");
  });
});

describe("simulate-client: the timeout bounds the body read, not just the headers (PKA-134)", () => {
  it("fails within the bound when a 200 stalls mid-body", async () => {
    const peer = await headersThenBodyStallPeer(200);
    try {
      const settled = await settleWithin(WATCHDOG_MS, () =>
        simulate(
          { action: "execute", resource: "ci/test" },
          {
            VINCTOR_ENDPOINT: peer.endpoint,
            VINCTOR_AGENT_KEY: DECOY_AGENT_KEY,
            VINCTOR_GRANT_REF: DECOY_GRANT_REF,
          },
        ),
      );
      // simulate mode never blocks, so "fail closed" here means the CALL fails
      // (bounded, surfacing the audit gap) rather than hanging the tool call.
      assertFailedClosed(settled, "service_unavailable", "simulate headers-then-body-stall");
    } finally {
      await peer.close();
    }
  });

  it("fails within the bound when the connect stalls", async () => {
    const peer = await connectStallPeer();
    try {
      const settled = await settleWithin(WATCHDOG_MS, () =>
        simulate(
          { action: "execute", resource: "ci/test" },
          {
            VINCTOR_ENDPOINT: peer.endpoint,
            VINCTOR_AGENT_KEY: DECOY_AGENT_KEY,
            VINCTOR_GRANT_REF: DECOY_GRANT_REF,
          },
        ),
      );
      assertFailedClosed(settled, "service_unavailable", "simulate connect-stall");
    } finally {
      await peer.close();
    }
  });

  it("fails fast when nothing is listening", async () => {
    const endpoint = await deadEndpoint();
    const settled = await settleWithin(WATCHDOG_MS, () =>
      simulate(
        { action: "execute", resource: "ci/test" },
        {
          VINCTOR_ENDPOINT: endpoint,
          VINCTOR_AGENT_KEY: DECOY_AGENT_KEY,
          VINCTOR_GRANT_REF: DECOY_GRANT_REF,
        },
      ),
    );
    assertFailedClosed(settled, "service_unavailable", "simulate no-listener");
  });

  it("fails fast when the host cannot resolve", async () => {
    const settled = await settleWithin(WATCHDOG_MS, () =>
      simulate(
        { action: "execute", resource: "ci/test" },
        {
          VINCTOR_ENDPOINT: UNRESOLVABLE_ENDPOINT,
          VINCTOR_AGENT_KEY: DECOY_AGENT_KEY,
          VINCTOR_GRANT_REF: DECOY_GRANT_REF,
        },
      ),
    );
    assertFailedClosed(settled, "service_unavailable", "simulate unresolvable");
  });
});

describe("the real entrypoint returns a verdict against a stalling peer (PKA-134)", () => {
  it("emits the fail-closed deny instead of wedging the host agent", async () => {
    // The whole point of the defect: `enforce` is awaited for the verdict, so an
    // unbounded body read meant `node dist/src/cli.js` never exited and Claude
    // Code got no decision at all. This is the end-to-end proof that it does.
    const peer = await headersThenBodyStallPeer(200);
    try {
      const run = await runHook(
        {
          VINCTOR_ENDPOINT: peer.endpoint,
          VINCTOR_AGENT_KEY: DECOY_AGENT_KEY,
          VINCTOR_GRANT_REF: DECOY_GRANT_REF,
        },
        MAPPED_EVENT,
      );
      assert.equal(
        run.timedOut,
        false,
        `the entrypoint did not exit within ${CHILD_WATCHDOG_MS}ms — the hook hangs on a stalled body`,
      );
      assert.equal(run.code, 0);
      const decision = decisionOf(run.stdout);
      assert.equal(decision.permissionDecision, "deny", `got ${run.stdout} after ${run.ms}ms`);
      assert.equal(decision.permissionDecisionReason, DENY_TEMPLATES.service_unavailable);
    } finally {
      await peer.close();
    }
  });

  it("emits the deny for a 403 that stalls mid-body", async () => {
    const peer = await headersThenBodyStallPeer(403);
    try {
      const run = await runHook(
        {
          VINCTOR_ENDPOINT: peer.endpoint,
          VINCTOR_AGENT_KEY: DECOY_AGENT_KEY,
          VINCTOR_GRANT_REF: DECOY_GRANT_REF,
        },
        MAPPED_EVENT,
      );
      assert.equal(
        run.timedOut,
        false,
        `the entrypoint did not exit within ${CHILD_WATCHDOG_MS}ms — the 403 body read is unbounded`,
      );
      assert.equal(run.code, 0);
      const decision = decisionOf(run.stdout);
      assert.equal(decision.permissionDecision, "deny", `got ${run.stdout} after ${run.ms}ms`);
      assert.equal(decision.permissionDecisionReason, DENY_TEMPLATES.action_denied);
    } finally {
      await peer.close();
    }
  });

  it("still allows and reports in simulate mode instead of hanging", async () => {
    // Simulate mode deliberately never blocks — so the regression here is not a
    // wrong verdict but a wedged agent. Pinned: bounded, allow, diagnostic.
    const peer = await headersThenBodyStallPeer(200);
    try {
      const run = await runHook(
        {
          VINCTOR_ENFORCEMENT_MODE: "simulate",
          VINCTOR_ENDPOINT: peer.endpoint,
          VINCTOR_AGENT_KEY: DECOY_AGENT_KEY,
          VINCTOR_GRANT_REF: DECOY_GRANT_REF,
        },
        MAPPED_EVENT,
      );
      assert.equal(
        run.timedOut,
        false,
        `the entrypoint did not exit within ${CHILD_WATCHDOG_MS}ms — simulate hangs on a stalled body`,
      );
      assert.equal(run.code, 0);
      assert.equal(decisionOf(run.stdout).permissionDecision, "allow");
      assert.match(run.stderr, /simulate delivery failed/);
    } finally {
      await peer.close();
    }
  });
});
