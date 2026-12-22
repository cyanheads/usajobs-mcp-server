# Developer Protocol

**Server:** usajobs-mcp-server
**Version:** 0.1.0
**Framework:** [@cyanheads/mcp-ts-core](https://www.npmjs.com/package/@cyanheads/mcp-ts-core) `^0.13.27`
**Engines:** Bun ≥1.4.4, Node ≥24.0.0
**MCP SDK:** `@modelcontextprotocol/server` ^2.5.0
**Zod:** ^4.6.7

> **Read the framework docs first:** `node_modules/@cyanheads/mcp-ts-core/CLAUDE.md` contains the full API reference — builders, Context, error codes, exports, patterns. This file covers server-specific conventions only.

---

## What's Next?

When the user asks what's next or needs direction, suggest options based on the current project state. Common next steps:

1. **Re-run the `setup` skill** — ensures CLAUDE.md, skills, structure, and metadata are populated and up to date with the current codebase
2. **Run the `design-mcp-server` skill** — if the tool/resource surface hasn't been mapped yet, work through domain design
3. **Add tools/resources/prompts** — scaffold new definitions using the `add-tool`, `add-app-tool`, `add-resource`, `add-prompt` skills
4. **Add services** — scaffold domain service integrations using the `add-service` skill
5. **Add tests** — scaffold tests for existing definitions using the `add-test` skill
6. **Field-test definitions** — exercise tools/resources/prompts with real inputs using the `field-test` skill, get a report of issues and pain points
7. **Run `devcheck`** — lint, format, typecheck, and security audit
8. **Run the `security-pass` skill** — audit handlers for MCP-specific security gaps: output injection, scope blast radius, input sinks, tenant isolation
9. **Run the `polish-docs-meta` skill** — finalize README, CHANGELOG, metadata, and agent protocol for shipping
10. **Run the `maintenance` skill** — investigate changelogs, adopt upstream changes, and sync skills after `bun update --latest`

Tailor suggestions to what's actually missing or stale — don't recite the full list every time.

---

## This Server

Wraps the keyless USAJOBS API at `data.usajobs.gov`, run by the US Office of Personnel Management (OPM): announcements of federal civilian jobs, open and closed, and the code lists they use. [`docs/design.md`](docs/design.md) is the specification: every tool, the shared contracts, the services, the measurements behind the numbers, and why each choice was made. Read the section you are about to change, and change it along with the code.

**Tools:** `usajobs_search_openings`, `usajobs_get_announcement`, `usajobs_search_history`, `usajobs_list_reference`, and with SQL on (`CANVAS_PROVIDER_TYPE`, `duckdb` unless set) `usajobs_dataframe_describe`, `usajobs_dataframe_query`, and, off by default, `usajobs_dataframe_drop`. No resources or prompts, and no auth scopes, since all of the data is public.

**Services.** Each stateful one has an `init…()` called in `setup()`, a `get…()`, and a `dispose…()` awaited in `teardown()`, in the reverse order.

| Module | Holds | Needs |
|:-------|:------|:------|
| `services/usajobs/` | `UsajobsClient`: every request to USAJOBS, with one pacer for the process, retries, and schemas for the raw answers. `Deadline`: one call's time budget | |
| `services/reference/code-lists.ts` | `CodeLists`: the agency, series, and pay plan lists, each loaded when first needed and again after a day | `UsajobsClient` |
| `services/reference/` (the rest) | Tables (`hiring-paths`, `statuses`, `gs-grades`, `us-states`, `agency-acronyms`), the resolvers that turn a code, acronym, or name into one entry, and the topics of `usajobs_list_reference` | a loaded `CodeList` |
| `services/announcements/` | `Announcement`, the form every record is normalized to; the filters search and history share, each answering pass, fail, or unknown; the sort orders and the page after a cursor. No state | the raw schemas, `CodeNames` |
| `services/announcements/announcement-lookup.ts`, `announcement-text.ts`, `html-to-markdown.ts` | One announcement by any of its numbers or its link, the record and the text read at once; the text by section, as Markdown. No state | `UsajobsClient` |
| `services/windows/` | `WindowStore`: resumable reads of one scope (series, agency) and date window, kept in memory for the call that continues them | `UsajobsClient` |
| `services/openings/` | `OpeningsSnapshot`: the open announcements in memory, with a copy on disk, refreshed every three hours over HTTP and on demand over stdio. `findOpenings()`: the snapshot, or without one a search's own scope read live. `searchOpenings()`: one search over rows in memory | `UsajobsClient`, `WindowStore` |
| `services/history/` | `readHistory()`: every announcement of a scope and window, or only counts when there are over 10,000. `searchHistory()`: one search over what was read, with the counts of a first page. No state | `WindowStore` |
| `services/canvas-bridge/` | `CanvasBridge`: the matches of a history search as four SQL tables, kept six hours at most, and the SELECTs over them. `dataset-tables.ts` defines each column once: type, description, value | the framework's `core.canvas` |
| `mcp-server/tools/shared/` | What tools have in common: input fields, the codes in filters, page size, cursors, attribution, the announcement row | `CodeLists` |

**Conventions**

- **Only `UsajobsClient` calls USAJOBS.** The pacer sees nothing else, and four requests at a time is a ceiling: the API publishes no rate, and its terms bar an unreasonable burden.
- **One `Deadline` a call:** `using deadline = new Deadline(ctx.signal)`. Read time only through `Date.now()`, `setTimeout`, and `setInterval`, never `AbortSignal.timeout()`, or fake timers can't drive it.
- **Three endings stay apart:** the upstream failed (`upstream_unavailable`), time ran out (`isOutOfTime()`, which whoever set the deadline turns into a reason), and the caller cancelled, which passes through untouched and is never retried.
- **A 204 is an answer.** USAJOBS sends it for an unknown number, an unknown code, and an empty window alike.
- **What USAJOBS left out stays out.** An absent field is absent in the output, never `0`, `''`, or a made-up label. A hiring path label missing from the table passes through as text.
- **Codes are never guessed.** A resolver returns one entry, or a miss with candidates for the caller to choose from. Filters that hold codes go through `resolveFilterCodes()`, whose reasons the tool declares with `thrownBy: 'service'`.
- **A name that decides a match is waited for, a name that is only shown isn't.** Keywords match series names and acronyms, which only the code lists have (`loadNames()`). Rows leave out a name that isn't in yet. History waits too, since it lists counts by code and is reading announcements meanwhile.
- **An agency's text is quoted.** In `content[]` it goes behind `> `, line by line, so nothing in it can pass for the server's own words. That holds only while its lines end in `\n` alone, which `html-to-markdown.ts` and `announcement-text.ts` see to.
- **Never say a person is eligible or qualified.** Report which groups an announcement accepts and what the agency wrote.
- **Every response with data carries `source`** (the `SOURCE` constant) and the time of the data. The API terms ask for both.
- **A fixed table that is a reference topic has a `…_CHECKED_ON` date**, which callers see as `retrieved_at`. Compare the table with OPM's page and move the date in the same edit.
- **Listing tools share `pageLimit()`, `cursorField`, and `nextCursorField`.** A `limit` over the cap is served at the cap with a notice. The query hash in a cursor takes everything that decides which rows match and their order, never `limit`.
- **Optional text goes through `blankAsUnset`, words to look for through `wordsOrUnset`, lists through `listOrUnset`, choices through `choice` and its variants.** Leave numbers and booleans bare, or the framework stops repairing `"50"` and `"true"`. Every string has a maximum length.
- **One `ctx.enrich.notice()` a call.** Collect the sentences and join them, since the framework keeps only the last.
- **A tool behind a gate is named nowhere else** while its gate may be off: not in another tool's description, notice, or recovery, and in the instructions only when its gate is on. The one exception is the notice of a history search that staged a dataset.
- **A dataset's name is its only protection.** Without authentication all HTTP callers share one canvas. Never list datasets, never return the canvas ID, and never pass on engine text that could hold a name the caller didn't send (`sql-errors.ts`).
- **All of a caller's SQL goes through `CanvasBridge.query()`,** which refuses what the framework's gate lets through (`sql-guard.ts`) and runs two queries at a time (`sql-query.ts`).

---

## Core Rules

- **Logic throws, framework catches.** Tool/resource handlers are pure — throw on failure, no `try/catch`. Plain `Error` is fine; the framework catches, classifies, and formats. Use error factories (`notFound()`, `validationError()`, etc.) when the error code matters.
- **Use `ctx.log`** for request-scoped logging. No `console` calls.
- **Use `ctx.state`** for tenant-scoped storage. Never access persistence directly.
- **Need input the caller didn't supply?** `return ctx.requestInput(...)` and read `ctx.inputs` when the handler is re-entered. Never `await` for user input mid-handler.
- **Secrets in env vars only** — never hardcoded.
- **Cut noise.** Add only what earns its place: no speculative generality, no guards for states the framework already prevents (Zod-validated params, classified errors), no abstraction until a third caller proves it, no option nothing sets.
- **Close the loop on issues.** When implementing work tracked by a GitHub issue, comment on the issue with what landed and close it. Do both — a comment without a close leaves stale issues open; a close without a comment leaves no record of what shipped. The comment is for future readers — state the concrete changes, not the conversation that produced them.

---

## Patterns

### Tool

```ts
// src/mcp-server/tools/definitions/list-reference.tool.ts, shortened
export function buildListReferenceTool({ clampLimits }: Pick<ToolGates, 'clampLimits'>) {
  const pageSize = pageLimit({ cap: MAX_ENTRIES, clamp: clampLimits, rows: 'entries' });

  return tool('usajobs_list_reference', {
    description: 'Look up the codes and terms USAJOBS uses: …',
    annotations: { readOnlyHint: true, openWorldHint: true },
    input: z.object({
      topic: choice(REFERENCE_TOPICS, TOPIC_ALIASES).describe('hiring_paths: the groups …'),
      filter: blankAsUnset(z.string().max(MAX_FILTER_LENGTH)).describe('A code, an acronym, …'),
      limit: pageSize.field,
      cursor: cursorField,
    }),
    output: z.object({
      entries: z.array(entrySchema).describe('The matching entries, in code order.'),
      next_cursor: nextCursorField,
    }),
    enrichment: {
      totalCount: z.number().describe('How many entries match, on all pages together.'),
      source: sourceField,
      retrieved_at: z.string().describe('When the codes were loaded from USAJOBS. …'),
      notice: z.string().optional().describe('What to know about this result.'),
    },
    errors: [/* see Errors */],

    async handler({ filter, limit, topic }, ctx) {
      using deadline = new Deadline(ctx.signal);
      const matches = await findReferences(topic, filter, getCodeLists(), deadline);
      // Required enrichment goes in before any branch, so that every return carries it.
      ctx.enrich.total(matches.entries.length);
      ctx.enrich({ source: SOURCE, retrieved_at: matches.retrievedAt });
      return { entries: matches.entries.slice(0, pageSize.apply(limit).limit).map(toEntry) };
    },

    format: ({ entries }) => [{ type: 'text', text: entries.map(renderEntry).join('\n') }],
  });
}

/** `lint:mcp` checks exported definitions, not what builds them. */
export const listReferenceTool = buildListReferenceTool({ clampLimits: true });
```

`format()` populates `content[]`, the markdown twin of `structuredContent`. Different clients read different surfaces (Claude Code → `structuredContent`, Claude Desktop → `content[]`), so both must carry the same data; the linter fails a field of `output` that the text leaves out. Text from USAJOBS goes through `escapeMarkdownInline()` there and stays raw in the output.

Add a tool to `buildToolDefinitions()` in `definitions/index.ts`, and its sentences to `server-instructions.ts` as a constant of their own. Set `sourceUrl`: the landing page derives a link from the tool's full name, and the files here leave out the `usajobs` prefix.

### Resource and prompt

This server has neither, by decision (`docs/design.md` § Resources, § Prompts). The `add-resource` and `add-prompt` skills have the patterns.

### Server config

```ts
// src/config/server-config.ts
const ServerConfigSchema = z.object({
  clampLimits: z
    .stringbool()
    .default(true)
    .describe('Serve a limit above the cap at the cap, instead of rejecting it.'),
});

const ENV_VARS = {
  clampLimits: 'USAJOBS_CLAMP_LIMITS',
} as const satisfies Record<keyof ServerConfig, string>;

/** An invalid value reads as the default here, and stops startup in getServerConfig(). */
const ToolGatesSchema = z.object({
  clampLimits: ServerConfigSchema.shape.clampLimits.catch(true),
});
```

The variables are read twice. `readToolGates()` runs before `createApp()`, for what the tool list depends on, and never throws. `getServerConfig()` runs in `setup()` and does. A setting that shapes the tool list goes in both schemas.

`parseEnvConfig` maps Zod schema paths → env var names so errors name the variable (`USAJOBS_CLAMP_LIMITS`) not the path (`clampLimits`). Throws `ConfigurationError`, which the framework prints as a clean startup banner when the call runs in `setup()`; a call at import, such as a module-scope `disabledTool()` gate, exits on the raw stack instead.

For env booleans use `z.stringbool()`, never `z.coerce.boolean()` — `Boolean("false")` is `true`, so a coerced flag can't be disabled through the environment. `z.stringbool()` parses `true/false`, `1/0`, `yes/no`, `on/off`, `y/n`, and `enabled/disabled` (any case) and rejects anything else, so `=false` actually disables.

### Server identity and instructions

`createApp()` accepts optional identity fields forwarded to the SDK's `initialize` response and the server manifest (`/.well-known/mcp.json`):

```ts
// src/index.ts
const gates = readToolGates();

await createApp({
  name: 'usajobs-mcp-server',
  title: 'usajobs-mcp-server',             // same hyphenated name as `name`, never Title Case
  instructions: buildInstructions(gates),  // session-level context
  tools: buildToolDefinitions(gates),
  // …
});
```

`instructions` is optional server-level orientation, sent on every `initialize` as session-level context. Use it for what holds across tools instead of repeating the same context in each description. Client adoption is uneven, but there's no downside when set. `description` comes from `package.json`, and `createApp()` gets no `websiteUrl`.

### Session posture and shutdown

More `createApp()` options shape how the server runs rather than how it presents itself:

```ts
await createApp({
  sessionMode: 'stateless',          // or { default: 'stateful', require: 'stateful' }
  setup(core) {
    getServerConfig();               // for its error: a bad value stops startup here
    initCodeLists(initUsajobsClient(core.config.mcpServerVersion));
  },
  async teardown() {
    await disposeCodeLists();        // first, since its loads wait in the client's queue
    disposeUsajobsClient();
  },
});
```

`sessionMode` declares the HTTP session posture in `src/` instead of leaving it to a deployment's `MCP_SESSION_MODE`, which still wins whenever it carries a meaningful value (an empty string and an unsubstituted `${…}` placeholder read as unset and fall through to the option). Add `require: 'stateful'` when a tool asks the caller for input mid-handler via `ctx.requestInput`: startup then fails with a `ConfigurationError` rather than serving a mode in which a 2025-era client can never answer the prompt. Stdio is never refused.

`teardown(core)` is the `setup()` counterpart — release a watcher, socket, or non-`unref()`'d timer there. It runs after the transport stops and before the logger closes, on every shutdown path, and a signal-triggered shutdown then exits the process explicitly (0, or 1 if a step never settles within the framework's 10 s ceiling).

---

## Context

Handlers receive a unified `ctx` object. Key properties:

| Property | Description |
|:---------|:------------|
| `ctx.log` | Request-scoped logger — `.debug()`, `.info()`, `.notice()`, `.warning()`, `.error()`. Auto-correlates requestId, traceId, tenantId. Dual-sink: Pino **and** `notifications/message` to the client, so treat it as client-visible. |
| `ctx.state` | Tenant-scoped KV — `.get(key)`, `.set(key, value, { ttl? })`, `.delete(key)`, `.getMany(keys)`, `.list(prefix, { cursor, limit })`. Accepts any JSON-serializable value; reads return its JSON form (a `Date` comes back as an ISO string). |
| `ctx.requestInput` | Suspend and ask the caller for more input — `return ctx.requestInput({ inputRequests: { key: inputRequired.elicit({ message, requestedSchema }) } })`. Never returns; the handler is re-entered with the answers. Always present. |
| `ctx.inputs` | The request's responses — `.accepted(key, schema)`, `.view(key)`, `.state()`, `.dropped` — limited to what the client declared (`elicitation` and its form/url modes, `sampling`, `roots`). Client-supplied: a consent gate trusts only a `ctx.state` record it stored when it asked, bound to the operation, caller, and target (see the `api-context` skill). |
| `ctx.clientCapabilities` | What the client declared for this request, `undefined` when no view exists. Decides whether to ask for optional context (e.g. roots); never a reason to skip a consent prompt. |
| `ctx.enrich` | Success-path agent context (empty-result notices, query echo, pagination totals) — `ctx.enrich(...)` or `.notice()` / `.total()` / `.echo()` / `.truncated()`. Reaches `structuredContent` and `content[]`; lands only when the definition declares an `enrichment` block (no-op otherwise). |
| `ctx.content` | Non-text content blocks — `.image(data, mimeType)`, `.audio(data, mimeType)`, or `ctx.content(block)` for a raw block. Prepended to `content[]` after `format()`; never enters `structuredContent`. |
| `ctx.signal` | `AbortSignal` for cancellation. |
| `ctx.requestId` | Request ID — the one every log record of the call carries and its error envelope returns as `data.requestId`. |
| `ctx.tenantId` | Tenant ID from JWT; `'default'` for stdio or HTTP with auth off. |

---

## Errors

Handlers throw — the framework catches, classifies, and formats.

**Recommended: typed error contract.** Declare `errors: [{ reason, code, when, recovery, retryable?, severity?, thrownBy? }]` on `tool()` / `resource()` to receive `ctx.fail(reason, …)` typed against the reason union. TypeScript catches typos at compile time, `data.reason` is auto-populated for observability, linter enforces conformance against the handler body. `recovery` is required (≥ 5 words, lint-validated) — the single source of truth for the agent's next move. The framework puts it on the wire whenever a failure carrying that `reason` arrives without a hint — a bare `ctx.fail('reason')` or a service throw with `data: { reason }` — as `data.recovery.hint`, mirrored into `content[]` text unless the message already contains it verbatim; override with an explicit `{ recovery: { hint: '...' } }` when dynamic runtime context matters. A declared `retryable` reaches the same failures the same way, as `data.retryable`, unless the throw sets its own. Every error envelope also carries `data.requestId`, the id the server's log records for that call carry, and `content[]` closes with `(reason … · request <id>)`. Mark an entry the service layer throws with `thrownBy: 'service'` so `error-contract-unthrown` skips it — lint-only metadata, nothing at runtime reads it. Baseline codes (`InternalError`, `ServiceUnavailable`, `Timeout`, `ValidationError`, `SerializationError`, `RequestCancelled`) bubble freely and don't need declaring.

```ts
errors: [
  { reason: 'upstream_unavailable', code: JsonRpcErrorCode.ServiceUnavailable,
    when: 'The agencies, series, or pay_plans list has not loaded yet, and USAJOBS did not send it.',
    recovery: 'Wait about a minute, then repeat this call; the hiring_paths, grades, and statuses topics work meanwhile.',
    retryable: true, thrownBy: 'service' },
  { reason: 'invalid_cursor', code: JsonRpcErrorCode.ValidationError,
    when: 'The cursor cannot be read, or came from another topic or filter.',
    recovery: 'Repeat the call without cursor, or pass next_cursor unchanged with the same topic and filter.',
    retryable: false },
],
async handler({ cursor }, ctx) {
  const after = cursor === undefined ? undefined : decodeCursor(cursor, query);
  if (after?.ok === false) throw ctx.fail('invalid_cursor', after.problem);
  // …
}
```

**Declare contracts inline on each tool.** The contract is part of the tool's public surface — one file should give the full picture. Don't extract a shared `errors[]` constant; per-tool repetition is the intended cost of locality.

**Services throw through the helpers in `services/usajobs/upstream-errors.ts`:** `upstreamUnavailable()` carries the reason that tools declare, and `outOfTime()` one that no tool does. Elsewhere, when no contract entry fits, use a factory from `@cyanheads/mcp-ts-core/errors` (`notFound(message, data?, { cause }?)`, `serviceUnavailable()`, …), `McpError` for a code without a factory, or a plain `Error`, which the framework classifies by its message.

See framework CLAUDE.md and the `api-errors` skill for the full auto-classification table, all available factories, and the contract reference.

---

## Structure

```text
src/
  index.ts                              # createApp() entry point
  config/
    server-config.ts                    # Server-specific env vars (Zod schema)
  services/
    usajobs/                            # HTTP client, deadline, raw schemas, upstream errors
    reference/                          # Code lists, fixed tables, resolvers, reference topics
    announcements/                      # The normalized announcement, its text, filters, sort orders
    windows/                            # Resumable reads of one scope and date window
    openings/                           # The snapshot, where a search reads from, the search itself
    history/                            # Reading a past window, counting and paging it
    canvas-bridge/                      # Staging history results as SQL tables
  mcp-server/
    server-instructions.ts              # buildInstructions(gates)
    tools/
      shared/                           # Input fields, codes, paging, attribution, the announcement row
      definitions/
        index.ts                        # buildToolDefinitions(gates)
        [tool-name].tool.ts             # Tool definitions, without the usajobs prefix
tests/                                  # Mirrors src/, with helpers/ for the fake upstream and clock
docs/design.md                          # The specification
```

---

## Naming

| What | Convention | Example |
|:-----|:-----------|:--------|
| Files | kebab-case with suffix | `list-reference.tool.ts` |
| Tool names | snake_case, `usajobs_` prefix | `usajobs_list_reference` |
| Tool inputs and outputs | snake_case, except the framework's `totalCount` | `next_cursor` |
| Directories | kebab-case | `src/services/reference/` |
| Descriptions | Single string or template literal, no `+` concatenation | `'The matching entries, in code order.'` |

---

## Skills

Two skill trees live at the project root, written for different readers:

| Tree | For | Written by |
|:-----|:----|:-----------|
| `framework-skills/` | The agent developing this server — framework skills (`metadata.audience: external`) plus any development-time skills of the server's own | `init` and the `maintenance` sync (framework skills); you (your own) |
| `skills/` | The agents that install the server and call its tools — tool chains, identifier sources, gates | You, deliberately, with the `add-skill` skill. Absent by default; usually none is needed |

Development skills are modular instructions. Read them directly when a task matches — e.g., `framework-skills/add-tool/SKILL.md` when adding a tool. `bun run list-skills` prints the full registry. Their directory is deliberately not `skills/`: Claude Code and Codex auto-load a plugin's root `skills/`, so a server that ships `.claude-plugin/` or `.codex-plugin/` would hand them to every agent that installs it.

A published skill in root `skills/` reaches plugin installs and the `.mcpb` bundle as-is, ships in the npm package and the Docker image, and reaches MCP clients when the server opts in with `createApp({ skills: 'skills' })`. `lint:packaging` validates the tree.

**Agent skill directory:** Copy `framework-skills/` into the directory your agent discovers (Claude Code: `.claude/skills/`, others: equivalent). Skills then load as context without referencing `framework-skills/` paths. After framework updates, run the `maintenance` skill — Phase B re-syncs the agent directory.

Available skills:

| Skill | Purpose |
|:------|:--------|
| `setup` | Post-init project orientation |
| `design-mcp-server` | Design tool surface, resources, and services for a new server |
| `add-tool` | Scaffold a new tool definition |
| `add-app-tool` | Scaffold an MCP App tool + paired UI resource |
| `add-resource` | Scaffold a new resource definition |
| `add-prompt` | Scaffold a new prompt definition |
| `add-skill` | Author a skill the server publishes in root `skills/` for the agents that use it — when one earns its place, structure, validation, delivery |
| `add-service` | Scaffold a new service integration |
| `add-test` | Scaffold test file for a tool, resource, or service |
| `field-test` | Exercise tools/resources/prompts with real inputs, verify behavior, report issues |
| `tool-defs-analysis` | Read-only audit of MCP definition language across the surface — voice, leaks, defaults, recovery hints, output descriptions |
| `security-pass` | Audit server for MCP-flavored security gaps: output injection, scope blast radius, input sinks, tenant isolation |
| `code-simplifier` | Post-session cleanup against `git diff` — modernize syntax, consolidate duplication, align with the codebase |
| `polish-docs-meta` | Finalize docs, README, metadata, and agent protocol for shipping |
| `git-wrapup` | Land working-tree changes as a commit stack — version bump, changelog, verify, commit by concern, release commit on top. No tag, no push to main; opens the release PR when the project declares release PR mode |
| `release-pr-review` | Review pass on an open release PR — simplifier + correctness review, fixes as ordinary commits on top of the stack, PR body kept in sync. Release PR mode only |
| `release-and-publish` | Fast-forward merge (release PR mode) + tag + push + npm + MCP Registry + GH Release + Docker. Picks up from `git-wrapup` |
| `maintenance` | Investigate changelogs, adopt upstream changes, sync skills to agent dirs |
| `orchestrations` | Chain task skills into a gated multi-phase pipeline — build-out, QA-fix, update-ship — when you can spawn sub-agents |
| `report-issue-framework` | File a bug or feature request against `@cyanheads/mcp-ts-core` via `gh` CLI |
| `report-issue-local` | File a bug or feature request against this server's own repo via `gh` CLI |
| `techniques` | Catalog of response/data-shaping techniques — overflow handling, payload shaping, retrieval patterns |
| `api-auth` | Auth modes, scopes, JWT/OAuth |
| `api-canvas` | DataCanvas: register tabular data, run SQL, export, plus the `spillover()` helper for big result sets — Tier 3 opt-in |
| `api-config` | AppConfig, parseConfig, env vars |
| `api-context` | Context interface, RequestContext, logger, state, multi-round-trip input |
| `api-errors` | McpError, JsonRpcErrorCode, error patterns |
| `api-linter` | Definition linter rule catalog — invoked by `bun run lint:mcp` and `devcheck` |
| `api-mirror` | MirrorService: persistent self-refreshing local mirror (embedded SQLite + FTS5) of a bulk upstream dataset — Tier 3 opt-in |
| `api-services` | LLM, Speech, Graph services |
| `api-testing` | createMockContext, test patterns |
| `api-utils` | Formatting, parsing, security, pagination, scheduling, telemetry helpers |
| `api-telemetry` | OTel catalog: spans, metrics, completion logs, env config, cardinality rules |
| `api-workers` | Cloudflare Workers runtime |

**Chaining skills into pipelines.** When the user wants a multi-phase effort — build this server out, QA-and-fix the surface, update-and-ship — *and you can spawn sub-agents*, `framework-skills/orchestrations/SKILL.md` sequences the task skills above into a gated pipeline with verification at each step. Read it to drive the run. Optional: skip it if you can't orchestrate sub-agents, and ignore it entirely if you were *spawned* as one — you've already been scoped to a single phase.

When you complete a skill's checklist, check the boxes and add a completion timestamp at the end (e.g., `Completed: 2026-03-11`).

---

## Commands

**Runtime:** Scripts use Bun's native TypeScript execution — `bun run <cmd>` is the standard invocation. `npm run <cmd>` also works (npm delegates to bun).

| Command | Purpose |
|:--------|:--------|
| `bun run build` | Compile TypeScript |
| `bun run rebuild` | Clean + build |
| `bun run clean` | Remove build artifacts |
| `bun run devcheck` | Lint + format + typecheck + security + changelog sync |
| `bun run audit:fix` | `bun audit fix` — upgrade vulnerable packages to the lowest safe version within existing ranges (`--dry-run` previews, `--latest` rewrites ranges). First response when `devcheck` flags a transitive advisory; then `bun update <name>`, then `bun dedupe` |
| `bun run audit:refresh` | Delete `bun.lock` and reinstall. Last resort after `audit:fix`, `bun update <name>`, and `bun dedupe` — re-resolves every ranged dep (the framework pin included) and rewrites the lockfile as `lockfileVersion: 2` |
| `bun run lint:mcp` | Run the MCP definition linter standalone (rule catalog: `api-linter` skill) |
| `bun run lint:packaging` | Packaging surface checks — `package.json` `author`, `server.json`/`manifest.json` env-var parity, `.mcpbignore` coverage, plugin manifests, the published `skills/` tree (run by devcheck) |
| `bun run list-skills` | Print the skill registry |
| `bun run tree` | Generate directory structure doc |
| `bun run format` | Auto-fix formatting (safe fixes only) |
| `bun run format:unsafe` | Also apply Biome's unsafe autofixes — review the diff; they can change behavior |
| `bun run test` | Run tests (Vitest — use `bun run test`, not `bun test`) |
| `bun run start:stdio` | Production mode (stdio) |
| `bun run start:http` | Production mode (HTTP) |
| `bun run changelog:build` | Regenerate `CHANGELOG.md` from `changelog/*.md` |
| `bun run changelog:check` | Verify `CHANGELOG.md` is in sync (used by devcheck) |
| `bun run bundle` | Build, pack, and clean a `.mcpb` for one-click Claude Desktop install |

**CI is one file.** `.github/workflows/codeql.yml` (scaffolded) is the only GitHub Actions workflow: CodeQL is GitHub-owned end to end, and the file runs only while the repo's CodeQL *default setup* is turned off. Verification — `devcheck`, tests, the release gates — runs locally; don't add a workflow that re-runs it.

---

## Bundling

`npm run bundle` produces a `.mcpb` extension bundle for one-click install in Claude Desktop. `mcpb pack` reads `.mcpbignore`, not `.gitignore`, so every root path the bundle must not ship — source, tests, docs, caches, logs, agent docs, plugin manifests, gitignored local files — needs a root-anchored line there (`/docs/`, never `docs/`, which also strips `node_modules/*/docs/`); `lint:packaging` names each missing or unanchored line. Root `skills/` ships on purpose. The pack step is followed by `scripts/clean-mcpb.ts`, which prunes dev dependencies (`mcpb clean`) and strips five classes of `node_modules/**` content that root-anchored `.mcpbignore` patterns cannot reach: dependency-shipped agent docs — `framework-skills/`, `skills/`, `.claude/`, `.agents/`, `AGENTS.md`, and `CLAUDE.md` at a package's root, and `SKILL.md` anywhere (a `skills/` deeper in a package is runtime code and stays); platform-specific native bindings, which would otherwise lock the bundle to the platform it was packed on; node-gyp build output beside a `binding.gyp` (`config.gypi`, Makefiles, `obj.target/`, `.deps/`, object files and debug symbols), which records the packing machine's paths — compiled `*.node` addons stay; build-only package files — the framework's `changelog/`, `scripts/`, `templates/`, and config bases (`biome.json`, `vitest.config.base.mjs`, `config/tsconfig.base.json`), and `better-sqlite3`'s `deps/` and `src/` C sources; and dependency test suites — a `test/`, `tests/`, or `__tests__/` directory at a package's root, and `*.test.*` and `*.spec.*` scripts anywhere (a `tests/` deeper in a package can be runtime code and stays). A server using DataCanvas therefore ships a portable bundle without the DuckDB native — `@duckdb/node-api` is an optional peer loaded lazily, so canvas tools report an actionable install hint and every other tool works normally. MCPB is stdio-only — HTTP and Cloudflare Workers deployments are unaffected. Consumers who don't need it can delete `manifest.json` and `.mcpbignore`; `lint:packaging` skips cleanly.

**Adding an env var requires both files:** `server.json` (registry discovery, `environmentVariables[]`) and `manifest.json` (bundle install UX, `mcp_config.env` + `user_config`). `lint:packaging` (run by `devcheck`) verifies the env var names match, that every `user_config` option is wired into `mcp_config.env` as `"X": "${user_config.X}"` (the host substitutes nothing else — `"${X}"` reaches the server as that literal string), and that an optional string option carries `"default": ""`.

**README install badges** (Claude Desktop `.mcpb`, Codex, GitHub Copilot) and the `encodeURIComponent` config-generation command are ship-time concerns — run the `polish-docs-meta` skill, which carries the badge format, layout, and generation snippets in `framework-skills/polish-docs-meta/references/readme.md`.

---

## Changelog

Directory-based, grouped by minor series via the `.x` semver-wildcard convention. Source of truth: `changelog/<major.minor>.x/<version>.md` (e.g. `changelog/0.1.x/0.1.0.md`) — one file per release, shipped in the npm package. At release, author the per-version file with a concrete version and date, then run `npm run changelog:build` to regenerate the rollup. `changelog/template.md` is a **pristine format reference** — never edited or moved; read it for the frontmatter + section layout when scaffolding. `CHANGELOG.md` is a **navigation index** (header + link + summary per version), regenerated by `npm run changelog:build` — devcheck hard-fails on drift; never hand-edit it.

Each per-version file opens with YAML frontmatter:

```markdown
---
summary: "One-line headline, ≤350 chars"  # required — powers the rollup index
breaking: false                            # optional — true flags breaking changes
security: false                            # optional — true ONLY for a source-code security fix, never a dependency CVE bump
---

# 0.1.0 — YYYY-MM-DD
...
```

`breaking: true` renders a `· ⚠️ Breaking` badge — use it when consumers must update code on upgrade (signature changes, removed APIs, config renames). `security: true` renders a `· 🛡️ Security` badge and pairs with a `## Security` body section — set it only for a security fix in this server's *own source code*, never for a routine dependency or transitive CVE bump (record those under `## Dependencies`). When both are set, badges render `· ⚠️ Breaking · 🛡️ Security`.

`agent-notes` is an optional free-form field for maintenance agents processing the release downstream. Content here won't appear in the rendered CHANGELOG — it's consumed by agents running the `maintenance` skill. Use it for adoption instructions that don't fit the human-facing sections: new files to create, fields to populate, one-time migration steps. Omit entirely when there's nothing to say.

**Section order:** the Keep a Changelog sequence — Added, Changed, Deprecated, Removed, Fixed, Security — then `Dependencies` last. Include only sections with entries — don't ship empty headers.

**Tag annotations** render as GitHub Release bodies via `--notes-from-tag`. They must be structured markdown — never a flat comma-separated string. Subject omits the version number (GitHub prepends it). See `changelog/template.md` for the full format reference.

---

## Publishing

**Every release goes through a release PR, straight-through** — `git-wrapup`'s "Release PR mode", mode `straight-through`. One run: `git-wrapup` lands the commit stack on `release/<version>`, pushes it, and opens the PR (title = the release commit subject, body = the release digest: theme line, `## Changes`, `## Gates`, changelog link last); `release-and-publish` then fast-forwards `main` locally with `git merge --ff-only`, creates the tag on `main`'s tip, pushes `main` and the tag, deletes the branch, and publishes. A caller's brief may run a given release as `gated` instead — a `release-pr-review` pass on the open PR before `release-and-publish`. **Never merge through the GitHub UI or `gh pr merge`**: squash and rebase-merge are disabled in the repo settings because both rewrite the stack (rebase-merge also strips the SSH signatures), and a merge commit breaks the linear history.

---

## Imports

```ts
// Framework — z is re-exported, no separate zod import needed
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';

// This server's own code — by relative path between files in src/
import { Deadline } from '../../../services/usajobs/deadline.js';

// — and via the path alias from src/index.ts and tests/
import { initUsajobsClient } from '@/services/usajobs/usajobs-client.js';
```

---

## Checklist

- [ ] Zod schemas: all fields have `.describe()`, only JSON-Schema-serializable types (no `z.custom()`, `z.date()`, `z.bigint()`, `z.symbol()`, `z.void()`, `z.map()`, `z.set()`, `z.function()`, `z.nan()`; no `.transform()` in `output`, though one in `input` lists as its input type)
- [ ] Optional nested objects: handler guards for empty inner values from form-based clients (`if (input.obj?.field && ...)`, not just `if (input.obj)`). When regex/length constraints matter, use `z.union([z.literal(''), z.string().regex(...).describe(...)])` — literal variants are exempt from `describe-on-fields`.
- [ ] JSDoc `@fileoverview` + `@module` on every file
- [ ] `ctx.log` for logging, `ctx.state` for storage
- [ ] Handlers throw on failure — error factories or plain `Error`, no try/catch
- [ ] `format()` renders all data the LLM needs — different clients forward different surfaces (Claude Code → `structuredContent`, Claude Desktop → `content[]`); both must carry the same data
- [ ] If wrapping external API: raw/domain/output schemas reviewed against real upstream sparsity/nullability before finalizing required vs optional fields
- [ ] If wrapping external API: normalization and `format()` preserve uncertainty; do not fabricate facts from missing upstream data
- [ ] If wrapping external API: tests include at least one sparse payload case with omitted upstream fields
- [ ] Registered in `createApp()` arrays (directly or via barrel exports)
- [ ] Tests use `createMockContext()` from `@cyanheads/mcp-ts-core/testing`
- [ ] `plugin.json` + `mcp.json` (Agent Plugins 1.0.0 — read by Codex, GitHub Copilot, VS Code, Kiro) populated — `plugin.json` `name` = the unscoped repo name (lowercase `a-z`, `0-9`, `-`, `.` only); `version`, `description`, `author`, `homepage`, `repository`, `license`, `keywords` from `package.json`; no other top-level field, `extensions` included. `mcp.json` holds one `"type": "stdio"` entry keyed by the unscoped name, `npx -y <full package name>`, and the same fixed `env` as `.codex-plugin/mcp.json`. Neither file carries a user-supplied variable (no `""`, no `${…}` besides `${PLUGIN_ROOT}`/`${PLUGIN_DATA}`): keys reach Codex through `.codex-plugin/mcp.json` `env_vars`, which works only while `.codex-plugin/plugin.json` keeps `"mcpServers": "./.codex-plugin/mcp.json"`
- [ ] `.codex-plugin/plugin.json` populated — `name`, `version`, `description`, `repository`, `license` from `package.json`; `interface.displayName` = the unscoped repo name (never the npm scope — `lint:packaging` enforces this); `interface.shortDescription` from `package.json` description
- [ ] `.codex-plugin/mcp.json` updated — server name key is the unscoped repo name; every user-supplied variable (API key, contact email, instance URL) is listed in `env_vars` so Codex forwards it from the user's environment. Never write `"KEY": ""` into `env` — an empty value replaces the user's exported key and is read as unset
- [ ] `.claude-plugin/plugin.json` populated — `name`, `version`, `description`, `author`, `repository`, `license`, `keywords` from `package.json`; inline `mcpServers` entry keyed by the unscoped repo name. Every user-supplied variable is declared under `userConfig` (`type`, `title`, `description`; `sensitive: true` for keys and tokens; `required: true` or `default: ""`) and referenced from `env` as `"KEY": "${user_config.<option>}"` — mirror the `user_config` block in `manifest.json`. Never write `"KEY": ""` into `env`
- [ ] Any new root dev path has a root-anchored line in `.mcpbignore`; `bun run bundle` and `lint:packaging` pass
- [ ] If the server publishes a skill in root `skills/`: `lint:packaging` passes, and `field-test` verified every gate and identifier claim in it against live tool behavior
- [ ] `npm run devcheck` passes
