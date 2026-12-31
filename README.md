<div align="center">
  <h1>@cyanheads/usajobs-mcp-server</h1>
  <p><b>Search USAJOBS federal job openings by hiring path (public, veterans, federal employees), read full announcements, analyze past postings since 2017 via MCP. STDIO or Streamable HTTP.</b>
  <div>6 Tools (+1 opt-in)</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.2.2-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/usajobs-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/usajobs-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/usajobs-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0-blueviolet.svg?style=flat-square)](https://bun.sh/)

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

US federal job openings from USAJOBS, including those closed to the public. Search as a veteran, military spouse, or federal employee, read announcements in full, and see how often an agency has posted a job since 2017 and at what pay. No API key needed.

### Tools

| Tool | Description |
|:---|:---|
| `usajobs_search_openings` | Search open jobs by who may apply, occupation, agency, place, grade, and pay |
| `usajobs_get_announcement` | Read one announcement in full, open or closed, from its number or its usajobs.gov link |
| `usajobs_search_history` | Count and list announcements since 2017 for an occupation, an agency, or the whole government, with cancellations and advertised pay |
| `usajobs_list_reference` | Look up hiring paths, agencies, occupational series, pay plans, grades, and statuses |
| `usajobs_dataframe_describe` | List the SQL tables and columns of a history result |
| `usajobs_dataframe_query` | Run a read-only SQL SELECT over history results |
| `usajobs_dataframe_drop` | Drop a history result's SQL tables early; not listed unless `USAJOBS_DATAFRAME_DROP_ENABLED=true` |

Ships the [`usajobs-guide`](./skills/usajobs-guide/SKILL.md) agent skill (`skill://usajobs-guide/SKILL.md`): what to check before telling someone they can apply, or reporting pay and hiring trends.

## Capability reference

### `usajobs_search_openings` <sub>tool</sub>

- `hiring_paths` names the applicant's groups, such as `vet`, `mspouse`, `fed-competitive`, `student`, or `disability`, and adds the jobs limited to them. Without it you get the jobs open to the public; `any` covers every group
- `current_agency` adds internal postings filed by that agency. If the department would add more, the first page gives the count. Check the agency clarification for restrictions. `targeted_only` drops public postings, and `limited_to_others` counts matches that accept none of the groups you named
- Filter by job (`series`, `agencies`, `keywords`, `clearances`, `travel_max`), place (`states`, `city`, `country`, `remote`), pay (`grade_min`, `grade_max`, `promotion_min`, `pay_plan`, `salary_min`), dates (`opened_since`, `closes_by`), and more
- `keywords` searches titles, series names and hiring organizations. It recognizes spellings such as `healthcare` and `health care`. Use separate searches for alternatives. To cover an occupation, pass a four-digit `series`, or a group such as `0800` for a whole field
- Use `text_phrase` with a series or agency to search the announcement itself, up to five combinations and 1,500 open announcements before other filters. For example, `{"agencies":["IN10"],"text_phrase":"housing"}` returns Park Service jobs with an excerpt from each matching section. Read the excerpts for context. A job can mention telework to rule it out
- To find jobs that start at GS-7 or below and can reach GS-11, use `{"grade_max":"7","promotion_min":"11"}`. The job may already offer that grade at hire
- `city` accepts a state and country with or without commas, as in `Portland OR USA`. There is no search by distance
- `sort` is `newest` (default), `closing_soon`, or `salary`; up to 1,000 rows per page (default 25), continued with `cursor`
- IT jobs in Texas at GS-12 and above, for a veteran: `{ "hiring_paths": ["vet"], "series": ["2210"], "states": ["TX"], "grade_min": "12" }`

---

### `usajobs_get_announcement` <sub>tool</sub>

- `id` is a nine-digit control number, an announcement number as printed, or a usajobs.gov job link. `sections` limits the text to parts such as `duties`, `qualifications`, or `how_to_apply`
- Returns pay, dates, every location, who may apply, and the text in Markdown; the official version is at `url`. `agency_clarification` is the agency's own wording on who may apply, often narrower than the groups
- `other_postings` suggests possible postings for different groups when an open job matches another in the saved listing. Check each control number separately
- `text_status` is `complete`, `none_published`, or `unavailable`. An unknown number returns `found: false`, and one shared by several postings adds `candidates` to choose from

---

### `usajobs_search_history` <sub>tool</sub>

- Takes `series`, `agencies`, or both, up to five combinations, or neither for the whole government. A series group such as `0800` needs an agency beside it
- `opened_from` and `opened_to` set the window, by default from January 1 three years back through today. Counts are reliable from March 2017 on
- Narrow with `keywords`, `states`, `city`, `pay_plan`, `grade_min`, `grade_max`, or `statuses` (such as `job-canceled`)
- The first page counts announcements by year and outcome, with median advertised pay by grade and the largest agencies and series. `summary_limit` (up to 1,000) lengthens those lists; rows come up to 1,000 per page (default 25)
- Over 10,000 announcements you get counts only (`status: "too_broad"`). The whole government passes that in one to three weeks
- A large search can take two or three calls: on `history_incomplete`, repeat the same call and it continues
- One announcement can fill many positions or none, and many statuses are never finalized. So hires can't be counted, and canceled counts are a minimum
- Aerospace engineering jobs NASA has announced since 2023: `{ "series": ["0861"], "agencies": ["NASA"], "opened_from": "2023-01-01" }`

---

### `usajobs_list_reference` <sub>tool</sub>

- `topic` is `hiring_paths`, `agencies`, `series`, `pay_plans`, `grades`, `statuses`, or `coverage`, which says how recent the data is
- `filter` takes a code, an acronym, or words from the name, and `parent` lists the agencies of one department, such as `DHS`. For `series`, word filters also check open job titles and return `related_series` when a listing is loaded
- Hiring paths, agencies, series, and pay plans show `open_announcements` when a recent listing is loaded, and `sort: "open_announcements"` puts the largest first. Up to 1,000 per page (default 25), continued with `cursor`

---

### `usajobs_dataframe_describe` <sub>tool</sub>

- `dataset` is the name on the first page of a `usajobs_search_history` result; no tool lists datasets, so keep it
- Each dataset holds every match in four tables: announcements, locations, hiring paths, and series. Returns their columns, types, and row counts
- `expires_at` is six hours after the search; a dataset can go sooner when newer ones need the room

---

### `usajobs_dataframe_query` <sub>tool</sub>

- One DuckDB SELECT in `sql`, up to 10,000 characters. Tables join on `control_number`, and one query can combine several datasets
- Up to 1,000 rows per call (default 25); page with `ORDER BY`, `LIMIT`, and `OFFSET` in the SQL. A query stops after 30 seconds, and a result over 10 MB is refused
- Writes, files, settings, and system catalogs are refused as `sql_not_allowed`

---

### `usajobs_dataframe_drop` <sub>tool</sub>

- Drops all tables of one `dataset`; `dropped: false` when there is none by that name
- Needs `USAJOBS_DATAFRAME_DROP_ENABLED=true`; datasets also expire on their own

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

USAJOBS-specific:

- Reads the keyless USAJOBS archive, which includes jobs closed to the public. The keyed [Search API](https://developer.usajobs.gov/api-reference/get-api-search) returns those only with special authorization
- Openings come from a saved listing, refreshed about every three hours. Over stdio the refresh starts when a search finds the listing older than that
- Agencies, series, and states can be given as codes or names, such as `VA`, `Forest Service`, or `GS-2210`. An unknown or ambiguous value fails with suggestions
- `apply_on_usajobs` reports whether USAJOBS marks online applications as enabled. Follow the agency’s `how_to_apply` instructions, which may direct you to a separate site. The server does not submit applications

Agent-friendly output:

- Provenance: responses carry `source`, the time the data was read (`as_of` or `retrieved_at`), and each announcement's official `url`
- Uncertainty stays visible: fields USAJOBS left out are absent, and `could_not_compare` counts announcements that lack what a filter needs
- Empty searches say which filter or keyword to drop, and point to `city` or `states` when a keyword is a place or to `series` when moving a code there would find more jobs
- Hiring paths are reported as published. No response says whether a person is eligible or qualified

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

No setting is required. On a first run, or when the saved listing of openings is over 36 hours old, the first search starts loading a new one, which takes a minute or more. Until it is in, a search that names a series or an agency is usually answered without it; others can fail as `snapshot_loading`, so repeat the call.

The `.mcpb` bundle for Claude Desktop runs without SQL: the `usajobs_dataframe_*` tools are not listed. For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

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
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. With `none`, any HTTP caller who has a dataset's name can query it. | `none` |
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

Requires [Bun v1.5.0](https://bun.sh/) or higher (or Node.js v24+).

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

The image defaults to HTTP transport on port 3010, stateless session mode, and logs to `/var/log/usajobs-mcp-server`. The volume keeps the saved copy of openings when the container is replaced. Authentication is off by default, so set `MCP_AUTH_MODE` before publishing the port beyond your machine.

To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "-v", "usajobs-cache:/usr/src/app/.cache", "ghcr.io/cyanheads/usajobs-mcp-server:latest"]`. To build locally, `docker build -t usajobs-mcp-server .`; OpenTelemetry peer dependencies are installed by default, and `--build-arg OTEL_ENABLED=false` omits them.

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

USAJOBS data can be reused without prior approval under OPM's [API terms](https://developer.usajobs.gov/guides/terms-of-service). They ask you to name USAJOBS as the source, link the official announcement, give the date the data was retrieved, and say that your product is unofficial.

This is an unofficial service. It is not operated, sponsored, approved, or endorsed by the US Office of Personnel Management (OPM), which runs USAJOBS.
