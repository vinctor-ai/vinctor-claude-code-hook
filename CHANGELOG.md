# Changelog

Notable changes to `vinctor-claude-code-hook`. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

This file was adopted at `0.7.0`. Earlier releases are listed by version and
date only and are not reconstructed change-by-change; their notes live in the
release PRs.

## [0.7.0] - 2026-08-06

**Upgrade.** On `0.6.0` an ordinary workspace grant could authorize reading an
ssh key, and the hook's own `doctor` reported a healthy install when nothing was
being authorized at all. Both are closed here.

A path containing `..` was charged verbatim: `read_text_file
/repo/../home/u/.ssh/id_rsa` became `read:fs/repo/../home/u/.ssh/id_rsa`, a
string that *begins with* `fs/repo/`, so a grant on `fs/repo/**` matched it. The
service permitted, the hook allowed, and the audit record named a resource under
the repository while an ssh key was what got opened.

This release requires no config change. Read "What breaks" — one change turns
previously-allowed calls into denials, and one changes `doctor`'s exit code.

### ⚠️ What breaks

- **A target the classifier cannot name is now a hard `deny`, not an `ask`.**
  `rm .`, `rm -rf /`, `rm /a/../../etc/passwd` and any path escaping above its
  root previously returned the unmapped/abstain hatch, which Claude Code renders
  as `ask` — and which `--dangerously-skip-permissions` auto-approves. So the
  most destructive commands on the list took the most permissive exit while the
  hook reported it had deferred to the user. They now return
  `permissionDecision: "deny"` with reason `parse_unsafe`.

  **An operator rule can no longer override this.** The refusal is evaluated
  ahead of both the operator-config layer and the built-in defaults. Previously
  a single rule such as `{tool:"Bash", matchType:"prefix", pattern:"rm"} ->
  delete fs/tmp` made `rm /` and `rm ../etc/passwd` *permitted* against a grant
  scoped to a temp directory. Config may add a charge; it may not subtract a
  refusal.

  If a rule of yours stops taking effect for traversal targets after this
  upgrade, that is this change. `explain` names it — see `shadowedRules` below.
- **`doctor` exits `1` on an install that is not configured yet.** With no
  `VINCTOR_ENDPOINT` it previously printed "no blocking problems" and exited
  `0`, which is the one state where the honest answer is that nothing is being
  authorized: no service is asked and every mapped call is refused fail-closed.
  Anything gating on `doctor`'s exit code in a fresh or unconfigured environment
  will now go red.

  The report distinguishes the two reds rather than collapsing them:
  `DoctorReport.outcome` is `"ok"` (exit 0), `"not_configured"` (exit 1) or
  `"problem"` (exit 1). `not_configured` is reported only when `pdp-enforcing`
  is the *sole* failing check — an unconfigured install that is also broken
  reports `problem`, because `local start` will not fix Node.
- **`doctor` now sends one authenticated `POST /v1/enforce` and leaves a denied
  record in your audit log, every run.** The check asks the endpoint to
  authorize a `delete` on `vinctor/doctor/deny-probe/<random-uuid>`; the denial
  is the *passing* result. If you review audit records, expect one deny per
  `doctor` run under that resource prefix and do not treat it as an incident.

  This replaces a check that could not fail: against a loopback stub answering
  every request with a well-formed permit, `doctor` reported `ok: true` *and*
  `service-reachable: pass` having sent only `HEAD /`. A positive control cannot
  catch a permit-everything endpoint, by construction.
- **Resource strings for paths are folded, so some of them changed.** `/a/b` and
  `/a/x/../b` are one file and were two resources; `/a//b` and `/a/b/`
  splintered the same way. They now produce one resource string. An operator
  rule or an audit query written against an unfolded spelling will no longer
  match — and that splintering is what let the ssh-key read above slip past a
  grant written on the repository.

  Case is still *not* folded: `.ENV` and `.env` are one file on APFS and two on
  ext4, and this value is emitted as the resource, not just matched against.

### Fixed

- **The secret overlay applies to `..` again.** `cat ../.env`,
  `cat ../../.aws/credentials`, `cat x/../../.env` and `grep TOKEN ../.env` were
  not refused — they fell through to the defaults as ordinary commands and the
  read went out **unlabelled**, so no `secret/env` grant could withhold it. They
  now classify as `read:secret/env` and friends.
- **Ordinary relative paths stop being sent to the ask hatch.** `rm a/../b` is a
  deletion the classifier can name exactly; it previously abstained along with
  the genuinely unknowable cases. It now maps to `delete:fs/b`. Shell-expansion
  targets (`rm *.txt`, `rm $HOME/x`) still abstain, and now say why: the shell
  decides what those name, so which file is deleted is genuinely unknown.

### Changed

- **`explain` can say *why* a call was unmapped.** `recognized_unclassified`
  (recognized the operation, declined to name its target) and `unrecognized`
  (nothing matched) were byte-identical before. Both are still `ask` — only the
  diagnostic changed.
- **`explain` reports rules that lost to a built-in.** A `git push` prefix rule
  never fires for `git push origin main`, because the mandatory Bash gate
  resolves the call before the operator-config layer runs. That is deliberate
  precedence, but it was invisible. `explain` now lists `shadowedRules` (matched
  the input, did not decide it) and `builtinOutcome` (what a winning config rule
  displaced). Both are documented in `docs/configuration.md`.
- `README.md`'s `doctor` section is rewritten for the above. It previously said
  reachability was checked with "no credentials sent", which stopped being true
  when the deny probe landed.

### Known limits

- `/v1/observe` still rejects the body this hook emits for unmapped calls, so
  they are not reported centrally (PKA-192, open in `vinctor-core` as of
  `0.7.0`). The hook still returns `ask` and emits a local stderr diagnostic.
- Built-in coverage is not a complete catalog, and the default-closed posture is
  not complete mediation. Run `explain` on the calls you intend to rely on.
