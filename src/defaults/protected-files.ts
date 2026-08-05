import { isAbsolute } from "node:path";
import type { MatchType, Rule, SupportedTool } from "../types.js";

const WRITE_TOOLS: SupportedTool[] = ["Write", "Edit", "MultiEdit"];

function writeRule(pattern: string, resource: string, matchType: MatchType = "glob"): Rule[] {
  return WRITE_TOOLS.map<Rule>((tool) => ({
    tool, matchType, pattern, action: "write", resource,
  }));
}

export const protectedFilesRules: Rule[] = [
  ...writeRule("**/.vinctor/*.json",            "vinctor/hook-config"),
  ...writeRule("**/.github/workflows/*.yml",  "ci/workflow"),
  ...writeRule("**/.github/workflows/*.yaml", "ci/workflow"),
  ...writeRule("**/package.json",             "repo/manifest/npm"),
  ...writeRule("**/Dockerfile",               "infra/dockerfile"),
  ...writeRule("**/Dockerfile.*",             "infra/dockerfile"),
  ...writeRule("**/*.tf",                     "infra/terraform"),
  ...writeRule("**/k8s/**/*.yml",             "infra/k8s"),
  ...writeRule("**/k8s/**/*.yaml",            "infra/k8s"),
];

export function protectedConfigPathRules(configPath: string | undefined): Rule[] {
  if (!configPath) return [];
  const normalized = configPath.replace(/\\/g, "/");
  if (isAbsolute(configPath)) {
    return writeRule(normalized.replace(/^\/+/, ""), "vinctor/hook-config", "exact");
  }
  const relative = normalized.replace(/^(?:\.\/)+/, "").replace(/^\/+/, "");
  return relative.length > 0
    ? writeRule(`**/${relative}`, "vinctor/hook-config")
    : [];
}
