// Shared parsing of GitHub repo targets for the Bash classifiers (git push
// remotes, gh --repo flags). Resources built from these segments feed the
// canon grammar github/<owner>/<repo>/<kind>, so segments are validated
// strictly: Vinctor resources are hierarchical path prefixes and the PDP
// rejects `.`/`..` segments — never emit them.

export function validSegment(s: string): boolean {
  return /^[A-Za-z0-9_.-]+$/.test(s) && s !== "." && s !== "..";
}

export type RepoTarget = { owner: string; repo: string };

function target(owner: string, repoRaw: string): RepoTarget | null {
  const repo = repoRaw.replace(/\.git$/, "");
  if (!validSegment(owner) || !validSegment(repo)) return null;
  return { owner, repo };
}

/**
 * Parse a github.com remote URL token into { owner, repo }, or null when the
 * token is not a github URL (bare remote names, other hosts, malformed paths).
 * Supported native spellings: https://github.com/o/r(.git),
 * git@github.com:o/r(.git), ssh://git@github.com/o/r(.git).
 */
export function parseGithubRemote(token: string): RepoTarget | null {
  const m =
    /^https:\/\/github\.com\/([^/]+)\/([^/]+?)\/?$/.exec(token) ??
    /^git@github\.com:([^/]+)\/([^/]+?)$/.exec(token) ??
    /^ssh:\/\/git@github\.com\/([^/]+)\/([^/]+?)\/?$/.exec(token);
  if (!m) return null;
  return target(m[1]!, m[2]!);
}

/**
 * Extract the gh-style `--repo`/`-R` target from a token list. Accepts the
 * flag-with-value and `--repo=VALUE` spellings; values in the [HOST/]OWNER/REPO
 * or full-URL forms. Returns null when the flag is absent or malformed.
 */
export function parseRepoFlag(tokens: string[]): RepoTarget | null {
  let value: string | undefined;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t === "--repo" || t === "-R") { value = tokens[i + 1]; break; }
    if (t.startsWith("--repo=")) { value = t.slice("--repo=".length); break; }
  }
  if (!value) return null;
  const stripped = value.replace(/^https:\/\/github\.com\//, "");
  const parts = stripped.split("/");
  if (parts.length === 3 && parts[0]!.includes(".")) parts.shift(); // HOST/OWNER/REPO
  if (parts.length !== 2) return null;
  return target(parts[0]!, parts[1]!);
}
