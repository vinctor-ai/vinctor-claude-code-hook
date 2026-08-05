import type { Rule } from "../types.js";
import { secretsRules } from "./secrets.js";
import { protectedConfigPathRules, protectedFilesRules } from "./protected-files.js";
import { releasePublishRules } from "./release-publish.js";
import { infraOpsRules } from "./infra-ops.js";
import { exfiltrationRules } from "./exfiltration.js";

export function allDefaultsInOrder(configPath?: string): Rule[] {
  return [
    ...secretsRules,
    ...protectedFilesRules,
    ...protectedConfigPathRules(configPath),
    ...releasePublishRules,
    ...infraOpsRules,
    ...exfiltrationRules,
  ];
}
