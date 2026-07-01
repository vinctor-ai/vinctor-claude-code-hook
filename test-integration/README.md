# Integration tests

Run all integration tests:

```bash
npm run test:integration
```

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
