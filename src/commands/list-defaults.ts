import { allDefaultsInOrder } from "../defaults/index.js";
import { builtinCoverage } from "../classifiers/index.js";
import type { ListDefaultsResult } from "../types.js";

/**
 * Enumerate the hook's built-in coverage: the exact pattern-default rules, the
 * Bash first-tokens that trigger a classifier, the MCP servers' recognized tools,
 * and the WebFetch mapping. Pure — no IO. The service and operator config can
 * still override or decide on top of any of this.
 */
export function runListDefaults(): ListDefaultsResult {
  const cov = builtinCoverage();
  return {
    command: "list-defaults",
    patternDefaults: allDefaultsInOrder().map((r) => ({
      tool: r.tool,
      matchType: r.matchType,
      pattern: r.pattern,
      action: r.action,
      resource: r.resource,
    })),
    bashClassifiers: cov.bashClassifiers,
    mcpServers: cov.mcpServers,
    webFetch: "every WebFetch → send : net/internal/<host> or net/external/<host>",
  };
}
