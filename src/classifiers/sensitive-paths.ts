import micromatch from "micromatch";
import { homedir } from "node:os";

const SENSITIVE_PATTERNS: Array<{ patterns: string[]; resource: string }> = [
  { patterns: ["**/.ssh/id_*", "**/.ssh/*.pem", "**/*.pem"], resource: "secret/ssh" },
  { patterns: ["**/.aws/credentials"], resource: "secret/aws" },
  { patterns: ["**/.config/gcloud/**/credentials*"], resource: "secret/gcp" },
  { patterns: [".env", "**/.env", ".env.*", "**/.env.*"], resource: "secret/env" },
];

/**
 * Normalize a path token to the canonical resource path: expand a leading "~/",
 * drop empty and "." segments, resolve in-bounds ".." segments, and strip the
 * leading "/". Returns null when the path escapes above the root or normalizes
 * away to nothing — there is no resource that names either.
 *
 * PKA-157/159/190. This used to pass "." and ".." through verbatim, on the
 * reasoning that the resource should faithfully reflect the requested path and
 * the service could make the final call. It cannot: the service is handed a
 * resource STRING, and `fs/a/../../etc/passwd` names /etc/passwd while
 * textually sitting under the `fs/a/` prefix, so a scope granted on `fs/a/**`
 * matches it. The same defect splinters resource identity in the ordinary case
 * — `/a/b` and `/a/x/../b` are one file and were two resources, so an operator
 * rule or an audit query written against one spelling silently missed the other.
 *
 * Folding rather than refusing is deliberate. mcp-pep refused every path
 * carrying either segment, which also rejected `./a/b` — an ordinary relative
 * path — and a boundary that refuses legitimate work is what pushed operators
 * onto the `unmapped_verdict: "allow"` escape hatch, turning its own strictness
 * into the PKA-159 bypass. Over-strictness is not free.
 *
 * The escape check runs on the FOLDED result, so `/a/../..` is caught; a check
 * for a literal leading ".." would miss it.
 *
 * A null return is a PARSE FAILURE, not a coverage gap. Callers must render it
 * as `ParseUnsafe` (a hard deny), never `RecognizedButUnclassified` — that
 * becomes `ask`, which `--dangerously-skip-permissions` auto-approves.
 *
 * This is still not the PKA-106 host-FS fold, and must not become it. The
 * result is reused by mcp/filesystem.ts both for matching AND for building
 * `fs/${norm}`, so lowercasing or rewriting `\` here would rewrite every
 * emitted fs resource and invalidate existing operator grants. `.`/`..` folding
 * is safe in a way case folding is not: it only ever collapses spellings that
 * already denote the same file, and it matches what vinctor-mcp-pep emits.
 */
export function normalizePathToken(token: string): string | null {
  return foldPathToken(token, "refuse");
}

/**
 * PKA-201 — the SAME fold, but an escape above the root clamps instead of
 * refusing. For MATCHING ONLY; never use the result to build a resource.
 *
 * `normalizePathToken` refuses an escaping path because its callers turn the
 * result into `fs/${norm}`, and there is no resource string that honestly names
 * a file above the root. `secretReaderClassifier` does not do that: it uses the
 * folded path solely to ask "is this token credential-shaped?", then emits a
 * FIXED `secret/<kind>` constant that never contains the path. For that
 * question an escape is not an error, it is irrelevant.
 *
 * Sharing the refusing normalizer with the resource builders is what caused the
 * regression: `cat ../.env` folded to null, the loop skipped the token, the
 * classifier reported NotApplicable, and the call fell through to the defaults
 * as an ordinary command — so the secret overlay silently stopped applying to
 * every credential path spelled with a leading `..`. Refusing to CLASSIFY a
 * read does not refuse the read. The command still runs; it just runs
 * unlabelled.
 *
 * Clamping is the fail-closed direction, the same argument as the PKA-106 host
 * fold below: dropping a `..` that has nothing to pop can only ever make MORE
 * spellings match a secret pattern, never fewer. The worst case is that a file
 * genuinely living above the root needs a `secret/*` grant instead of an `fs/`
 * one.
 *
 * A null return here means the token folded away to nothing — there is no name
 * left to match, so the caller skips it. That is NOT the parse failure that
 * `normalizePathToken` reports; nothing is being refused.
 */
export function normalizePathTokenForMatching(token: string): string | null {
  return foldPathToken(token, "clamp");
}

/**
 * The one fold, so the two policies cannot drift apart. `refuse` reports an
 * escape as a parse failure (null); `clamp` discards the unmatched `..` and
 * keeps folding.
 */
function foldPathToken(token: string, onEscape: "refuse" | "clamp"): string | null {
  if (token.startsWith("./")) token = token.slice(2);
  if (token.startsWith("~/")) {
    token = homedir().replace(/^\/+/, "") + "/" + token.slice(2);
  }
  const folded: string[] = [];
  for (const segment of token.split("/")) {
    if (segment.length === 0 || segment === ".") continue;
    if (segment === "..") {
      if (folded.length === 0) {
        if (onEscape === "refuse") return null; // escapes above the root
        continue; // clamp: keep matching what is left
      }
      folded.pop();
      continue;
    }
    folded.push(segment);
  }
  if (folded.length === 0) return null; // normalized away to nothing
  return folded.join("/");
}

/**
 * PKA-106 — fold a normalized path to host-filesystem semantics, FOR MATCHING
 * ONLY. Host filesystems resolve more spellings to the same file than a
 * case-sensitive glob does:
 *
 *   - the default macOS (APFS) and Windows (NTFS) volumes are
 *     case-insensitive — open("/home/u/.ENV") returns the real .env;
 *   - Windows treats `\` as a path separator;
 *   - Win32 CreateFile strips trailing `.` and ` ` from each path component,
 *     so CreateFile(".env ") opens .env.
 *
 * A spelling that escapes the overlay maps to plain `fs/<path>` and slides
 * under a broad `fs/**` grant: the exact secret disclosure the overlay exists
 * to prevent.
 *
 * The fold is UNCONDITIONAL — no host detection, no platform branch. A hook
 * cannot know which host, volume or API will resolve the path (even Linux
 * mounts case-insensitive volumes), and it does not need to: each fold is an
 * OVER-APPROXIMATION. It only ever classifies MORE spellings as secrets, never
 * fewer, so it is fail-closed on EVERY host. Worst case, a genuinely distinct
 * `.ENV` or `.env ` file on a case-sensitive volume needs a `secret/env` grant
 * instead of an `fs/` one.
 *
 * Order matters: the trailing `.`/` ` strip runs AFTER the separator split, so
 * it applies per SEGMENT. Stripping the whole string first would only ever
 * touch the last segment and would miss `h/.ssh /id_rsa`. Segments emptied by
 * the strip are dropped, which is the same over-approximation in the same
 * direction (it can only add matches).
 *
 * The pattern table above is all-lowercase, so lowercasing each segment is what
 * makes the match case-insensitive; micromatch itself is case-sensitive.
 *
 * What string folding cannot catch — symlinks, hardlinks, Unicode-lookalike
 * names, 8.3 short names — needs realpath resolution against the live FS and is
 * out of scope here.
 *
 * Canon: pinned by vinctor-conformance fixtures/sensitive-paths.json, vendored
 * at test/fixtures/ with a recorded sha256, so this hook, its sibling and
 * vinctor-mcp-pep cannot drift apart on it.
 */
function foldToHostSemantics(normalizedPath: string): string {
  return normalizedPath
    .split(/[/\\]+/)
    .map((segment) => segment.toLowerCase().replace(/[. ]+$/, ""))
    .filter((segment) => segment.length > 0)
    .join("/");
}

// Returns "secret/<kind>" if the normalized path matches a sensitive pattern, else null.
// Matching is folded (see foldToHostSemantics); the emitted resource is not —
// callers render a non-sensitive path as `fs/` + the normalized path verbatim.
export function classifySensitivePath(normalizedPath: string): string | null {
  const folded = foldToHostSemantics(normalizedPath);
  if (!folded) return null;
  for (const { patterns, resource } of SENSITIVE_PATTERNS) {
    if (micromatch.isMatch(folded, patterns, { dot: true })) return resource;
  }
  return null;
}
