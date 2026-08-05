import { splitMcpToolName } from "../mcp-name.js";
import type { ClassifierResult, MCPParsed } from "../types.js";
import { gitClassifier } from "./git.js";
import { npmClassifier, npmFamilies } from "./npm.js";
import { dockerClassifier } from "./docker.js";
import { ghClassifier } from "./gh.js";
import { rmClassifier, rmFamilies } from "./rm.js";
import { pipeToShellClassifier, scanShellControls } from "./pipe-to-shell.js";
import { secretReaderClassifier, secretReaderFamilies } from "./secret-reader.js";
import {
  filesystemClassifier,
  filesystemTools,
  FILESYSTEM_TOOL_PATH_PARAMS,
  pathPositionCount,
  type FilesystemPathParam,
} from "./mcp/filesystem.js";
import { githubClassifier, githubTools } from "./mcp/github.js";
import { slackClassifier, slackTools } from "./mcp/slack.js";

type ClassifierFn = (normalizedCommand: string, cwd?: string) => ClassifierResult;

/** Classify shell control flow before any operator-config prefix can match it. */
export function classifyShellControlFlow(rawCommand: string, normalizedCommand: string): ClassifierResult {
  const scan = scanShellControls(rawCommand);
  if (scan.unsupported) return { kind: "RecognizedButUnclassified" };
  if (scan.pipeCount === 0) return { kind: "NotApplicable" };
  if (scan.pipeCount !== 1) return { kind: "RecognizedButUnclassified" };

  const piped = pipeToShellClassifier(normalizedCommand);
  return piped.kind === "Mapped" ? piped : { kind: "RecognizedButUnclassified" };
}

const REGISTRY: Record<string, ClassifierFn> = {
  git: gitClassifier,
  docker: dockerClassifier,
  gh: ghClassifier,
};
for (const fam of npmFamilies) REGISTRY[fam] = npmClassifier;
for (const fam of rmFamilies) REGISTRY[fam] = rmClassifier;
for (const fam of secretReaderFamilies) REGISTRY[fam] = secretReaderClassifier;

export function dispatchClassifier(
  firstToken: string,
  normalizedCommand: string,
  cwd?: string,
  rawCommand = normalizedCommand,
): ClassifierResult {
  const controlFlow = classifyShellControlFlow(rawCommand, normalizedCommand);
  if (controlFlow.kind !== "NotApplicable") return controlFlow;
  const fn = REGISTRY[firstToken];
  if (!fn) return { kind: "NotApplicable" };
  return fn(normalizedCommand, cwd);
}

type McpClassifierFn = (tool: string, input: Record<string, unknown>) => ClassifierResult;

const MCP_REGISTRY: Record<string, McpClassifierFn> = {
  filesystem: filesystemClassifier,
  github: githubClassifier,
  slack: slackClassifier,
};

export function dispatchMcpClassifier(parsed: MCPParsed): ClassifierResult {
  const parts = splitMcpToolName(parsed.toolName);
  if (!parts) return { kind: "NotApplicable" };
  const fn = MCP_REGISTRY[parts.server];
  if (!fn) return { kind: "NotApplicable" };
  return fn(parts.tool, parsed.toolInput);
}

/**
 * Introspection for the `list-defaults` catalog. `bashClassifiers` are the Bash
 * first-tokens that trigger a classifier (each maps only a SELECTED subset of that
 * command's operations); `mcpServers` lists the tool names each MCP classifier
 * recognizes.
 */
export function builtinCoverage(): { bashClassifiers: string[]; mcpServers: Record<string, string[]> } {
  return {
    bashClassifiers: Object.keys(REGISTRY).sort(),
    mcpServers: { filesystem: filesystemTools, github: githubTools, slack: slackTools },
  };
}

/**
 * PKA-145: does this MCP call target a tool the classifier recognises as reading
 * SEVERAL paths? Driven off the classifiers' own path-parameter declarations, so
 * it cannot drift from them.
 *
 * Used by the mapper to decide whether a classifier refusal is overridable. For
 * a multi-path tool a refusal means "never move an ambiguous target" — a safety
 * decision — and operator config must not turn it into a single-pair permit. For
 * everything else, config remains the documented way to map a tool the built-ins
 * do not cover.
 *
 * github is not path-shaped, so it declares the same claim in its own terms —
 * see GITHUB_SECOND_EFFECT_TOOLS in classifiers/mcp/github.ts. slack has no
 * declaration: its operations are scoped by id to one channel and none of them
 * reaches a second namespace; it was reviewed for this class and is clean. A
 * test pins the set of servers without declarations, so registering a new server
 * does not silently inherit that answer.
 */
export const MCP_SERVERS_WITHOUT_PATH_DECLARATIONS: ReadonlySet<string> = new Set(["slack"]);

const MCP_PATH_PARAM_REGISTRY: Record<string, Readonly<Record<string, readonly FilesystemPathParam[]>>> = {
  filesystem: FILESYSTEM_TOOL_PATH_PARAMS,
};

export function mcpToolReadsSeveralPaths(parsed: MCPParsed): boolean {
  const parts = splitMcpToolName(parsed.toolName);
  if (!parts) return false;
  const table = MCP_PATH_PARAM_REGISTRY[parts.server];
  const params = table?.[parts.tool];
  if (params === undefined) return false;
  return pathPositionCount(params) > 1;
}
