import type { Rule } from "../types.js";

// SKELETAL per spec §7.1. (gh secret set is owned by the gh classifier —
// canon github/<owner>/<repo>/secret — so it is not duplicated here.)
export const exfiltrationRules: Rule[] = [
  { tool: "Bash", matchType: "prefix", pattern: "scp",            action: "send",  resource: "net/scp" },
];
