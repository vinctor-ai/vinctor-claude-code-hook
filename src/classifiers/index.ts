import { splitMcpToolName } from "../mcp-name.js";
import type { ClassifierResult, MCPParsed } from "../types.js";
import { gitClassifier } from "./git.js";
import { npmClassifier, npmFamilies } from "./npm.js";
import { dockerClassifier } from "./docker.js";
import { ghClassifier } from "./gh.js";
import { secretReaderClassifier, secretReaderFamilies } from "./secret-reader.js";
import { filesystemClassifier, filesystemTools } from "./mcp/filesystem.js";
import { githubClassifier, githubTools } from "./mcp/github.js";
import { slackClassifier, slackTools } from "./mcp/slack.js";

type ClassifierFn = (normalizedCommand: string) => ClassifierResult;

const REGISTRY: Record<string, ClassifierFn> = {
  git: gitClassifier,
  docker: dockerClassifier,
  gh: ghClassifier,
};
for (const fam of npmFamilies) REGISTRY[fam] = npmClassifier;
for (const fam of secretReaderFamilies) REGISTRY[fam] = secretReaderClassifier;

export function dispatchClassifier(firstToken: string, normalizedCommand: string): ClassifierResult {
  const fn = REGISTRY[firstToken];
  if (!fn) return { kind: "NotApplicable" };
  return fn(normalizedCommand);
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
