# Vinctor Claude Code Hook — slack MCP classifier Design Spec

> **Status:** Boundary Preview (continued)
> **Date:** 2026-06-10
> **Builds on:** the filesystem and github MCP classifier increments.
> **Authoritative for:** a built-in classifier for the `slack` MCP server (messaging + read core, across the two popular tool-naming conventions). Version label `0.3.0-preview.3`.

---

## 1. Scope

The MCP dispatch + `resolve()` wiring already exist. This increment adds one
registry entry — `slack` → `slackClassifier` — plus the classifier and its tests.
**No `mapping.ts` change.**

### 1.1 Two servers, one table
There is no single canonical Slack MCP server. Two popular ones use **disjoint
tool names**:
- The reference `@modelcontextprotocol/server-slack` (archived) and its Zencoder
  fork — 8 tools, `slack_*` prefix.
- korotovsky `slack-mcp-server` (actively maintained) — `conversations_*` /
  `channels_*` / `reactions_*` / `users_*` names.

Because the names don't collide, **one classifier table covers both**. The official
Slack-hosted server's tool names are unverified; its (and any other) unknown tools
resolve to `RecognizedButUnclassified` → ask.

### 1.2 In scope (mapped)
**Reference:** `slack_list_channels`, `slack_post_message`, `slack_reply_to_thread`,
`slack_add_reaction`, `slack_get_channel_history`, `slack_get_thread_replies`,
`slack_get_users`, `slack_get_user_profile`.
**korotovsky messaging/read:** `channels_list`, `channels_me`,
`conversations_history`, `conversations_replies`, `conversations_search_messages`,
`conversations_unreads`, `conversations_add_message`, `conversations_join`,
`conversations_leave`, `conversations_mark`, `reactions_add`, `reactions_remove`,
`users_search`.

### 1.3 Out of scope (→ RBU → ask)
korotovsky niche: `usergroups_*` (incl. `usergroups_me` dual-mode), `saved_*`. Any
unknown / hosted-server tool. A later increment can add them.

### 1.4 Preserved
Operator config wins. The classifier only produces `(action, resource)` — no reason
strings, no `/v1/enforce` body change. All five ratchets unchanged.

---

## 2. Action vocabulary

From the fixed verbs, slack uses exactly two:
- **read** — listings, history, thread replies, user lookups, search.
- **send** — anything that emits to Slack: post a message, reply, add/remove a
  reaction, join/leave a channel, mark a conversation read.

No `delete`: neither server exposes a delete-message tool, and a reaction removal /
channel leave is modeled as `send` (an outbound state change), consistent with the
fixed vocabulary. (A future `delete_message`/`chat_delete` tool would map to
`delete`; not present today, so not mapped.)

---

## 3. Resource scheme

```
slack/<target>     channel-scoped (target = channel id C…/G…/D…, or a human form #general / @user)
slack              workspace-scoped (no specific channel)
```

- The target comes from `input.channel_id` for channel-scoped tools, or
  `input.filter_in_channel` for search. A target is "present" iff it is a non-empty
  string without a null byte; it is passed through **as-is** (no `#name`→id
  resolution — that would require a Slack API call the hook can't make). Operator
  policy should be written to cover both id and human forms.
- Reactions and thread replies use the **channel** as the resource (not the specific
  message ts) — the channel is Slack's natural authorization boundary.
- Workspace-scoped reads (list channels, list/search users, unreads) and the
  user-profile read map to the coarse `slack` resource (no channel involved).

---

## 4. Tool table (in scope)

`scope`: `channel` (target from `channel_id`), `workspace` (no target → `slack`),
`search` (target from `filter_in_channel`, optional).

| tool | action | scope |
|---|---|---|
| `slack_list_channels` | read | workspace |
| `slack_get_users` | read | workspace |
| `slack_get_user_profile` | read | workspace |
| `slack_get_channel_history` | read | channel |
| `slack_get_thread_replies` | read | channel |
| `slack_post_message` | send | channel |
| `slack_reply_to_thread` | send | channel |
| `slack_add_reaction` | send | channel |
| `channels_list` | read | workspace |
| `channels_me` | read | workspace |
| `conversations_unreads` | read | workspace |
| `users_search` | read | workspace |
| `conversations_history` | read | channel |
| `conversations_replies` | read | channel |
| `conversations_search_messages` | read | search |
| `conversations_add_message` | send | channel |
| `conversations_join` | send | channel |
| `conversations_leave` | send | channel |
| `conversations_mark` | send | channel |
| `reactions_add` | send | channel |
| `reactions_remove` | send | channel |

---

## 5. Resolution algorithm

```
slackClassifier(tool, input):
  desc = TOOL_TABLE[tool]
  if !desc: return RecognizedButUnclassified        // unknown / out-of-scope / hosted-server tool
  action = desc.action

  switch desc.scope:
    "workspace":
      return Mapped{ action, "slack" }
    "channel":
      target = strField(input.channel_id)
      if target: return Mapped{ action, `slack/${target}` }
      // no target:
      if action == "send": return RecognizedButUnclassified   // never send to an ambiguous target
      else:                return Mapped{ "read", "slack" }    // read tolerates a missing channel
    "search":
      target = strField(input.filter_in_channel)
      return Mapped{ "read", target ? `slack/${target}` : "slack" }
```

`strField(v)` = the string iff `v` is a non-empty string without a null byte, else
undefined.

---

## 6. Edge cases → state

| Case | State |
|---|---|
| channel send tool, `channel_id` present | `Mapped{send, slack/<channel>}` |
| channel send tool, `channel_id` missing/empty/non-string | `RecognizedButUnclassified` |
| channel read tool, `channel_id` present | `Mapped{read, slack/<channel>}` |
| channel read tool, `channel_id` missing | `Mapped{read, slack}` (workspace fallback) |
| workspace tool | `Mapped{action, slack}` |
| `conversations_search_messages` with `filter_in_channel` | `Mapped{read, slack/<channel>}` |
| `conversations_search_messages` without it | `Mapped{read, slack}` |
| human-form target (`#general`, `@user`) | `Mapped{send|read, slack/#general}` (passed through) |
| unknown / niche / hosted-server tool | `RecognizedButUnclassified` |
| non-`slack` MCP server | `NotApplicable` (handled by dispatch) |

All non-`Mapped` results resolve to `ask`. No implicit deny.

---

## 7. Code organization

### New files
```
src/classifiers/mcp/slack.ts            // slackClassifier(tool, input)
test/classifiers/mcp/slack.test.ts
```
### Modified
```
src/classifiers/index.ts                // MCP_REGISTRY: add slack: slackClassifier
package.json / package-lock.json         // version 0.3.0-preview.3
README.md                               // tool-coverage note: filesystem + github + slack
```
### Unchanged
`mapping.ts`, the filesystem/github classifiers, `output.ts`, `enforce-client.ts`,
`parser.ts`, `config.ts`, `defaults/**`, all ratchet tests.

---

## 8. Testing (TDD)

`test/classifiers/mcp/slack.test.ts` covers, at minimum:
- A workspace read (`slack_list_channels`, `channels_list`, `slack_get_users`,
  `users_search`) → `read, slack`.
- A channel read with channel present (`slack_get_channel_history`,
  `conversations_history`) → `read, slack/<channel>`; and missing channel → `read, slack`.
- Each send form: `slack_post_message`, `slack_reply_to_thread`, `slack_add_reaction`,
  `conversations_add_message`, `reactions_add`, `reactions_remove`,
  `conversations_join`/`leave`/`mark` → `send, slack/<channel>`.
- A DM target (`channel_id: "D…"`) and a human-form target (`#general`) → passed through.
- search with and without `filter_in_channel`.
- Edge: send tool missing/empty `channel_id` → RBU; unknown tool (`frob`) and niche
  tool (`usergroups_create`, `saved_list`) → RBU.
- Dispatch + resolve integration: `dispatchMcpClassifier(mcp__slack__slack_post_message)`
  routes to the slack classifier; `resolve()` maps it (source classifier); operator
  config still overrides; a niche slack tool → Unmapped (ask).

All existing tests stay green (currently 256). Build clean.

---

## 9. Out of scope (this increment)
korotovsky niche (`usergroups_*`, `saved_*`); per-message (ts) authorization
granularity; human-name→id normalization; a `delete` action (no delete-message tool
exists today); a config toggle to disable a built-in classifier; `npm publish`.

---

## 10. Acceptance criteria
- `mcp__slack__<tool>` for in-scope tools (both naming conventions) maps per §4–§5.
- Send tools with an ambiguous target, and unknown/niche/hosted tools, resolve to
  `ask` (RBU) — never an implicit deny.
- Operator config still overrides; non-slack MCP servers unaffected.
- `npm test` green; `npm run build` clean.
- `package.json` is `0.3.0-preview.3`; README documents filesystem + github + slack.
