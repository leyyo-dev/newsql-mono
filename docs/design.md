# leyyo/newsql-mono design

Status: first phase written, 2026-11-07. The rules name it in `mon.11.25` (section 6).

## 1. Goal and scope

Drivers for NewSQL databases, distributed SQL databases with transactions, so that an application
takes their connections through DI like any other SQL connection. The scope is that of
leyyo/sql-mono (its `design.md`, section 1): one setup chain, named connections in the lifecycle,
one `execute`, one set of errors, the library's own client (`native`) for the rest.

## 2. No base package

A NewSQL database is a SQL database. Its connections belong in the pool of `@leyyo/sql`:

- one pool, `sqls`, and one injection, `@InjectSql`, whatever the database;
- `SqlHost` opens and closes them and registers their health checks;
- the shared suite `sqlSuite` of `@leyyo/sql/testing` checks every driver;
- what builds on SQL connections (`@leyyo/sql-knex`, `@leyyo/scheduler-sql`, the SQL drivers of
  other monorepos) works on them without knowing them.

A base package of its own (`@leyyo/newsql`, `newsqls.get`) would split the SQL connections into
two pools and give these packages nothing they need. So every workspace here is a driver of
`@leyyo/sql`, as `@leyyo/sql-{role}` is in sql-mono.

## 3. Packages

| Folder                   | Package                     | Builds on                                             | `tech`        | Port  |
| ------------------------ | --------------------------- | ----------------------------------------------------- | ------------- | ----- |
| `workspaces/cockroachdb` | `@leyyo/newsql-cockroachdb` | `@leyyo/sql-postgres` (`PostgresDatabase`)            | `cockroachdb` | 26257 |
| `workspaces/yugabytedb`  | `@leyyo/newsql-yugabytedb`  | `@leyyo/sql-postgres` (`PostgresDatabase`)            | `yugabytedb`  | 5433  |
| `workspaces/tidb`        | `@leyyo/newsql-tidb`        | `@leyyo/sql-mysql` (`MysqlDatabase`)                  | `tidb`        | 4000  |
| `workspaces/spanner`     | `@leyyo/newsql-spanner`     | `@leyyo/sql` (`SqlDatabase`), `@google-cloud/spanner` | `spanner`     | -     |

- CockroachDB, YugabyteDB and TiDB speak the protocol of PostgreSQL or MySQL. Their drivers extend
  the driver class of sql-mono and take its library through it (a peer dependency), so the process
  keeps one `pg` and one `mysql2`. They add the database's port, its `tech` and its own error
  codes; the setup is the parent's (`.sql(...)` and `.pg(...)` or `.mysql(...)`).
- Spanner has a protocol of its own. Its driver extends `SqlDatabase`, installs
  `@google-cloud/spanner` and re-exports it.

## 4. Setup

```ts
CockroachDatabase.create('orders').sql({ host, database, user, password }).attach();
YugabyteDatabase.create('ledger').sql({ host, database, user, password }).pg({ ... }).attach();
TidbDatabase.create('events').sql({ host, database, user, password }).mysql({ ... }).attach();
SpannerDatabase.create('catalog').sql({ projectId, instance, database }).spanner({ ... }).attach();
```

- The setups of the wire-protocol drivers extend the parent's setup and only narrow the type
  `.attach()` returns. A port given by `.sql(...)` or by the driver method wins over the default.
- Spanner's `.sql(...)` takes `SpannerSqlOptions` (`projectId`, `instance`, `database`,
  `statementTimeoutMs`) instead of `SqlServerOptions`: there is no host, user or password; the
  credentials are the client's.
- `sqls.get(PostgresDatabase, name)` finds a CockroachDB or YugabyteDB connection too: they are
  `PostgresDatabase`s.

## 5. Statements and errors

- Parameters are written as the protocol writes them: `$1` for CockroachDB and YugabyteDB, `?` or
  `:name` for TiDB, `@name` for Spanner (an object).
- Spanner: a query runs in a single-use read-only transaction, a DML statement in a read-write
  transaction of its own (begun explicitly, so a failed statement is rolled back and its locks are
  released at once), a schema change through `updateSchema`.
- A transaction the database asks to retry is `SqlDeadlockError` (409, "retrying may help"):
  CockroachDB `40001`, YugabyteDB `40001` and its `XX000` DocDB conflicts, TiDB 9007, 8022, 8002,
  8027, 8028, Spanner `ABORTED`. A node, tablet, PD or TiKV that cannot answer is
  `SqlUnavailableError`.
- The retry itself belongs to transactions, which `@leyyo/sql` does not have yet (its `todo.md`).
- `@leyyo/sql-knex` (4.1.10 and later) knows these drivers by their `tech`: `cockroachdb` on knex's
  `cockroachdb` client, `yugabytedb` on `pg`, `tidb` on `mysql2`, each on the connection's own pool.
  Spanner has no knex client.

## 6. Area, provider and rules

Decided with leyyo/common-mono on 2026-11-07: no area and no provider kind (`prv.6.1`: databases
are not providers). The leyyo rules describe newsql-mono in `mon.11.25`: no base package and no
pool of its own, every package a driver of `@leyyo/sql`, and a driver on a protocol a driver of
sql-mono already speaks extends that driver as a peer dependency.
