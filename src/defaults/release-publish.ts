import type { Rule } from "../types.js";

// npm/pnpm/yarn publish, docker push and gh release create are owned by the
// Bash classifiers (canon pkg/container/github grammars) — dispatchClassifier
// intercepts those first tokens before defaults, so duplicates here would be
// dead rules that misstate the catalog.
export const releasePublishRules: Rule[] = [
  { tool: "Bash", matchType: "prefix", pattern: "cargo publish", action: "deploy", resource: "cargo/crate" },
];
