import type { Rule } from "../types.js";
import { secretsRules } from "./secrets.js";
import { protectedFilesRules } from "./protected-files.js";
import { releasePublishRules } from "./release-publish.js";
import { infraOpsRules } from "./infra-ops.js";
import { exfiltrationRules } from "./exfiltration.js";

export function allDefaultsInOrder(): Rule[] {
  return [
    ...secretsRules,
    ...protectedFilesRules,
    ...releasePublishRules,
    ...infraOpsRules,
    ...exfiltrationRules,
  ];
}
