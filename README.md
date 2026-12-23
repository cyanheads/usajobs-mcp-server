<div align="center">
  <h1>@cyanheads/usajobs-mcp-server</h1>
  <p><b>Search USAJOBS federal job openings by hiring path (public, veterans, federal employees), read full announcements, analyze past postings since 2017 via MCP. STDIO or Streamable HTTP.</b>
  <div>6 Tools (+1 opt-in)</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.1.1-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/usajobs-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.5.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/usajobs-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/usajobs-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/usajobs-mcp-server/releases/latest/download/usajobs-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22usajobs-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fusajobs-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://usajobs.caseyjhand.com/mcp](https://usajobs.caseyjhand.com/mcp)

</div>

---

## Overview

US federal civilian job announcements from USAJOBS. Each one names the groups it accepts, called hiring paths (the public, veterans, current federal employees, one agency's own staff, and others), and agencies reject applications from anyone else. Search the open ones by group, including those closed to the public, read any announcement in full, and count past announcements, for the whole government or by occupation and agency. Runs as a stdio process, a local Streamable HTTP server, or the public hosted endpoint above, with no API key.

This is an unofficial service. It is not operated, sponsored, or endorsed by the US Office of Personnel Management (OPM), which runs USAJOBS.

### Tools

| Tool | Description |
|:---|:---|
| `usajobs_search_openings` | Search open announcements by who may apply, occupation, agency, place, grade, and pay |
| `usajobs_get_announcement` | Read one announcement in full, open or closed, by control number, announcement number, or usajobs.gov link |
| `usajobs_search_history` | Count and list announcements opened since 2017, for the whole government or by occupational series, agency, or both, with yearly totals, cancellations, and advertised pay |
| `usajobs_list_reference` | Look up hiring paths, agencies, series, pay plans, grades, and statuses, and how current the data is |
| `usajobs_dataframe_describe` | List the tables, columns, and row counts of a staged history result |
| `usajobs_dataframe_query` | Run one read-only SQL SELECT over staged history tables |
| `usajobs_dataframe_drop` | Drop a staged history result before it expires; opt-in via `USAJOBS_DATAFRAME_DROP_ENABLED=true` |

## Capability reference

### `usajobs_search_openings` <sub>tool</sub>

- With no `hiring_paths`, returns jobs open to the public. Naming groups (`vet`, `fed-competitive`, `mspouse`, `disability`, and others, or `any`) adds the jobs limited to them; `current_agency` adds that agency's internal announcements, and `targeted_only` drops the jobs the public can also apply to
- Filters: `keywords`, `series`, `agencies`, `states`, `city`, `country`, `remote`, `pay_plan`, `grade_min` / `grade_max`, `salary_min`, `appointment_types`, `work_schedules`, `clearances`, `supervisory`, `travel_max`, `service_types`, `opened_since`, `closes_by`; `city` takes one city or a list, each alone or with its state or country; `sort` is `newest`, `closing_soon`, or `salary`; up to 1,000 per page (default 25), continued with `cursor`
- `keywords` match the title, series name, agency, department, and office, never the announcement text, so a four-digit `series` covers an occupation better, and a group such as `0800` a whole field; `related_series` suggests which. The start of a word is enough, and a plural finds the singular (`nurses` finds Nurse)
- An empty search says which keyword is to blame and offers `states` or `city` for one that is a place. A retired agency or series code is named, with where to look instead
- `limited_to_others` counts the matches that accept none of your groups, and `could_not_compare` those a filter had nothing to judge by

---

### `usajobs_get_announcement` <sub>tool</sub>

- `id` is a nine-digit control number, an announcement number as printed, or a usajobs.gov job link; `sections` picks parts of the text (`summary`, `duties`, `requirements`, `qualifications`, `education`, `documents`, `how_to_apply`, `evaluation`, `other`), all by default
- Returns who may apply, with the agency's own clarification (often narrower than the groups), and the text converted from the agency's HTML to Markdown; the official version is at `url`. `text_status` is `complete`, `none_published`, or `unavailable`
- An unknown number returns `found: false` with `guidance`, and an announcement number that covers several postings adds `candidates` to choose from

---

### `usajobs_search_history` <sub>tool</sub>

- Takes `series`, `agencies`, or both, at most five series-agency combinations, or neither for the whole government. A group of series needs agencies beside it, and then each agency counts as one. `opened_from` / `opened_to` set the window (default: January 1 three years back through today); `keywords`, `states`, `city`, `pay_plan`, `grade_min` / `grade_max`, and `statuses` (such as `job-canceled`) narrow the result
- Counts are reliable from March 2017 on; most announcements that closed earlier are missing
- A retired agency or series code is named, with where to look instead
- The first page has counts by year (with statuses and `canceled_share`), the 40 largest pay groups, and the top 10 agencies and series, or as many of each as `summary_limit` asks for, up to 1,000; rows come up to 1,000 per page (default 25), continued with `cursor`
- A scope over 10,000 announcements returns `status: "too_broad"` with counts in `window_counts`, by calendar year for the whole government or a single combination, and `notice` names the filters the counts leave out; a search that runs out of time fails as `history_incomplete`, and repeating the same call continues it
- With SQL on, every match is also staged as four tables (announcements, locations, hiring paths, series) under the name in `dataset`

---

### `usajobs_list_reference` <sub>tool</sub>

- `topic` is `hiring_paths`, `agencies`, `series`, `pay_plans`, `grades`, `statuses`, or `coverage`; `filter` takes a code, an acronym, or words from the name (a series group such as `0800` lists its series); `parent` lists the agencies of one department (`HS`, `DHS`, or `Homeland Security`); up to 1,000 per page (default 25), continued with `cursor`
- Agencies, series, pay plans, and hiring paths carry `open_announcements` when the server has a recent listing, and `sort: "open_announcements"` puts the largest first; `coverage` says how old that listing is

---

### `usajobs_dataframe_describe` <sub>tool</sub>

- `dataset` is the name `usajobs_search_history` returned, or one of its table names; no tool lists datasets, so keep the name
- Returns each table's columns, types, and row count, the filters that produced it, and `expires_at` (six hours from staging at most)
- Not listed when `CANVAS_PROVIDER_TYPE=none`

---

### `usajobs_dataframe_query` <sub>tool</sub>

- One DuckDB SELECT in `sql`, up to 10,000 characters; a dataset's tables join on `control_number`, and one query can combine several datasets
- Up to 1,000 rows per call (default 25), paged in the SQL with `ORDER BY`, `LIMIT`, and `OFFSET`; a query is stopped after 30 seconds, and a result over 10 MB is refused
- Writes, files, settings, system catalogs, and some functions are refused as `sql_not_allowed`
- Not listed when `CANVAS_PROVIDER_TYPE=none`

---

### `usajobs_dataframe_drop` <sub>tool</sub>

- Drops all of one dataset's tables; `dropped: false` when there is none by that name
- Listed only with `USAJOBS_DATAFRAME_DROP_ENABLED=true` and SQL on

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

USAJOBS-specific:

- Reads the keyless USAJOBS archive, which includes the announcements closed to the public that the keyed USAJOBS Search API leaves out
- Openings come from a listing refreshed about every three hours (over stdio, when a search finds it older than that) and saved to disk. The first load takes a minute or more: until then a search that names a single series or an agency is usually answered live, and others can fail as `snapshot_loading`, so repeat the call
- USAJOBS can be slow. Requests are paced, at most four at a time, and a large history search can take two or three calls
- Agencies resolve from a code, acronym, or name, series from a code (also with a pay plan in front, as in `GS-2210`), group, or name, and states from a code or name; an unknown or ambiguous value returns candidates
- Read-only: applications are made on usajobs.gov. There is no search of the full announcement text and none by distance from a place
- An announcement is not a position: one can fill many or none. Many statuses are never finalized, so canceled counts are a floor and hires can't be counted, and pay is what was advertised, not what anyone was paid

Agent-friendly output:

- Provenance on every response with data: `source`, the time it was read (`as_of` or `retrieved_at`), and each announcement's official `url`, the attribution OPM encourages in its [API terms](https://developer.usajobs.gov/guides/terms-of-service), which allow reuse of the data without prior approval
- Uncertainty stays visible: fields USAJOBS left out are absent, and announcements a filter could not judge are counted in `could_not_compare`
- A skill for the calling agent, `usajobs-guide`: which groups to search for, where eligibility is written, how to read pay for one city, and when hiring counts can be compared. It comes with the plugin and is served to MCP clients that read skills
- Empty results name the filters whose removal would find the most
- Groups are reported as published, and no response says whether a person is eligible or qualified

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http usajobs-mcp-server https://usajobs.caseyjhand.com/mcp
```

Or run it locally:

```sh
claude mcp add usajobs-mcp-server -- npx -y @cyanheads/usajobs-mcp-server
```

For other clients, add this to the MCP config file:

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

No API key or setting is required. The Claude Desktop bundle (`.mcpb`) leaves out the DuckDB binary, so it runs without the dataframe tools; for those, use the config above. For Docker or a source build, see [Running the server](#running-the-server).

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
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. | `stateless` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. With `none`, all HTTP callers share one SQL canvas, and anyone who has a dataset's name can query it. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOGS_DIR` | Directory for log files. Use an absolute path. | `<app-root>/logs` |
| `OTEL_ENABLED` | Enable [OpenTelemetry](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for every server setting and the common framework overrides.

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
| `src/services/windows` | Resumable, cached reads of one series, agency, or everything over a date window. |
| `src/services/history` | Reads and counts a past window for `usajobs_search_history`. |
| `src/services/reference` | Code lists, fixed tables, and code resolution. |
| `src/services/canvas-bridge` | History results as SQL tables. |
| `skills` | The skill this server publishes for the agents that call its tools. |
| `tests` | Unit and integration tests, mirroring `src/`. |
| `docs` | [Design](./docs/design.md) and [directory tree](./docs/tree.md). |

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
