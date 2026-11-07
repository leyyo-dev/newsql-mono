# Contributing

Leyyo monorepo of NewSQL databases (the leyyo `mon` rules). Every package is a driver of the SQL
base `@leyyo/sql` of leyyo/sql-mono: `@leyyo/newsql-{role}` in `workspaces/{role}`. There is no
base package; the root `workspaces` field lists the drivers. The design and its decisions are in
`docs/design.md`, the later phases in `docs/todo.md`; `workspaces.md` lists the drivers planned.
The developer tools (version, commit, publish, banner) come from the global leyyo CLI
(`npm i -g @leyyo/cli-runner`); nothing a CI runs needs it.

## Dependencies

- `@leyyo/core` and `@leyyo/sql` come from the registry and are peer dependencies of every
  package, and dev dependencies for its own tests.
- A driver on a protocol a driver of sql-mono already speaks builds on that driver, as a peer
  dependency, and extends its class: `newsql-cockroachdb` and `newsql-yugabytedb` on
  `@leyyo/sql-postgres` (`PostgresDatabase`), `newsql-tidb` on `@leyyo/sql-mysql`
  (`MysqlDatabase`). They install no library of their own.
- A driver with a library of its own installs it alone and re-exports it (`spanner` from
  `@leyyo/newsql-spanner`).
- No package reads environment variables; the application passes the options.
- There is no `newsql-contracts` and no `newsql-types`.
- Inside this repository packages resolve to their source through the `@leyyo/newsql-mono`
  condition (tsconfig `customConditions`, Vitest `resolve.conditions`), in builds to `dist/`.

## Code

The code rules of leyyo/common-mono's `CONTRIBUTING.md` apply here as they are: English, JSDoc on
every export, `.ts` extensions in relative imports, `import type`, full strictness, no `any`,
standard TC39 decorators, `@leyyo/core` imported first.

- SQL databases are not providers (`prv.6.1`). A driver extends `SqlDatabase` (or a driver class
  of sql-mono), its setup `SqlSetup` (or that driver's setup); `.attach()` adds the connection to
  the pool of `@leyyo/sql`.
- A driver has a `tech` of its own (`cockroachdb`, `yugabytedb`, `tidb`, `spanner`), also when it
  extends another driver's class.
- A driver maps the errors of its database to the error classes of `@leyyo/sql` in
  `errorClassOf`; one that extends another driver adds its database's own codes and leaves the
  rest to the parent. A transaction the database asks to retry is `SqlDeadlockError`.
- Every package registers itself with `packageGuard` in `src/guard.ts`, the first import of its
  `index.ts`.

## Tests

- Vitest; tests live in each package's `test/` folder as `*.test.ts`, with hierarchical ids.
- Test runs are quiet: console output shows only for failing tests.
- Every driver runs the shared suite of `@leyyo/sql/testing` (`sqlSuite`) when its address is set
  and skips it otherwise; the memory implementation of SQL (`prv.6.8`) is SQLite in memory, in
  `@leyyo/sql-sqlite`.
  | Variable                | Value                                                              |
  | ----------------------- | ------------------------------------------------------------------ |
  | `COCKROACH_URL`         | `postgres://user:password@host:26257/database`                     |
  | `YUGABYTE_URL`          | `postgres://user:password@host:5433/database`                      |
  | `TIDB_URL`              | `mysql://user:password@host:4000/database`                         |
  | `SPANNER_EMULATOR_HOST` | `host:port` of the emulator; the suite creates `leyyo/suite/suite` |
- A local run, in throwaway containers:
  `docker run -d --rm -p 36257:26257 cockroachdb/cockroach:latest start-single-node --insecure --store=type=mem,size=1GiB`,
  `docker run -d --rm -p 35433:5433 yugabytedb/yugabyte:latest bin/yugabyted start --background=false`,
  `docker run -d --rm -p 34000:4000 pingcap/tidb:latest` and
  `docker run -d --rm -p 39010:9010 gcr.io/cloud-spanner-emulator/emulator:latest`, then
  `COCKROACH_URL=postgres://root:@localhost:36257/defaultdb YUGABYTE_URL=postgres://yugabyte:yugabyte@localhost:35433/yugabyte TIDB_URL=mysql://root:@localhost:34000/test SPANNER_EMULATOR_HOST=localhost:39010 npm test`.
- CockroachDB keeps its store in memory in the container: on a slow Docker disk it stops with a
  "disk stall". The Spanner emulator answers a failing statement after seconds, so its suite runs
  with long timeouts.

## Before committing

`npm run check` must pass. Every commit raises the version, the same in every workspace:
`leyyo commit "<message>"` raises the build number when needed. The pre-commit hook
(`leyyo guard`) refuses a commit whose version is not greater than the one in `HEAD`.
