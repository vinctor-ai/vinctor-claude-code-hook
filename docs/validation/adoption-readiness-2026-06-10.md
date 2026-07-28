# Adoption Readiness — Operator-from-Docs Evaluation

- **Date:** 2026-06-10
- **Version under test:** 0.3.0-preview.3 (`dist/src/cli.js`, prebuilt)
- **Method:** Acted as a new operator wiring the hook into Claude Code using ONLY operator-facing docs (`README.md`, `docs/configuration.md`, `docs/troubleshooting.md`, and the `ROADMAP.md` links those reference). `src/` was **not** opened at any point — every finding below was resolved from docs + observed CLI behavior. A mock service was found live on `127.0.0.1:8765`, but all conclusions here are things an operator can verify **offline** (validate / explain / fail-closed).

---

## Verdict

An operator can get the hook **mechanically wired and policy-authored from docs alone today** — install, settings.json, config schema, validate, and explain are all clear, copy-pasteable, and behaved exactly as documented. The single biggest blocker is **getting a working permit path**: the docs name `VINCTOR_ENDPOINT` / `VINCTOR_AGENT_KEY` / `VINCTOR_GRANT_REF` but never tell the operator where a Vinctor service comes from or how to obtain a grant, so adoption stalls at "mapped but `deny:missing_auth_env`" with no documented next step. This is honest (the hook/service split is stated plainly) but leaves the operator stuck at the boundary.

---

## Adoption walkthrough (steps 1–5)

### 1. Understand & decide to adopt — WORKED
README is unusually clear about scope. "What This Is Not" (§) explicitly disclaims sandboxing, OS isolation, raw tool interception, and rollback; status is labeled "Boundary Preview / not production-ready" in three places. The decision tree (permit→allow, deny/unreachable/timeout/malformed/missing-env→fail-closed deny, unclassifiable→ask) is stated up front and matches observed behavior. **No overclaim found in the prose.** The hook↔service separation is stated (§"What This Repository Contains": "The authorization service itself … lives separately").

### 2. Install + wire into Claude Code — WORKED, minor friction
- Install block (`git clone; cd; npm install; npm run build`) is standard; `dist/src/cli.js` exists, is `chmod +x`, and starts with `#!/usr/bin/env node`. `--version`/`--help` both work (exit 0).
- The settings.json snippet is **copy-pasteable and structurally correct** (`hooks.PreToolUse[].matcher` + `hooks[].{type,command}`). I constructed a hooks block in `/tmp` and the shape matches Claude Code's documented schema.
- **Friction:** the `command` value is the literal placeholder `"<absolute path>/dist/src/cli.js"`. The absolute-path requirement is implied by the placeholder but never stated as a rule ("must be absolute because Claude Code's hook cwd is the project root"). A first-timer may paste a relative path. The configuration.md *does* state the cwd fact (line 17–18) but in a different doc/section than the install snippet.
- **Friction:** README says env "in the Claude Code session" but does not state the load-bearing fact that **the env must be exported into the process that spawns the hook** (the hook is a child process; it inherits the parent's env). An operator who sets the vars in a different shell than the one running Claude Code will silently get `deny:missing_auth_env`.

### 3. Provide required env — DOC GAP (the main blocker)
- The three vars are named and format-hinted (`aak_…`, `grt_…`). Good.
- **There is no pointer, anywhere in operator docs, to how an operator obtains an endpoint, an agent key, or a grant.** Grep of README + both docs for "obtain / issue / request a grant / sign up / contact / quickstart" returns nothing actionable. The only adjacent text is README's "Audience: design partners" line.
- This is a **known, self-acknowledged gap**: `ROADMAP.md` lines ~317–321 ("Local Vinctor service quickstart pointer — operators currently cannot exercise the permit path without a running service. Point to … `demo/local_service.py` …"). So the project knows; it just hasn't surfaced a pointer in the operator docs yet. Honest, but unresolved.

### 4. Author a config policy — WORKED end-to-end
Using `docs/configuration.md` only, I authored `/tmp/vinctor-adopt/.vinctor/claude-code-hook.json` for the realistic intent (route `npm publish` + `docker push` through auth; protect `.env` read AND write; route writes to `.github/workflows`). The doc gave me everything I needed: top-level shape, full rule-field table, allowed `action` verbs, `matchType` semantics, the **per-tool "what `pattern` matches against"** table (critical — WebFetch=host, Bash=normalized command, files=normalized path), MCP `inputField` rules, and specificity ordering.
- `validate` → `✓ Valid — 7 rules`, exit 0. `--json` returns a clean structured object.
- `explain --json` confirmed **every** rule fired as intended with `source:"config"` and the winning rule echoed back:
  - `npm publish --tag beta` → `deploy` / `release/npm` (config prefix rule)
  - `docker push …` → `deploy` / `release/docker`
  - `Read repo/.env.production` → `read` / `secret/env`
  - `Write .github/workflows/ci.yml` and `Edit …` → `write` / `ci/workflows`
- **`explain` auto-discovers `.vinctor/claude-code-hook.json` from cwd** without `VINCTOR_CLAUDE_CODE_HOOK_CONFIG` — matches docs.
- **Honest scoping point (not a gap):** the intent "block writes to `.github/workflows`" cannot be expressed as a hard *block* in the hook config — config only maps to `(action, resource)`; the **service** then permits/denies. The docs are explicit about this (configuration.md §"It does not make the final permit/deny decision"), so an operator who reads carefully won't be surprised — but the worked examples never restate it for the "block X" framing a security operator naturally uses.

### 5. Verify behavior offline — WORKED, strong
The validate + explain + troubleshooting combination lets an operator debug confidently without a live service:
- Unmapped call → `ask` (with a helpful reason pointing at the config file).
- Mapped call, no auth env → `deny:missing_auth_env` (the documented "this is inside the boundary" signal).
- Mapped call, **dead endpoint** → `deny:service_unavailable` — **fail-closed confirmed offline.**
- Unmapped call, dead endpoint → still `ask` (never reaches the service) — confirms the ask path short-circuits before any network call.
- `validate` on a deliberately broken config reported **all 6 errors at once** with rule index + field (`rules[0].action invalid: launch …`, `resource may not contain wildcards`, etc.) — excellent debuggability. Exit 1.
- A **missing** config file → exit 0 with `no config file; built-in defaults only` (absent ≠ error, as documented).

---

## Confirmed doc/behavior mismatches

### M1 — README "Bash classifier-aware (npm/pnpm/yarn, git, …)" reads as broader coverage than reality
The README Tool-Coverage table (line 48) describes Bash as "classifier-aware (git, npm/pnpm/yarn, docker, gh)". An operator reasonably reads this as "npm/git commands are handled." In fact the classifiers map **only the in-boundary subset**; everyday subcommands fall through to `ask`. Proven via `explain --json`:

| Command | `explain` decision |
|---|---|
| `npm publish` | **mapped** → `deploy` / `npm/package` |
| `npm test` | **unmapped** (→ ask) |
| `npm install` | **unmapped** |
| `npm run build` | **unmapped** |
| `npm whoami` | **unmapped** |
| `git push origin main` | **mapped** → `execute` / `git/push` |
| `git status` | **unmapped** |
| `git commit -m x` | **unmapped** |

This is **intended design** (mediate the dangerous subset, defer the rest to the user), and it is **not contradicted by any literal example** — I checked: README lines 73–74 `npm install` / `npm run build` are *build instructions*, not coverage claims, and `configuration.md` line 67's `npm test` is a legitimate `exact`-matchType illustration. So this is a **wording/expectation-setting mismatch, not a false example.** Severity: medium — it shapes whether an operator trusts "classifier-aware" to mean "covered."

### M2 — Unknown subcommands silently run as hook mode (exit 0), not an error
Typo'd or non-existent subcommands are not rejected. `node dist/src/cli.js list-defaults` and `node dist/src/cli.js bogus-cmd` both fall through to **hook mode**, read empty stdin, and emit `deny:malformed_payload` with **exit 0**. The docs (README + `--help`) list exactly three modes (hook / validate / explain) and never warn that anything else is treated as a hook event. An operator probing for a catalog command (`list-defaults`) gets a confusing fail-closed deny rather than "unknown command." Severity: medium (debuggability trap), low-risk.

---

## Missing documentation (prioritized)

**Must-have before others adopt:**
1. **How to obtain endpoint + agent key + grant** (step 3 blocker). Even one honest sentence — "the authorization service is not yet publicly available; design partners get an endpoint + `aak_`/`grt_` from the Vinctor team; for offline evaluation use validate/explain and expect `deny:missing_auth_env` on mapped calls" — would unblock evaluation. The ROADMAP already commits to pointing at `demo/local_service.py`; surface that in the operator docs.
2. **An end-to-end happy-path walkthrough.** Today the path exists only as fragments scattered across README sections (install / settings / env / config) plus two other docs. There is **no single install→settings→env→config→first-allowed-call narrative.** A 10-line quickstart that ends in a verifiable `explain` (offline) and a note on what the permit path needs would dramatically lower adoption friction.
3. **A catalog of what the built-ins cover out of the box.** `explain` answers one event at a time; there is no list. An operator cannot answer "is `git commit` covered?" without probing. The README coverage table is category-level, not command-level. A "Built-in coverage" appendix (or a `list-defaults`-style command — its absence is a real gap, see M2) listing the exact mapped Bash subcommands, file patterns, WebFetch behavior, and the three MCP servers' recognized tools would prevent the M1 expectation gap.

**Nice-to-have:**
4. Restate near the install snippet that the hook `command` path must be **absolute** and that env must be **exported into the Claude-Code-launching process**.
5. In the "block X" config examples, restate that the hook *routes*, the service *blocks* — so "block writes to workflows" = "route + a deny grant," not a hook-level deny.
6. Document that unknown subcommands fall through to hook mode (or make the CLI reject them) — fixes M2.

---

## What's strong (do not lose this)

- **Honest scope.** "What This Is Not," the fail-closed taxonomy, and the hook↔service separation are stated plainly and match behavior. No security overclaim.
- **`validate` is excellent.** Reports every error at once, with rule index + field, in both text and `--json`. Exit codes are sensible (0 valid / 1 invalid / 0 for absent-file / non-zero unreadable).
- **`explain --json` is the killer offline tool.** It shows decision, matchInput (the normalized string actually matched), source (config/classifier/defaults), and the winning rule — letting an operator reason about decisions with zero service. The "what `pattern` matches against" table in configuration.md pairs perfectly with it.
- **Fail-closed is real and offline-verifiable** (`service_unavailable` on dead endpoint; `ask` never touches the network).
- **`docs/configuration.md` is genuinely complete** for authoring policy — schema, match semantics, specificity, MCP names/inputField, and worked examples. I needed nothing outside it for step 4.

---

## Recommended doc fixes (prioritized, each small)

1. **Add a "Getting a grant / evaluation" subsection to the README env block** (3–4 sentences): service not yet public → design-partner contact OR `demo/local_service.py` pointer → what offline evaluation looks like (`deny:missing_auth_env` = success signal). *Unblocks the #1 adoption blocker.*
2. **Add a short "Quickstart (offline)" section**: clone→build→settings.json (absolute path callout)→author config→`validate`→`explain`→(note: permit path needs a service). One contiguous narrative.
3. **Soften / clarify the Bash "classifier-aware" wording** to "classifiers mediate selected high-impact subcommands (e.g. `git push`, `npm/yarn/pnpm publish`, `docker push`, `gh release`); everyday subcommands fall to `ask`." Fixes M1.
4. **Add a "Built-in coverage" appendix** enumerating the exact mapped Bash subcommands, file/secret patterns, WebFetch mapping, and the three MCP servers' recognized tools. Removes the need to probe `explain` to discover coverage.
5. **One line at the install snippet:** "`command` must be an absolute path; export `VINCTOR_*` into the shell/process that launches Claude Code (the hook runs as a child process)."
6. **Note unknown-subcommand behavior** (or reject unknown subcommands in the CLI). Fixes M2.

---

### Notes on method / ground rules
- `src/` was **never opened**; no doc gap required source confirmation.
- All temp artifacts written under `/tmp/` (`/tmp/vinctor-adopt/...`, `/tmp/ev.json`, `/tmp/bad.json`). Repo unmodified except for this single report file.
- A mock service was observed live on `127.0.0.1:8765` (returned `allow` for a mapped `npm publish` with all three env vars set); no conclusion in this report depends on it — the fail-closed and mapping findings were re-verified against a dead endpoint and via `explain`, which never calls the service.
