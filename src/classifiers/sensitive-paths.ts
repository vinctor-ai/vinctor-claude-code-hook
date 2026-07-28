import micromatch from "micromatch";
import { homedir } from "node:os";

const SENSITIVE_PATTERNS: Array<{ patterns: string[]; resource: string }> = [
  { patterns: ["**/.ssh/id_*", "**/.ssh/*.pem", "**/*.pem"], resource: "secret/ssh" },
  { patterns: ["**/.aws/credentials"], resource: "secret/aws" },
  { patterns: ["**/.config/gcloud/**/credentials*"], resource: "secret/gcp" },
  { patterns: [".env", "**/.env", ".env.*", "**/.env.*"], resource: "secret/env" },
];

// Normalize a path token for glob matching: strip a leading "./", expand a leading
// "~/", and strip a leading "/". No ".." resolution — the resource faithfully
// reflects the requested path; the authorization service makes the final call.
//
// This function does NOT fold (PKA-106). Its single result is reused by
// mcp/filesystem.ts both for matching AND for building `fs/${norm}`, so folding
// here would lowercase every emitted fs resource and rewrite `\` — silently
// invalidating existing operator grants and diverging from vinctor-mcp-pep,
// which emits the requested spelling verbatim. The fold belongs to
// classifySensitivePath, which is matching-only.
export function normalizePathToken(token: string): string {
  if (token.startsWith("./")) token = token.slice(2);
  if (token.startsWith("~/")) {
    token = homedir().replace(/^\/+/, "") + "/" + token.slice(2);
  }
  token = token.replace(/^\/+/, "");
  return token;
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
