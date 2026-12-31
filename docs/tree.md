# usajobs-mcp-server - Directory Structure

Generated on: 2026-12-31 04:47:07

```text
usajobs-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   └── template.md
├── docs/
│   └── design.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── release-github.ts
│   └── tree.ts
├── skills/
│   └── usajobs-guide/
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── mcp-server/
│   │   ├── tools/
│   │   │   ├── definitions/
│   │   │   │   ├── dataframe-describe.tool.ts
│   │   │   │   ├── dataframe-drop.tool.ts
│   │   │   │   ├── dataframe-query.tool.ts
│   │   │   │   ├── get-announcement.tool.ts
│   │   │   │   ├── index.ts
│   │   │   │   ├── list-reference.tool.ts
│   │   │   │   ├── search-history.tool.ts
│   │   │   │   └── search-openings.tool.ts
│   │   │   └── shared/
│   │   │       ├── announcement-row.ts
│   │   │       ├── attribution.ts
│   │   │       ├── cursor.ts
│   │   │       ├── filter-codes.ts
│   │   │       ├── filter-fields.ts
│   │   │       ├── input-edges.ts
│   │   │       ├── markdown-table.ts
│   │   │       ├── page-limit.ts
│   │   │       └── sql-table.ts
│   │   └── server-instructions.ts
│   ├── services/
│   │   ├── announcements/
│   │   │   ├── announcement-lookup.ts
│   │   │   ├── announcement-text.ts
│   │   │   ├── announcement.ts
│   │   │   ├── blank-text.ts
│   │   │   ├── city-notices.ts
│   │   │   ├── filter-outcome.ts
│   │   │   ├── filter-rows.ts
│   │   │   ├── filters.ts
│   │   │   ├── grades.ts
│   │   │   ├── html-to-markdown.ts
│   │   │   ├── keyword-advice.ts
│   │   │   ├── keyword-terms.ts
│   │   │   ├── misread-text.ts
│   │   │   ├── place-filter.ts
│   │   │   ├── rank.ts
│   │   │   ├── row-order.ts
│   │   │   └── word-match.ts
│   │   ├── canvas-bridge/
│   │   │   ├── canvas-bridge.ts
│   │   │   ├── dataset-name.ts
│   │   │   ├── dataset-store.ts
│   │   │   ├── dataset-tables.ts
│   │   │   ├── result-size.ts
│   │   │   ├── sql-errors.ts
│   │   │   ├── sql-guard.ts
│   │   │   ├── sql-query.ts
│   │   │   └── sql-text.ts
│   │   ├── history/
│   │   │   ├── history-notices.ts
│   │   │   ├── history-plan.ts
│   │   │   ├── history-summary.ts
│   │   │   └── search-history.ts
│   │   ├── openings/
│   │   │   ├── listing.ts
│   │   │   ├── openings-load.ts
│   │   │   ├── openings-snapshot.ts
│   │   │   ├── openings-source.ts
│   │   │   ├── other-postings.ts
│   │   │   ├── search-notices.ts
│   │   │   ├── search-openings.ts
│   │   │   ├── snapshot-file.ts
│   │   │   ├── text-phrase.ts
│   │   │   └── text-store.ts
│   │   ├── reference/
│   │   │   ├── agency-acronyms.ts
│   │   │   ├── code-lists.ts
│   │   │   ├── code-names.ts
│   │   │   ├── gs-grades.ts
│   │   │   ├── hiring-paths.ts
│   │   │   ├── name-index.ts
│   │   │   ├── reference-topics.ts
│   │   │   ├── resolve.ts
│   │   │   ├── series-codes.ts
│   │   │   ├── statuses.ts
│   │   │   └── us-states.ts
│   │   ├── usajobs/
│   │   │   ├── deadline.ts
│   │   │   ├── eastern-date.ts
│   │   │   ├── raw-schemas.ts
│   │   │   ├── upstream-errors.ts
│   │   │   └── usajobs-client.ts
│   │   ├── windows/
│   │   │   ├── page-progress.ts
│   │   │   ├── scope-pairs.ts
│   │   │   ├── window-cache.ts
│   │   │   ├── window-reader.ts
│   │   │   └── window-store.ts
│   │   └── message-of.ts
│   └── index.ts
├── tests/
│   ├── config/
│   │   ├── canvas-gates.test.ts
│   │   └── server-config.test.ts
│   ├── fuzz/
│   │   └── window-store.fuzz.test.ts
│   ├── helpers/
│   │   ├── announcement-markdown.ts
│   │   ├── announcement-texts.ts
│   │   ├── announcements.ts
│   │   ├── archive.ts
│   │   ├── canvas.ts
│   │   ├── clock.ts
│   │   ├── filter-codes.ts
│   │   ├── markdown-table.ts
│   │   ├── openings.ts
│   │   ├── services.ts
│   │   ├── tool-result.ts
│   │   ├── upstream.ts
│   │   ├── usajobs-records.ts
│   │   └── windows.ts
│   ├── integration/
│   │   ├── canvas-engine.int.test.ts
│   │   ├── history-dataset.int.test.ts
│   │   ├── result-size.int.test.ts
│   │   ├── snapshot-size.int.test.ts
│   │   ├── staged-history.int.test.ts
│   │   └── window-room.int.test.ts
│   ├── services/
│   │   ├── announcements/
│   │   │   ├── announcement-lookup.test.ts
│   │   │   ├── announcement-text.test.ts
│   │   │   ├── announcement.test.ts
│   │   │   ├── city-notices.test.ts
│   │   │   ├── filter-rows.test.ts
│   │   │   ├── filters.test.ts
│   │   │   ├── grades.test.ts
│   │   │   ├── html-to-markdown.test.ts
│   │   │   ├── keyword-advice.test.ts
│   │   │   ├── misread-text.test.ts
│   │   │   ├── place-filter.test.ts
│   │   │   ├── row-order.test.ts
│   │   │   └── word-match.test.ts
│   │   ├── canvas-bridge/
│   │   │   ├── dataset-tables.test.ts
│   │   │   ├── datasets.test.ts
│   │   │   ├── isolation.test.ts
│   │   │   ├── sql-guard.test.ts
│   │   │   └── sql-query.test.ts
│   │   ├── history/
│   │   │   ├── history-plan.test.ts
│   │   │   ├── history-summary.test.ts
│   │   │   └── search-history.test.ts
│   │   ├── openings/
│   │   │   ├── listing.test.ts
│   │   │   ├── opening-advice.test.ts
│   │   │   ├── openings-copy.test.ts
│   │   │   ├── openings-load.test.ts
│   │   │   ├── openings-snapshot.test.ts
│   │   │   ├── openings-source.test.ts
│   │   │   ├── search-openings.test.ts
│   │   │   ├── snapshot-file.test.ts
│   │   │   ├── text-phrase.test.ts
│   │   │   └── text-store.test.ts
│   │   ├── reference/
│   │   │   ├── code-lists.test.ts
│   │   │   ├── hiring-paths.test.ts
│   │   │   ├── resolve.test.ts
│   │   │   └── statuses.test.ts
│   │   ├── usajobs/
│   │   │   ├── deadline.test.ts
│   │   │   ├── eastern-date.test.ts
│   │   │   ├── raw-schemas.test.ts
│   │   │   ├── upstream-errors.test.ts
│   │   │   ├── usajobs-client-callers.test.ts
│   │   │   ├── usajobs-client-pacing.test.ts
│   │   │   └── usajobs-client.test.ts
│   │   └── windows/
│   │       ├── page-progress.test.ts
│   │       ├── scope-pairs.test.ts
│   │       ├── window-store-callers.test.ts
│   │       ├── window-store-failures.test.ts
│   │       ├── window-store-keeping.test.ts
│   │       └── window-store.test.ts
│   └── tools/
│       ├── shared/
│       │   ├── announcement-row.test.ts
│       │   ├── attribution.test.ts
│       │   ├── cursor.test.ts
│       │   ├── filter-codes.test.ts
│       │   ├── filter-fields.test.ts
│       │   ├── input-edges.test.ts
│       │   ├── markdown-table.test.ts
│       │   └── page-limit.test.ts
│       ├── agency-acronyms.test.ts
│       ├── dataframe-describe.tool.test.ts
│       ├── dataframe-drop.tool.test.ts
│       ├── dataframe-query.tool.test.ts
│       ├── definitions.test.ts
│       ├── get-announcement-failures.test.ts
│       ├── get-announcement.tool.test.ts
│       ├── keyword-search.test.ts
│       ├── list-reference.tool.test.ts
│       ├── no-sql-engine.test.ts
│       ├── opening-filters.test.ts
│       ├── place-and-department.test.ts
│       ├── search-history-reading.test.ts
│       ├── search-history.tool.test.ts
│       ├── search-openings-live.test.ts
│       ├── search-openings-phrase.test.ts
│       ├── search-openings.tool.test.ts
│       └── server-instructions.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
