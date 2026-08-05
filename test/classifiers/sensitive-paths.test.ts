import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { classifySensitivePath, normalizePathToken } from "../../src/classifiers/sensitive-paths.js";

/**
 * normalizePathToken for a path this suite has already decided is expressible.
 * PKA-157 gave it a null return for paths that escape the root or normalize
 * away; every path below is an ordinary one, so a null here is a regression in
 * the fold, not an outcome to assert. The refusals have their own suite in
 * test/classifiers/path-normalization.test.ts.
 */
const norm = (p: string): string => {
  const n = normalizePathToken(p);
  assert.ok(n !== null, `expected ${p} to normalize`);
  return n;
};

describe("classifySensitivePath", () => {
  it("maps .env variants to secret/env", () => {
    for (const p of [".env", "project/.env", ".env.production", "a/b/.env.local"]) {
      assert.equal(classifySensitivePath(norm(p)), "secret/env", p);
    }
  });
  it("maps ssh keys and pem to secret/ssh", () => {
    for (const p of ["home/u/.ssh/id_rsa", ".ssh/id_ed25519", "certs/server.pem"]) {
      assert.equal(classifySensitivePath(norm(p)), "secret/ssh", p);
    }
  });
  it("maps aws credentials to secret/aws", () => {
    assert.equal(classifySensitivePath(norm("home/u/.aws/credentials")), "secret/aws");
  });
  it("maps gcloud credentials to secret/gcp", () => {
    assert.equal(classifySensitivePath(norm(".config/gcloud/x/credentials.db")), "secret/gcp");
  });
  it("returns null for non-sensitive paths", () => {
    for (const p of ["src/app.ts", "README.md", "package.json"]) {
      assert.equal(classifySensitivePath(norm(p)), null, p);
    }
  });
});

/**
 * PKA-106: the host-FS fold. Each `it` below pins ONE fold, and each is a
 * spelling that a case-sensitive glob misses while the host filesystem
 * resolves it to the real credential — so without the fold the path is a
 * valid `fs/` resource covered by a broad `fs/**` grant.
 *
 * Every path here is a DECOY STRING. This suite classifies strings; it never
 * opens a file, and must never be changed to.
 */
describe("classifySensitivePath — the host-FS fold (PKA-106)", () => {
  it("folds CASE: default macOS/Windows volumes resolve open('.ENV') to the real .env", () => {
    assert.equal(classifySensitivePath(".ENV"), "secret/env");
    assert.equal(classifySensitivePath("workspace/.Env"), "secret/env");
    assert.equal(classifySensitivePath("w/.ENV.LOCAL"), "secret/env");
    assert.equal(classifySensitivePath("X/.SSH/ID_RSA"), "secret/ssh");
    assert.equal(classifySensitivePath("certs/SERVER.PEM"), "secret/ssh");
    assert.equal(classifySensitivePath("home/u/.AWS/Credentials"), "secret/aws");
    assert.equal(classifySensitivePath(".Config/GCloud/x/CREDENTIALS.db"), "secret/gcp");
  });

  it("folds SEPARATORS: Windows treats \\ as a path separator", () => {
    assert.equal(classifySensitivePath("workspace\\.env"), "secret/env");
    assert.equal(classifySensitivePath("C:\\Users\\u\\.ssh\\id_rsa"), "secret/ssh");
    assert.equal(classifySensitivePath("home/u\\.aws\\credentials"), "secret/aws");
    assert.equal(classifySensitivePath("C:\\Users\\u\\.ENV"), "secret/env");
  });

  it("folds TRAILING DOT AND SPACE: Win32 CreateFile strips them per component", () => {
    assert.equal(classifySensitivePath(".env "), "secret/env");
    assert.equal(classifySensitivePath(".env."), "secret/env");
    assert.equal(classifySensitivePath(".env  "), "secret/env");
    assert.equal(classifySensitivePath("h/.aws/credentials "), "secret/aws");
    assert.equal(classifySensitivePath("k.pem."), "secret/ssh");
    assert.equal(classifySensitivePath("C:\\workspace\\.env "), "secret/env");
  });

  it("strips the trailing dot/space AFTER the separator split, so PARENT segments fold too", () => {
    // The ordering is load-bearing and is the reason this is its own test: a
    // strip applied to the whole string before splitting only ever touches the
    // last segment, so these — where the trailing space is on the `.ssh`,
    // `.aws` or `gcloud` PARENT — would still escape.
    assert.equal(classifySensitivePath("h/.ssh /id_rsa"), "secret/ssh");
    assert.equal(classifySensitivePath("h/.aws./credentials"), "secret/aws");
    assert.equal(classifySensitivePath(".config/gcloud /x/credentials"), "secret/gcp");
  });

  it("is a STRIP, not a blanket: an ordinary path with a trailing space is still not a secret", () => {
    // The other end of the over-approximation. If the fold were "anything
    // near a credential name", these would classify too and every fs grant
    // would start failing.
    for (const p of ["notes.txt ", "cert.pem.bak ", ".envrc ", ".environment.", "env ", "x/.aws/creds "]) {
      assert.equal(classifySensitivePath(p), null, p);
    }
  });
});

describe("normalizePathToken", () => {
  it("strips ./ and leading /", () => {
    assert.equal(normalizePathToken("./.env"), ".env");
    assert.equal(normalizePathToken("/project/.env"), "project/.env");
  });
  it("expands ~/", () => {
    assert.match(norm("~/.aws/credentials"), /\.aws\/credentials$/);
  });

  it("does not apply the HOST-FS fold — that one belongs to classifySensitivePath (PKA-106)", () => {
    // THE SHARP EDGE, and PKA-157 narrowed it rather than removing it. This
    // function now folds `.`/`..` (see path-normalization.test.ts), because the
    // emitted resource must be canonical — `/a/b` and `/a/x/../b` are one file.
    // It still must not apply the PKA-106 fold: `mcp/filesystem.ts` calls this
    // ONCE and reuses the single result both for matching and for building
    // `fs/${norm}`, so lowercasing or rewriting `\` here would rewrite every
    // emitted fs resource, break existing operator grants, and diverge from
    // vinctor-mcp-pep.
    //
    // The two folds differ in kind: collapsing `.`/`..` only ever merges
    // spellings that already denote the same file, while case folding claims
    // `.ENV` and `.env` are one file — true on APFS, false on ext4. That is
    // safe as an over-approximation for MATCHING and wrong for NAMING.
    assert.equal(normalizePathToken("/Home/U/.ENV"), "Home/U/.ENV");
    assert.equal(normalizePathToken("/workspace\\notes.txt"), "workspace\\notes.txt");
    assert.equal(normalizePathToken("/notes.txt "), "notes.txt ");
    assert.equal(normalizePathToken("/README.md"), "README.md");
  });
});
