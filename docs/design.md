# leyyo/newsql-mono design

Status: first phase written, 2026-11-07. The rules name it in `mon.11.25` (section 6).

## 1. Goal and scope

Drivers for NewSQL databases, distributed SQL databases with transactions, so that an application
takes their connections through DI like any other SQL connection. The scope is that of
leyyo/sql-mono (its `design.md`, section 1): one setup chain, named connections in the lifecycle,
one `execute`, one set of errors, the library's own client (`native`) for the rest.

## 2. The base package, no pool of its own

A NewSQL database is a SQL database. Its connections belong in the pool of `@leyyo/sql`:

- one pool, `sqls`, and one injection, `@InjectSql`, whatever the database;
- `SqlHost` checks their config at bootstrap, opens the eager ones then and leaves the others for
  their first statement, closes them at shutdown and registers their health checks (section 8);
- the shared suite `sqlSuite` of `@leyyo/sql-testing` checks every driver;
- what builds on SQL connections (`@leyyo/sql-knex`, `@leyyo/scheduler-sql`, the SQL drivers of
  other monorepos) works on them without knowing them.
- `@leyyo/sql-migrate` runs their migrations and seeds like those of every SQL connection
  (`leyyo migrate sql --cockroachdb`, `SQL_MIGRATE_ON_START`), with a dialect per database of its
  own (decided 2026-11-20): no `@leyyo/newsql-migrate`, so one history, one lock and one command
  cover a service whose SQL connections mix PostgreSQL and CockroachDB. Spanner has no lock of its
  own, so its migrations hold `migrateLock` of `@leyyo/migrate` in the lock store of `@leyyo/lock`
  the application attaches (2026-12-02; a lease row in `leyyo_migrations_lease` before);
- the hooks of `sqls.hook(...)` (`docs/hooks.md` of leyyo/common-mono) hear them open and close
  like every SQL connection: area `sql`, their own `tech` (`cockroachdb`), the password of their
  config (`NewsqlServerConfig`, `@Secret()`) as a digest. No `newsqls.hook(...)`, no `NewsqlHook`.

So there is no `newsqls` pool. Since 2026-11-08 (the leyyo `dsr` rule)
there is a base package, `@leyyo/newsql` in `workspaces/base`, with what the drivers share:
`NewsqlBase<N, O, C>`, an interface every driver class implements (the drivers extend the classes
of sql-mono, so it cannot be an abstract class), and `NewsqlServerConfig`, the fields of a
server's config.

## 3. Packages

| Folder                   | Package                     | Builds on                                         | `tech`        | Port  |
| ------------------------ | --------------------------- | ------------------------------------------------- | ------------- | ----- |
| `workspaces/base`        | `@leyyo/newsql`             | `@leyyo/sql`                                      | -             | -     |
| `workspaces/cockroachdb` | `@leyyo/newsql-cockroachdb` | `@leyyo/sql-postgres` (`SqlPostgres`)             | `cockroachdb` | 26257 |
| `workspaces/yugabytedb`  | `@leyyo/newsql-yugabytedb`  | `@leyyo/sql-postgres` (`SqlPostgres`)             | `yugabytedb`  | 5433  |
| `workspaces/tidb`        | `@leyyo/newsql-tidb`        | `@leyyo/sql-mysql` (`SqlMysql`)                   | `tidb`        | 4000  |
| `workspaces/spanner`     | `@leyyo/newsql-spanner`     | `@leyyo/sql` (`SqlBase`), `@google-cloud/spanner` | `spanner`     | -     |

- CockroachDB, YugabyteDB and TiDB speak the protocol of PostgreSQL or MySQL. Their drivers extend
  the driver class of sql-mono and take its library through it (a peer dependency), so the process
  keeps one `pg` and one `mysql2`. They add the database's port, its `tech` and its own error
  codes; the setup extends the parent's (`.configure(...)`, `.native(...)`), the config is the
  driver's own (`NEWSQL_{DRIVER}_*`).
- Spanner has a protocol of its own. Its driver extends `SqlBase`, installs
  `@google-cloud/spanner`, loads it when a connection opens and re-exports it only from
  `@leyyo/newsql-spanner/sdk` (section 8).

## 4. Setup

```ts
NewsqlCockroachdb.create().configure(NEWSQL_COCKROACHDB_CONFIG).attach(); // NEWSQL_COCKROACHDB_*
NewsqlYugabytedb.create('ledger').configure({ host, database, user }).native({ ... }).attach();
NewsqlTidb.create('events').configure(NEWSQL_TIDB_CONFIG).attach(); // NEWSQL_TIDB_EVENTS_*
NewsqlSpanner.create('catalog').configure({ projectId, instance, database }).attach();
```

- Each driver has its options type (the parent's for the wire-protocol drivers), its on-demand
  config class `Newsql{Driver}Config` and its FQN. The config of a wire-protocol driver extends
  `NewsqlServerConfig`: no aliases and no fallback to `SQL_POSTGRES_*` or `SQL_MYSQL_*`, which name
  another server (`dsr.5.7`). The password is optional: CockroachDB in insecure mode, YugabyteDB
  and TiDB by default take none.
- The setups of the wire-protocol drivers extend the parent's setup and only narrow the type
  `.attach()` returns. A port given by the options or by `.native(...)` wins over the default.
- Spanner's options (`projectId`, `instance`, `database`, `dialect`, `emulatorHost`,
  `statementTimeoutMs`, `schemaTimeoutMs`, `acquireTimeoutMs`) replace a host, a user and a password; the credentials are the client's.
  `GOOGLE_CLOUD_PROJECT` is the alias of its project.
- Every driver has default time limits (`dsr.10.3`), the ceilings of `SQL_TIMEOUT_DEFAULTS` of
  `@leyyo/sql`, and `0` turns one off: the wire-protocol drivers take connect (10 s), acquire
  (10 s), statement (5 min) and stream idle (60 s) from `NewsqlServerConfig`; Spanner bounds a
  statement, the begin and commit of a transaction and a DML statement's own retries with
  `statementTimeoutMs` (5 min), the wait for a schema change with `schemaTimeoutMs` (30 min) and
  the wait for a session with `acquireTimeoutMs` (15 s). A schema change has a ceiling of its own
  (2026-11-16): a change and its backfill (a new index, a check over a large table) can run far
  longer than a statement, and 5 minutes would cut normal work short.
- A client-side timeout also stops the work on the server (2026-11-16). CockroachDB and
  YugabyteDB get `statementTimeoutMs` at connect as `statement_timeout` (pg's startup parameter),
  so the server cancels a statement itself; nothing else of theirs gives up on the client side.
  Spanner sends the statement timeout as the gRPC deadline of every call (a batch too since this
  date) and cancels a schema change past `schemaTimeoutMs` (`CancelOperation`, bounded by
  `cancelTimeoutMs`, 5 s; a failure is a warning, never the caller's error). TiDB takes
  `KILL QUERY` from `@leyyo/sql-mysql` (`killQuery`, 2.0.3 and later) with its
  `killTimeoutMs` (`NEWSQL_TIDB_KILL_TIMEOUT_MS`); TiDB's global kill (6.1 and later) routes it,
  and `KILL TIDB` is never sent (behind a load balancer it may reach another server).
- `sqls.get(SqlPostgres, name)` finds a CockroachDB or YugabyteDB connection too: they are
  `SqlPostgres`es.

## 5. Statements and errors

- Parameters are written as the protocol writes them: `$1` for CockroachDB and YugabyteDB, `?` or
  `:name` for TiDB, `@name` for Spanner (an object) and `$1` for a PostgreSQL-dialect Spanner
  database (an array, sent as `p1`, `p2`, ...; `dialect: 'postgresql'`, 2026-12-18). The driver
  does not ask the database for its dialect: `getDatabaseDialect` is an admin call the service
  account of an application may not be allowed, so the option says it.
- Spanner: a query runs in a single-use read-only transaction, a DML statement in a read-write
  transaction of its own (begun explicitly, so a failed statement is rolled back and its locks are
  released at once), a schema change through `updateSchema`.
- Spanner's own writes and reads (2026-12-18), methods of `NewsqlSpanner` beside the `SqlBase`
  ones: `updatePartitioned` (partitioned DML), `mutate` (mutations in one read-write transaction),
  `readStale` (a single-use read at a staleness) and `readSnapshot` (several reads at one
  timestamp; `maxStalenessMs` and `minReadTimestamp` are refused there, as Spanner takes them for a
  single read only). They open the connection on first use and map errors like `execute`, but the
  statement hooks and the statement log of `@leyyo/sql` see only `execute`, `stream` and `batch`.
  `updatePartitioned` and `mutate` run outside every transaction, so inside one of this connection
  they are refused (`leyyo.sql.unsupported-transaction`) instead of silently leaving it.
- The emulator of one connection (`emulatorHost`, 2026-12-18) sets the client options the library
  sets for `SPANNER_EMULATOR_HOST` (host, port, insecure credentials of `@grpc/grpc-js`, the copy
  the library uses, loaded only then). The variable still wins when it is set: the library reads it
  in its constructor for every client.
- The constraint of a taken unique value (2026-12-18, newsql-106): CockroachDB names only the
  constraint; YugabyteDB sends no `constraint`, `table` or `detail` field at all, so its driver
  reads the constraint from the message (`violates unique constraint "x"`) and the fields come
  from `.uniques(...)`. Looking the table and columns up in the catalog on every clash was left
  out: a second query on the error path, which may run in an aborted transaction.
- Integers of CockroachDB (2026-12-23, newsql-148; taken by Claude): its `INT` is `INT8` (64-bit,
  `default_int_size`), which pg gives as a string, where PostgreSQL's and YugabyteDB's `INT` is
  32-bit and a number. The driver sets no type parser: rows come back as the library gives them
  (the rule of `@leyyo/sql`), and a parser that turned an `INT8` into a number would lose digits
  beyond 2^53. The knex test (`newsql-t145`) had assumed a number for an `INT` column; it declares
  `INT4` now, and `newsql-t149` states the contract on the server.
- A transaction the database asks to retry is `SqlDeadlockError` (409, "retrying may help"):
  CockroachDB `40001`, YugabyteDB `40001` and its `XX000` DocDB conflicts, TiDB 9007, 8022, 8002,
  8027, 8028, Spanner `ABORTED`. A node, tablet, PD or TiKV that cannot answer is
  `SqlUnavailableError`; a statement that ran out of time is `SqlTimeoutError` and a quota
  `NewsqlQuotaError`, which leave the connection up (section 7).
- The retry itself belongs to `transaction` of `@leyyo/sql`: once by default, like every SQL driver;
  `retries` of its options runs the work again, which must then be idempotent (a retry repeats its
  side effects). An outcome that is not known (an expired transaction, an ambiguous commit) is never
  `SqlDeadlockError`.
- The client of an open transaction (`activeNative()` of `@leyyo/sql`, 2026-12-20, sql-418): the
  drivers on pg and mysql2 inherit it (`PoolClient`, `PoolConnection`; TiDB's `begin` only narrows
  the isolation and hands the parent's on). Spanner's `begin` returns the library's `Transaction`,
  and the strong `Snapshot` for a read-only one: both run statements of the library inside what
  the driver began, so no driver of this repository answers `leyyo.sql.no-transaction-native`.
- Knex: `import '@leyyo/newsql-cockroachdb/knex'` (and `-yugabytedb`, `-tidb`) registers the type in
  `sqlKnexTypes` of `@leyyo/sql-knex` (4.1.12 and later): `cockroachdb` on knex's `cockroachdb`
  client, `yugabytedb` on `pg`, `tidb` on `mysql2`, each on the connection's own pool.
  `@leyyo/sql-knex` is an optional peer. Spanner has no knex client.

## 6. Area, provider and rules

Decided with leyyo/common-mono on 2026-11-07: no area and no provider kind (`prv.6.1`: databases
are not providers). The leyyo rules describe newsql-mono in `mon.11.25`: no base package and no
pool of its own, every driver a driver of `@leyyo/sql`, and a driver on a protocol a driver of
sql-mono already speaks extends that driver as a peer dependency. Since 2026-11-08 the drivers
follow the leyyo `dsr` rule: the base package `@leyyo/newsql`, the names `Newsql{Driver}`,
`.configure(...)` and `.native(...)`, on-demand configs `NEWSQL_{DRIVER}_*`.

## 7. Which errors take a connection down

Decided by the user on 2026-11-15, for every data source of leyyo. `connections` of `@leyyo/core`
marks an optional connection down for every `ServiceUnavailableError` it is told of, and fails every
statement at once until a background probe opens it again (1 s to 30 s apart). So only a database
that cannot be reached is `SqlUnavailableError` (503); a busy moment never takes it down:

- A statement that ran out of time is `SqlTimeoutError` (504): Spanner `DEADLINE_EXCEEDED` and
  `CANCELLED`, a schema change that runs past `schemaTimeoutMs` (op `schema-change`), a
  YugabyteDB DocDB error that says "timed out", a TiKV timeout of TiDB (9002, 9004).
- Throttling or a quota is 429, `SqlQuotaError` of `@leyyo/sql` (2.0.2 and later). The base
  defines `NewsqlQuotaError extends SqlQuotaError` (2026-11-16; before, it extended
  `TooManyRequestsError` while `@leyyo/sql` had no quota class): `NewsqlSpanner.mapError` gives it
  for `RESOURCE_EXHAUSTED` and `NewsqlTidb.mapError` for a busy TiKV (9003) before the mapping of
  `@leyyo/sql`. A caller that catches `SqlQuotaError` gets them too; the name and the 429 stay.
- The wire-protocol drivers inherit the quota mapping of their parent: CockroachDB and YugabyteDB
  give `SqlQuotaError` for SQLSTATE class `53` (too many connections, out of memory, disk full),
  which `@leyyo/sql-postgres` mapped to `SqlUnavailableError` (503) before 2.0.1, TiDB for MySQL's
  `1040`, `1203` and `1226` (`@leyyo/sql-mysql` 2.0.2). None of them takes the connection down.
- The error classes of the base live in `src/errors/` (`newsql-quota.error.ts`), like those of
  `@leyyo/sql`; the package exports them from its root only.
- Spanner `UNAVAILABLE`, a YugabyteDB tablet without a leader or a DocDB network error stay
  `SqlUnavailableError`.

## Range checks of the settings (2026-11-16)

Every time setting (`*Ms`, also in `pool`) is a whole number of milliseconds from 0 (no limit) to
2147483647, the longest timer of Node.js; sizes (`*Bytes`) and `pool.min` / `pool.max` are whole
numbers from 0, `min` at most `max`. `sqlLimits` of `@leyyo/sql` (2.0.4 and later) checks them:
options in code at `.attach()` (the constructor of `SqlBase`), a config section at its load (the
`validate` of each driver's config), with `leyyo.sql.invalid-options`. The copy `newsqlLimits`
that stood here until that release was installed is gone.

## 8. When a connection opens (2026-11-27, broker-308)

- The NewSQL connections follow section 15 of the design of leyyo/sql-mono, as every SQL
  connection: `SqlHost` reads and checks the config of every connection at bootstrap, opens the
  eager ones then, and leaves any other idle until its first `execute`, `transaction`, `stream` or
  `batch`; concurrent first statements share one open. The health check of an idle connection is
  `UP` without a ping.
- Which connection is eager: `SQL_EAGER` of `@leyyo/sql` wins; else the connection's own `eager`
  (option, or `NEWSQL_{DRIVER}_EAGER`, `NEWSQL_{DRIVER}_{NAME}_EAGER` for a named one, a field of
  `NewsqlServerConfig` and of `NewsqlSpannerConfig`); else off. There is no `NEWSQL_EAGER`: the
  connections are in the `sql` area, whose key is `SQL_EAGER`, and a second area key would only
  repeat it.
- CockroachDB, YugabyteDB and TiDB open through their parent driver, which loads `pg` or `mysql2`
  when the connection opens. Spanner loads `@google-cloud/spanner` in its own `open` with
  `await import(...)` (types with `import type`) and re-exports it only from
  `@leyyo/newsql-spanner/sdk`; the main entry no longer exports `spanner` (breaking). A process
  whose connection never opens never loads the library.
- `.attach()` is optional (`dsr.4.5`, newsql-107): `SqlHost` attaches every setup left without it
  at bootstrap, before it reads the configs and opens the eager ones, so both forms open alike. A
  setup left without `.attach()` touches no library and no credential before its first statement,
  and `SQL_EAGER` or its own `NEWSQL_{DRIVER}_{NAME}_EAGER` opens it at bootstrap like an attached
  one. Nothing else attaches it: where `SqlHost` does not run, the setup is never built.
