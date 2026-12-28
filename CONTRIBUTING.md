# Contributing

Leyyo monorepo of NewSQL databases (the leyyo `mon` rules). Every package is a driver of the SQL
base `@leyyo/sql` of leyyo/sql-mono: `@leyyo/newsql-{role}` in `workspaces/{role}`. There is no
base package; the root `workspaces` field lists the drivers. The design and its decisions are in
`docs/design.md`, the later phases in `docs/todo.md` of leyyo/common-mono; `workspaces.md` lists the drivers planned.
The developer tools (version, commit, publish, banner) come from the global leyyo CLI
(`npm i -g @leyyo/cli-runner`); nothing a CI runs needs it.

## Dependencies

- `@leyyo/core` and `@leyyo/sql` come from the registry and are peer dependencies of every
  package, and dev dependencies for its own tests.
- A driver on a protocol a driver of sql-mono already speaks builds on that driver, as a peer
  dependency, and extends its class: `newsql-cockroachdb` and `newsql-yugabytedb` on
  `@leyyo/sql-postgres` (`SqlPostgres`), `newsql-tidb` on `@leyyo/sql-mysql`
  (`SqlMysql`). They install no library of their own.
- A driver with a library of its own installs it alone, loads it when its connection opens
  (`await import(...)`, types with `import type`) and re-exports it only from its `/sdk` entry
  (`spanner` from `@leyyo/newsql-spanner/sdk`), so importing the driver loads no library (`dsr.3.8`).
- Every driver has an on-demand config class (`Newsql{Driver}Config`, `NEWSQL_{DRIVER}_*`, with
  `_EAGER`), read only when a connection is configured with it; the base package reads no
  environment variable, and options given in code read none either. There is no `NEWSQL_EAGER`:
  the connections are in the `sql` area, whose key is `SQL_EAGER` of `@leyyo/sql`.
- There is no `newsql-contracts` and no `newsql-types`.
- Inside this repository packages resolve to their source through the `@leyyo/newsql-mono`
  condition (tsconfig `customConditions`, Vitest `resolve.conditions`), in builds to `dist/`.

## Code

The code rules of leyyo/common-mono's `CONTRIBUTING.md` apply here as they are: English, JSDoc on
every export, `.ts` extensions in relative imports, `import type`, full strictness, no `any`,
standard TC39 decorators, `@leyyo/core` imported first.

- SQL databases are not providers (`prv.6.1`); the drivers follow the leyyo `dsr` rule. The base
  package `@leyyo/newsql` (in `workspaces/base`) has `NewsqlBase<N, O, C>`, the interface every
  driver class implements, and `NewsqlServerConfig`, the fields of a server's config.
- A driver `Newsql{Driver}` (`NewsqlCockroachdb`, ...) has its setup `Newsql{Driver}Setup`, its
  options type, its on-demand config class `Newsql{Driver}Config` (`NEWSQL_{DRIVER}_*`) and its FQN
  `NEWSQL_{DRIVER}_CONFIG`. One that speaks another database's protocol extends that driver of
  sql-mono (`SqlPostgres`, `SqlMysql`) and keeps a `tech` of its own; its config is its own, with
  no aliases and no fallback to `SQL_*`, which name another server (`dsr.5.7`).
- The fields of a config class that say where and as whom a driver connects (host, port,
  database, user, password, TLS; Spanner's project and instance) are `@Sealed()` (`dsr.9.1`):
  they never change while running; only the pool and the timeouts stay open. Each driver's test
  lists its sealed fields.
- A driver maps the errors of its database to the error classes of `@leyyo/sql` in
  `errorClassOf`; one that extends another driver adds its database's own codes and leaves the
  rest to the parent. A transaction the database asks to retry is `SqlDeadlockError`.
- The drivers on the pg or mysql2 pool register their knex type in `src/knex.ts`, the `./knex`
  export (`import '@leyyo/newsql-cockroachdb/knex'`); `@leyyo/sql-knex` is an optional peer.
- Hooks come from `SqlBase` of `@leyyo/sql` (`sqls.hook(...)`, `docs/hooks.md` of
  leyyo/common-mono): a driver adds no code for them; secrets are the `@Secret()` fields of its
  config, which `NewsqlServerConfig` marks.
- Every package registers itself with `packageGuard` in `src/leyyo/guard.ts`, the first import of its
  `index.ts`, with `import.meta.url`, so only the application attaches its connections. A driver
  built on a driver of sql-mono declares the packages its setup extends:
  `buildsOn: ['@leyyo/sql-postgres', '@leyyo/sql']` (TiDB: `@leyyo/sql-mysql`); `@leyyo/sql` is
  there because the setup overrides `attach()`. Each driver's test has a fixture package that is
  refused when it creates or attaches a connection.

## Tests

- Vitest; tests live in each package's `test/` folder as `*.test.ts`, named by their id
  (`[newsql-t12] ...`, numbers from `commands/next-id.cjs` of leyyo/common-mono).
- `describe`/`test` are imported from `vitest` (never `it`); assertions use `node:assert`
  (`import { strict as assert } from 'node:assert'`), and `testMatch` of `@leyyo/core/testing`
  where it has no form (`same`, `like`, `error`, `anyOf`, `text`, `someOf`). Never Vitest's
  `expect`; ESLint asks for `test` and for an assertion in every test.
- Test runs are quiet: console output shows only for failing tests.
- The shared test helpers come from the registry: `guardSuite` of `@leyyo/test/vitest` is every
  package's `guard.test.ts`; `testTool` of `@leyyo/core/testing` gives the config sources, the
  rejection readers, `settle` and the server keys (`envOf`). The attach tests of the drivers keep
  their own `test/fixtures/attacher.ts`: they also check a setup created from another package.
- The migrations of `@leyyo/sql-migrate` run on every driver's server through one check,
  `migrateCheck` of `workspaces/base/test/migrate-check.ts` (a section of each driver's test), given
  the driver's statements; `@leyyo/sql-migrate` and `@leyyo/migrate` are dev dependencies of
  `workspaces/base` for it. Spanner's migrations hold the lock of `@leyyo/lock`, so its check
  attaches `locks.attachMemory()` of `@leyyo/lock` and resets `locks` after each test
  (`@leyyo/lock` and `@leyyo/lock-testing` are dev dependencies of `workspaces/spanner`).
- Every driver runs the shared suite of `@leyyo/sql-testing` (`sqlSuite`; a dev dependency next to Vitest) through its own config
  when its host is set, and skips it otherwise; the memory implementation of SQL (`prv.6.8`) is
  SQLite in memory, in `@leyyo/sql-sqlite`.
  | Variable                                                 | Local value                                              |
  | -------------------------------------------------------- | -------------------------------------------------------- |
  | `NEWSQL_COCKROACHDB_HOST`, `_PORT`, `_DATABASE`, `_USER` | `127.0.0.1`, `56257`, `defaultdb`, `root`                |
  | `NEWSQL_YUGABYTEDB_HOST`, `_PORT`, `_DATABASE`, `_USER`  | `127.0.0.1`, `35433`, `yugabyte`, `yugabyte`             |
  | `NEWSQL_TIDB_HOST`, `_PORT`, `_DATABASE`, `_USER`        | `127.0.0.1`, `34000`, `test`, `root`                     |
  | `SPANNER_EMULATOR_HOST`                                  | `127.0.0.1:39011`; the suite creates `leyyo/suite/suite` |
- A local run, on the containers of the leyyo catalog (`test-containers/README.md` of
  leyyo/docker-compose), whose Env blocks give the variables: `ly-cockroach`, `ly-yugabyte`,
  `ly-tidb` and `ly-spanner-emulator`; start one with
  `docker compose -f ~/projects/leyyo/docker-compose/test-containers/compose.yaml --profile cockroach up -d`.
- CockroachDB on a slow Docker disk may stop with a "disk stall". The Spanner emulator answers a
  failing statement after seconds, so its suite runs with long timeouts.
- A run against the real servers is recorded in `docs/real-runs.json`: every suite gated on a
  server's keys says what it runs against (`vitestKit.useRealRun(...)` of `@leyyo/test/vitest`,
  first in its `describe`). Record with a full run, the server keys set and `LEYYO_REAL_RUNS=1`
  (`LEYYO_REAL_RUNS=1 npm test`), never with a filter (`-t`, one file): the line counts the tests
  that ran. Without the switch nothing is written.

## Before committing

`npm run check` must pass. Packages version on their own: every commit raises the version of each
package it changes and leaves the others as they are. Stage the files (`git add`), then
`leyyo commit "<message>"` raises the build number of the changed packages when needed
(`leyyo bump minor -w <workspace>` and the like for a bigger step). The pre-commit hook
(`leyyo guard`) refuses a commit that leaves a changed package at its version in `HEAD` or moves the
version of a package that did not change.
