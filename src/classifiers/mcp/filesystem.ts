import type { Action, ClassifierResult, Requirement } from "../../types.js";
import { normalizePathToken, classifySensitivePath } from "../sensitive-paths.js";

const TOOL_ACTIONS: Record<string, Action> = {
  read_text_file: "read",
  read_file: "read", // deprecated alias of read_text_file
  read_media_file: "read",
  read_multiple_files: "read",
  list_directory: "read",
  list_directory_with_sizes: "read",
  directory_tree: "read",
  search_files: "read",
  get_file_info: "read",
  list_allowed_directories: "read",
  write_file: "write",
  edit_file: "write",
  create_directory: "write",
  move_file: "write",
  delete_file: "delete", // fork-compat (canonical server has no delete)
  delete_directory: "delete",
  remove_directory: "delete", // canon/spec name; delete_directory is the fork alias
};

/**
 * PKA-145 — what each tool reads, declared as (path selector, required actions,
 * cardinality).
 *
 * This exists to make the multi-effect contract STRUCTURAL rather than a list of
 * remembered cases. It has been through three rounds of review, each of which
 * found a way to satisfy it while under-authorizing. All four are closed:
 *
 *   1. It was asserted on `filesystemClassifier()` only, so operator config could
 *      drop a requirement AFTER it and the invariant still passed. The
 *      authoritative check now runs against `resolve()` — the pair set the hook
 *      actually enforces (test/multi-effect-structural-resolve.test.ts).
 *   2. "Declined to map" was a vacuous pass and the probe used only
 *      non-sensitive decoys, so a tool that maps ONLY sensitive input escaped.
 *      The probe sweeps sensitive and non-sensitive decoys in every combination,
 *      and a multi-position tool that declines for EVERY one of them fails.
 *   3. Array and nested parameters escaped, because "two or more parameters"
 *      never applied to one array-valued parameter. Each selector declares its
 *      SHAPE and the probe builds a real input from it, so path POSITIONS are
 *      counted, not parameter names.
 *   4. It compared `resource` and discarded `action`. So a tool could omit one
 *      of several verbs on the SAME resource and still pass — dropping
 *      move_file's source `delete` while keeping its source `read` satisfied
 *      every check. Each selector therefore declares every ACTION that position
 *      causes, and the check looks for exact (action, resource) pairs.
 *
 * What this does and does not prove, stated plainly: it proves the code matches
 * this declaration, and that a tool cannot ship without one. It cannot prove the
 * declaration itself is complete — that is a human review of the tool's own
 * semantics. It is an auxiliary check, not the final proof of authorization
 * completeness.
 *
 * The check is subset-shaped: every declared pair must be present. Extra pairs
 * are permitted because they are conservative (the sensitive-source escalation
 * adds one deliberately). The "one position stays single-effect" check bounds
 * the other end, so the invariant cannot be satisfied by charging everything.
 */
export type PathSelector =
  | { readonly name: string; readonly shape: "path"; readonly actions: readonly Action[] }
  | { readonly name: string; readonly shape: "path-list"; readonly actions: readonly Action[] }
  | {
      readonly name: string;
      readonly shape: "path-object-list";
      readonly keys: readonly { readonly key: string; readonly actions: readonly Action[] }[];
    };

/** Back-compat alias for the selector type's earlier name. */
export type FilesystemPathParam = PathSelector;

/** How many distinct path positions a probe plants for a list-shaped selector. */
export const PROBE_LIST_LENGTH = 2;

/** Path positions a probe will plant for these selectors. */
export function pathPositionCount(params: readonly PathSelector[]): number {
  let n = 0;
  for (const p of params) {
    if (p.shape === "path") n += 1;
    else if (p.shape === "path-list") n += PROBE_LIST_LENGTH;
    else n += PROBE_LIST_LENGTH * p.keys.length;
  }
  return n;
}

/** (position, action) pairs a probe will require for these selectors. */
export function declaredPairCount(params: readonly PathSelector[]): number {
  let n = 0;
  for (const p of params) {
    if (p.shape === "path") n += p.actions.length;
    else if (p.shape === "path-list") n += PROBE_LIST_LENGTH * p.actions.length;
    else n += PROBE_LIST_LENGTH * p.keys.reduce((s, k) => s + k.actions.length, 0);
  }
  return n;
}

const one = (name: string, ...actions: Action[]): PathSelector => ({ name, shape: "path", actions });

export const FILESYSTEM_TOOL_PATH_PARAMS: Readonly<Record<string, readonly PathSelector[]>> = {
  read_text_file: [one("path", "read")],
  read_file: [one("path", "read")],
  read_media_file: [one("path", "read")],
  read_multiple_files: [{ name: "paths", shape: "path-list", actions: ["read"] }],
  list_directory: [one("path", "read")],
  list_directory_with_sizes: [one("path", "read")],
  directory_tree: [one("path", "read")],
  search_files: [one("path", "read")],
  get_file_info: [one("path", "read")],
  list_allowed_directories: [],
  write_file: [one("path", "write")],
  edit_file: [one("path", "write")],
  create_directory: [one("path", "write")],
  // A move is three effects: the source is disclosed at a new location and
  // removed; the destination gains state.
  move_file: [one("source", "read", "delete"), one("destination", "write")],
  delete_file: [one("path", "delete")],
  delete_directory: [one("path", "delete")],
  remove_directory: [one("path", "delete")],
};

/**
 * The ONLY tools allowed to require fewer pairs than they declare, each with the
 * card that tracks closing it. Enumerated so an exception is a visible,
 * reviewable line rather than an accident of how a check is written; a test
 * asserts this set exactly.
 *
 * Empty since PKA-148 closed read_multiple_files (N targets now produce one
 * read requirement per distinct resource). The mechanism stays: a future
 * exception must be a reviewable entry naming the card that closes it.
 */
export const UNDER_DECLARED_BY_DESIGN: ReadonlyMap<string, string> = new Map();

const RBU: ClassifierResult = { kind: "RecognizedButUnclassified" };

/**
 * PKA-148 review: this classifier RECOGNIZED the tool but cannot express its
 * target, so the call is refused — not deferred.
 *
 * Every `RBU` below the tool lookup used to mean this, and `RBU` becomes `ask`,
 * which `--dangerously-skip-permissions` auto-approves. So a `read_text_file`
 * on an unnormalizable path, or a `read_multiple_files` with one bad member,
 * executed with no authorization while the hook reported it had deferred to the
 * user. The lookup miss at the top of `filesystemClassifier` keeps returning
 * `RBU`: an unknown tool on a known server really is unclassifiable, and that
 * escape hatch is documented.
 */
const PARSE_UNSAFE: ClassifierResult = { kind: "ParseUnsafe" };

function validPath(v: unknown): v is string {
  return typeof v === "string" && v.length > 0 && !v.includes("\0");
}

// Map one path to a resource: secret/<kind> if sensitive, else fs/<normalized>.
function resourceForPath(action: Action, rawPath: string): ClassifierResult {
  const norm = normalizePathToken(rawPath);
  if (!norm) return PARSE_UNSAFE;
  const secret = classifySensitivePath(norm);
  return { kind: "Mapped", action, resource: secret ?? `fs/${norm}` };
}

export function filesystemClassifier(tool: string, input: Record<string, unknown>): ClassifierResult {
  const action = TOOL_ACTIONS[tool];
  if (!action) return RBU; // recognized server, unknown tool — defer to user

  if (tool === "list_allowed_directories") {
    return { kind: "Mapped", action: "read", resource: "fs/_allowed-dirs" };
  }

  if (tool === "move_file") {
    // PKA-145: a move is THREE effects, not one. New state appears at the
    // destination (write), and the source is both disclosed at a new location
    // (read) and removed (delete). Sending only the destination pair meant a
    // grant covering the destination moved a protected file out of its subtree
    // with NO read and NO delete on the source — enforced, permitted, audited,
    // and never authorized.
    //
    // The PRIMARY pair is unchanged, so canon comparisons and existing grants
    // keep working: a sensitive endpoint classifies over secret/<kind> — the
    // source first (moving a credential away still operates on the credential),
    // then the destination; otherwise it is the destination, where new state
    // appears. `alsoRequires` carries every per-endpoint check the primary pair
    // does not already assert, and the hook denies unless ALL of them permit.
    //
    // Both endpoints must now resolve (never move an ambiguous target): the
    // source is part of the required set, so an unresolvable one can no longer
    // be waved through because the destination happened to classify.
    // Same contract and same shape as vinctor-mcp-pep's mapper.
    const { source, destination } = input;
    if (!validPath(source) || !validPath(destination)) return PARSE_UNSAFE;
    const sNorm = normalizePathToken(source);
    const dNorm = normalizePathToken(destination);
    if (!sNorm || !dNorm) return PARSE_UNSAFE;
    const sourceRes = classifySensitivePath(sNorm) ?? `fs/${sNorm}`;
    const destinationRes = classifySensitivePath(dNorm) ?? `fs/${dNorm}`;
    const secretOnly = (r: string): string | null => (r.startsWith("secret/") ? r : null);
    const primary = secretOnly(sourceRes) ?? secretOnly(destinationRes) ?? destinationRes;
    const also: Requirement[] = [];
    const require = (a: Action, resource: string): void => {
      if (a === "write" && resource === primary) return; // asserted by the primary pair
      if (also.some((c) => c.action === a && c.resource === resource)) return;
      also.push({ action: a, resource });
    };
    require("read", sourceRes);
    require("delete", sourceRes);
    require("write", destinationRes);
    return { kind: "Mapped", action: "write", resource: primary, alsoRequires: also };
  }

  if (tool === "read_multiple_files") {
    // PKA-148: N paths are N read effects. The old shape returned the FIRST
    // credential-shaped path as the whole required set, so a grant covering
    // any one member of the list read every other member — the ssh key, the
    // ordinary files — enforced, permitted, and absent from the audit record.
    // Multiple non-sensitive paths deferred outright for the same reason: one
    // (action, resource) could not express them. With a set they are N reads.
    //
    // Every member must resolve, or the whole call declines ("never move an
    // ambiguous target", read edition): charging the expressible subset would
    // authorize a call that still reads the inexpressible path. The old code
    // SKIPPED an unnormalizable member and kept scanning — that skip is the
    // divergence the canon's unnormalizable-member vector now pins closed.
    //
    // The PRIMARY pair stays the pair the old behavior charged — the first
    // credential-shaped path, else the first path — so canon comparisons and
    // existing grants keep working. Paths folding to the same resource are one
    // requirement (the set tracks distinct effects, not list length).
    // `alsoRequires` is always present, even empty: the effect set of a
    // list-shaped tool is data-derived, so an operator rename must union the
    // classifier's set back in rather than treat the call as single-effect.
    const { paths } = input;
    if (!Array.isArray(paths) || paths.length === 0) return PARSE_UNSAFE;
    const resources: string[] = [];
    for (const p of paths) {
      if (!validPath(p)) return PARSE_UNSAFE;
      const norm = normalizePathToken(p);
      if (!norm) return PARSE_UNSAFE;
      const resource = classifySensitivePath(norm) ?? `fs/${norm}`;
      if (!resources.includes(resource)) resources.push(resource);
    }
    const primary = resources.find((r) => r.startsWith("secret/")) ?? resources[0]!;
    const also: Requirement[] = resources
      .filter((r) => r !== primary)
      .map((resource) => ({ action: "read", resource }));
    return { kind: "Mapped", action: "read", resource: primary, alsoRequires: also };
  }

  // single-path tools
  if (!validPath(input.path)) return PARSE_UNSAFE;
  return resourceForPath(action, input.path);
}

/** Tool names this classifier recognizes (for the built-in coverage catalog). */
export const filesystemTools = Object.keys(TOOL_ACTIONS).sort();
