<div align="center">
  <h1>@cyanheads/usajobs-mcp-server</h1>
  <p><b>Search open USAJOBS federal jobs by who may apply, read full text, and analyze hiring history via MCP. STDIO or Streamable HTTP.</b>
  <div>6 Tools (+1 opt-in)</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.1.1-blue.svg?style=flat-square)](./CHANGELOG.md) [![npm](https://img.shields.io/npm/v/@cyanheads/usajobs-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/usajobs-mcp-server) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/usajobs-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.5.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/usajobs-mcp-server/releases/latest/download/usajobs-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22usajobs-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fusajobs-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

---

## Overview

US federal civilian job announcements from USAJOBS. Each announcement names the groups it accepts (the public, veterans, current federal employees, one agency's own staff and others), and an application from outside those groups is rejected unread. This server searches open announcements by those groups, including the ones closed to the public, reads any announcement in full, and counts past hiring by occupation and agency. No API key is needed. It runs over stdio or Streamable HTTP.

This is an unofficial service. The US Office of Personnel Management (OPM), which runs USAJOBS, does not endorse it.

### Tools

| Tool | Description |
|:---|:---|
| `usajobs_search_openings` | Open announcements by who may apply, occupation, agency, place, grade, and pay |
| `usajobs_get_announcement` | One announcement in full, open or closed |
| `usajobs_search_history` | Announcements opened in a past window, with yearly counts, cancellations, and advertised pay |
| `usajobs_list_reference` | Codes and terms: hiring paths, agencies, series, pay plans, grades, statuses, coverage |
| `usajobs_dataframe_describe` | Tables, columns, and row counts of a staged history result |
| `usajobs_dataframe_query` | One read-only SQL SELECT over staged history tables |
| `usajobs_dataframe_drop` | Drop a staged result early; opt-in via `USAJOBS_DATAFRAME_DROP_ENABLED=true` |

## Capability reference

### `usajobs_search_openings` <sub>tool</sub>

- With no `hiring_paths`, returns jobs open to the public. Naming groups (`vet`, `fed-competitive`, `mspouse`, `disability` and others, or `any`) adds the jobs limited to them; `current_agency` adds that agency's internal announcements, and `targeted_only` drops the jobs the public can also apply to
- Filters: `keywords`, `series`, `agencies`, `states`, `city`, `country`, `remote`, `pay_plan`, `grade_min` / `grade_max`, `salary_min`, `appointment_types`, `work_schedules`, `clearances`, `opened_since`, `closes_by`; `sort` is `newest`, `closing_soon`, or `salary`; `limit` defaults to 25, at most 1,000 a page, with `cursor`
- `keywords` match the title, series name, agency, department, and office, never the announcement text. `limited_to_others` counts the announcements left out because they accept none of your groups, and `could_not_compare` counts those a filter had nothing to judge

```json
{ "hiring_paths": ["vet"], "series": ["2210"], "states": ["WA"] }
```

```json
{ "current_agency": "VA", "targeted_only": true, "keywords": "nurse" }
```

---

### `usajobs_get_announcement` <sub>tool</sub>

- `id` is a nine-digit control number, an announcement number as printed, or a usajobs.gov job link; `sections` picks parts of the text (`summary`, `duties`, `requirements`, `qualifications`, `education`, `documents`, `how_to_apply`, `evaluation`, `other`), all by default
- Returns who may apply, with the agency's own clarification (often narrower than the groups), and the text as Markdown. `text_status` is `complete`, `none_published`, or `unavailable`
- An announcement number that covers several postings returns `found: false` with `candidates` to choose from

```json
{ "id": "https://www.usajobs.gov/job/897220600", "sections": ["qualifications", "how_to_apply"] }
```

---

### `usajobs_search_history` <sub>tool</sub>

- Needs `series`, `agencies`, or both, at most five series-agency combinations. `opened_from` / `opened_to` set the window (default: today, back to January 1 of the third year before); `keywords`, `states`, `pay_plan`, and grades filter what was read
- The first page has counts by year (with statuses and `canceled_share`), the 40 largest pay groups, and the top 10 agencies and series; rows page by `cursor`. A scope over 10,000 announcements returns `status: "too_broad"` with exact counts in `window_counts`
- With SQL on, all matches are also staged as four tables (announcements, locations, hiring paths, series), and the response names the `dataset`. A large search that runs out of time fails as `history_incomplete`; repeat the same call to continue

```json
{ "series": ["2210"], "agencies": ["NASA"] }
```

---

### `usajobs_list_reference` <sub>tool</sub>

- `topic` is `hiring_paths`, `agencies`, `series`, `pay_plans`, `grades`, `statuses`, or `coverage`; `filter` takes a code, an acronym, or words from the name
- Agencies, series, pay plans, and hiring paths carry `open_announcements` when the server has a recent listing; `coverage` says how old that listing is

```json
{ "topic": "agencies", "filter": "forest service" }
```

---

### `usajobs_dataframe_describe` <sub>tool</sub>

- `dataset` is the name `usajobs_search_history` returned, or one of its table names. There is no listing of datasets
- Returns each table's columns, types, and row count, the filters that produced it, and when it expires (six hours at most)

```json
{ "dataset": "df_XXXXXXXXXX" }
```

---

### `usajobs_dataframe_query` <sub>tool</sub>

- One DuckDB SELECT in `sql`, up to 10,000 characters; tables join on `control_number`, and several datasets can be combined. At most 1,000 rows a call, so page with `ORDER BY`, `LIMIT`, and `OFFSET`
- A query is stopped after 30 seconds. Writes, files, settings, system catalogs, and some functions are refused

```json
{ "sql": "SELECT open_year, COUNT(*) AS announcements, COUNT(*) FILTER (WHERE canceled) AS canceled FROM df_XXXXXXXXXX_announcements GROUP BY open_year ORDER BY open_year" }
```

---

### `usajobs_dataframe_drop` <sub>tool</sub>

- Drops all of one dataset's tables; `dropped: false` when there is none by that name
- Listed only with `USAJOBS_DATAFRAME_DROP_ENABLED=true` and SQL on

```json
{ "dataset": "df_XXXXXXXXXX" }
```

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

USAJOBS-specific:

- Reads the keyless USAJOBS archive, which includes announcements closed to the public, so there is no key to request
- Keeps the open announcements in memory and saves a copy on disk, refreshed about every three hours (over stdio, when a search needs it)
- Paces requests to USAJOBS, at most four at a time
- Resolves agency codes, acronyms, and names, series codes and names, and state names, and returns candidates when a value is unknown or ambiguous

Agent-friendly output:

- Every data response names its source and the time of the data
- Missing upstream fields stay absent, and rows a filter could not judge are counted
- An empty search says which filter to relax
- Groups are reported as published. The server never says whether a person is eligible or qualified

### How it behaves

- **The first search on a new machine.** The full list of openings takes a minute or more to load. It is saved to disk, and a copy under 36 hours old makes later starts quick. While the list loads, a search that names a series or an agency is usually answered from that part of USAJOBS; other searches may return `snapshot_loading`, so call again.
- **Slow upstream.** USAJOBS can be slow or briefly unavailable. A large history search can take two or three calls.

### What the numbers can't say

- An announcement isn't a position. One can fill many, or none.
- Many statuses are never finalized, so canceled counts are a floor and hires can't be counted.
- History coverage starts in 2017.
- Pay is what was advertised, across grades and localities, not what anyone was paid.

## Getting started

Add it to Claude Code:

```sh
claude mcp add usajobs-mcp-server -- npx -y @cyanheads/usajobs-mcp-server
```

Or to Codex:

```sh
codex mcp add usajobs-mcp-server -- npx -y @cyanheads/usajobs-mcp-server
```

For other clients, add this to the MCP config file (`bunx` with `["@cyanheads/usajobs-mcp-server"]` works too):

```json
{
  "mcpServers": {
    "usajobs-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/usajobs-mcp-server"]
    }
  }
}
```

The Claude Desktop bundle (`.mcpb`) leaves out the DuckDB binary, so it runs without SQL and the dataframe tools. For those, use the config above. For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

Every variable is optional.

| Variable | Description | Default |
|:---|:---|:---|
| `USAJOBS_CACHE_DIR` | Absolute path of the directory for the saved copy of open announcements. | The user's cache directory |
| `USAJOBS_CLAMP_LIMITS` | Serve a `limit` above a tool's cap at the cap, with a notice. `false` rejects it. | `true` |
| `CANVAS_PROVIDER_TYPE` | SQL engine for history results: `duckdb`, or `none` to turn SQL and its tools off. | `duckdb` |
| `USAJOBS_DATAFRAME_DROP_ENABLED` | Set `true` to offer `usajobs_dataframe_drop`. | `false` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_HOST` | HTTP server host. | `127.0.0.1` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. With `none`, all HTTP callers share one SQL canvas, and a dataset's name is what keeps it apart. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOGS_DIR` | Directory for log files. Use an absolute path. | `<app-root>/logs` |
| `LOG_TOOL_FAILURE_PAYLOADS` | Log each failed tool call's arguments and result, redacted by key name and capped at `LOG_TOOL_FAILURE_PAYLOAD_MAX_BYTES` (default `16384`). A secret inside a free-form value is not redacted. | `false` |
| `OTEL_ENABLED` | Enable [OpenTelemetry instrumentation](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry) (spans, metrics, completion logs). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for the full list of optional overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.4.4](https://bun.sh/) or higher (or Node.js v24+).

- **Clone and install:**

  ```sh
  git clone https://github.com/cyanheads/usajobs-mcp-server.git
  cd usajobs-mcp-server && bun install
  ```

- **Build and run:**

  ```sh
  bun run rebuild
  bun run start:http   # or start:stdio; HTTP listens at http://localhost:3010/mcp
  ```

- **Run checks and tests:**

  ```sh
  bun run devcheck     # Lint, format, typecheck, security
  bun run test         # Vitest test suite
  bun run lint:mcp     # Validate MCP definitions against spec
  ```

### Docker

```sh
docker run --rm -p 127.0.0.1:3010:3010 -v usajobs-cache:/usr/src/app/.cache ghcr.io/cyanheads/usajobs-mcp-server:latest
```

The image defaults to HTTP transport on port 3010, stateless session mode, and logs to `/var/log/usajobs-mcp-server`. The volume keeps the saved copy of openings when the container is replaced. Authentication is off by default, so set `MCP_AUTH_MODE` before publishing the port beyond your machine. To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "-v", "usajobs-cache:/usr/src/app/.cache", "ghcr.io/cyanheads/usajobs-mcp-server:latest"]`. To build locally, `docker build -t usajobs-mcp-server .`; OpenTelemetry peer dependencies are installed by default, and `--build-arg OTEL_ENABLED=false` omits them.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/index.ts` | `createApp()` entry point: registers the tools and starts the services. |
| `src/config` | Server environment variable parsing and validation with Zod. |
| `src/mcp-server/tools` | Tool definitions (`definitions/*.tool.ts`) and what they share. |
| `src/services/usajobs` | Paced USAJOBS client, deadlines, and raw response schemas. |
| `src/services/announcements` | The normalized announcement, its text, filters, and sort orders. |
| `src/services/openings` | The listing of open announcements and its saved copy. |
| `src/services/history`, `windows` | Resumable reads of past windows and their counts. |
| `src/services/reference` | Code lists, fixed tables, and code resolution. |
| `src/services/canvas-bridge` | History results as SQL tables. |
| `tests` | Unit and integration tests, mirroring `src/`. |
| `docs` | [Design](./docs/design.md) and [directory tree](./docs/tree.md). |

## Data and terms

Data comes from USAJOBS, run by OPM. The [USAJOBS API Terms of Service](https://developer.usajobs.gov/guides/terms-of-service) let public data be copied, stored, reformatted, and redistributed without prior approval. OPM asks reusers to name USAJOBS, link the current announcement, give the retrieval date, and say their service is unofficial, and every response here carries what you need for that. Text is converted from each agency's HTML, so the official version is the one on usajobs.gov. Contact details inside announcement text stay as published.

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) and [`AGENTS.md`](./AGENTS.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches: no `try/catch` in tool logic
- Use `ctx.log` for logging, `ctx.state` for storage
- Register new tools in `buildToolDefinitions()` (`src/mcp-server/tools/definitions/index.ts`)
- Only `UsajobsClient` calls USAJOBS; validate the raw response, normalize it, and never fill in a field USAJOBS left out

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.
