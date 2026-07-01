# Coverage probe harness

Measures, against a **pinned** Claude Code build, which tools actually emit a
`PreToolUse` event to the hook, and how the hook classifies representative inputs.
Produces the data behind `../coverage-matrix-claude-code-<version>-<date>.md`.

This is a **measurement harness, not the production hook**. `probe-wrapper.sh`
always returns `allow` (so a run can observe several tools) and never calls the
enforce service.

## Scripts

| Script | Needs live `claude`? | What it answers |
|---|---|---|
| `run-probe.sh` | yes | Does the runtime send a `PreToolUse` for Bash / Read / Write / Edit / MultiEdit / WebFetch / WebSearch? |
| `explain-matrix.sh` | no | Given an event, how does the hook classify it (`mapped` action:resource / `unmapped` → `ask`)? |
| `probe-wrapper.sh` | — | The `PreToolUse` hook used by `run-probe.sh`; logs `tool_name` + mapped fields only. |

## Run

```bash
npm run build            # from repo root — produces dist/src/cli.js
claude --version         # record the exact build string into the matrix filename

docs/validation/coverage-probe/run-probe.sh        # runtime emission (spawns headless claude per category)
docs/validation/coverage-probe/explain-matrix.sh   # deterministic classification (no runtime)
```

Both default to this repo's `dist/src/cli.js`; pass an explicit path as `$1` to
probe a different build.

`run-probe.sh` creates an isolated temp project under `$TMPDIR`, wires
`probe-wrapper.sh` as the `PreToolUse` hook via that project's `.claude/settings.json`,
seeds `work/seed.txt`, and runs one `claude -p` invocation per tool category with a
180 s watchdog. Each line prints the `tool_name`(s) the hook observed for that
category.

### Measuring MCP

The probe ships **no** MCP server, so `mcp__<server>__<tool>` emission is left
unmeasured. To measure it, add a server to the temp project's `.mcp.json` and a
`runcat` line that instructs the model to call one of its tools.

## Non-disclosure

`probe-wrapper.sh` persists only `tool_name` and the **mapped**
`action`/`resource`/`source`/`decision` (the safe fields from `explain`). It never
writes the raw event, the raw command/path/url (`explain`'s `matchInput`),
`tool_input`, or any `grant_ref`. The Bash vectors in `explain-matrix.sh` are test
inputs authored in that script, not captured from a live session.
