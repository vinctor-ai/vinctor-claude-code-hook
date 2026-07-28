# Integration tests

Run all integration tests:

```bash
npm run test:integration
```

## `bounded-body-read.test.ts` — stalling peers (PKA-134)

Always runs, no external dependency. Spawns raw loopback TCP peers that
write a status line and headers by hand and then stall, to prove the
configured timeout bounds the whole request/response rather than just
the header exchange. A mocked `fetch` cannot catch that class of defect.

Covers, for `enforce` and `simulate`: headers-then-body stall (200 and
403), connect stall, no listener, and an unresolvable host — asserting
both that the call returns and that the verdict is the fail-closed one.
The last block drives the real entrypoint (`node dist/src/cli.js`) so
the assertion is about the decision Claude Code actually receives.

Every case has its own watchdog, because `node --test` has no default
per-test timeout: a regression must fail the suite, not hang it.

## `enforce-wire.test.ts` — live service (opt-in)

Skipped unless these env vars are set:

- `VINCTOR_E2E_ENDPOINT`
- `VINCTOR_E2E_AGENT_KEY`
- `VINCTOR_E2E_GRANT_REF`

Requires a running Vinctor authorization service reachable at the
endpoint with a provisioned agent identity and an active grant covering
`execute:ci/test`.

## `mock-service-smoke.test.ts` — shared mock fixture

Drives the full hook path (parse → map → enforce → decide) against the
shared `vinctor-core` mock `/v1/enforce` fixture, so this hook is
verified against the same deterministic contract the Codex/Hermes repos
use. The mock block is **skipped** when `python3` or the mock script is
absent; the request-shape block (strict body, boundary-id forwarding)
runs against an in-process capturing server and always runs.

The mock script is located via `VINCTOR_MOCK_SERVICE` (absolute path),
else the sibling default `../vinctor-core/tools/mock_vinctor_service.py`.
Override the interpreter with `PYTHON` if needed.
