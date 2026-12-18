# Use cases

The reasons behind the features of leyyo/newsql-mono, written down so the examples, the tutorials
and the getting-started guide (Phase 6 of `todo.md` in leyyo/common-mono) can tell the story behind
each API. One section per feature: the situation a team meets, what a NestJS team does about it
today, what Leyyo offers, and what it brings. The design is in `design.md`.

The drivers have run only against local containers (CockroachDB, YugabyteDB, TiDB) and the Spanner
emulator; running them on real clusters waits for accounts (todo [5]).

## A distributed SQL database is just another SQL connection (2026-11-07)

**Situation.** A team moves its ledger from PostgreSQL to CockroachDB, or adds TiDB for events.
The code that runs statements, the query builder, the scheduler's SQL store and the health checks
should not change.

**In NestJS.** TypeORM has a `cockroachdb` driver type and Prisma a `cockroachdb` provider; TiDB and
YugabyteDB run through the MySQL and PostgreSQL drivers with their quirks left to the team; Spanner
has community TypeORM drivers or the Google client by hand.

**What Leyyo offers.** CockroachDB, YugabyteDB and TiDB drivers extend the PostgreSQL and MySQL
drivers of leyyo/sql-mono and reuse their library; Spanner extends `SqlBase` on
`@google-cloud/spanner`. All of them live in the one pool `sqls`, are injected with `@InjectSql`,
and register themselves as knex types.

```ts
NewsqlCockroachdb.create().configure(NEWSQL_COCKROACHDB_CONFIG).attach(); // NEWSQL_COCKROACHDB_*
NewsqlSpanner.create('catalog').configure({ projectId, instance, database }).attach();

@Injectable()
class LedgerService {
  @InjectSql()
  accessor db!: SqlBase; // CockroachDB here, PostgreSQL elsewhere
}
```

**What it brings.**

- Everything built on SQL connections (`@leyyo/sql-knex`, `@leyyo/scheduler-sql`, the entity SQL
  adapters, the hooks of `sqls.hook`) works on them without knowing them.
- One `pg` and one `mysql2` per process: the wire-protocol drivers take the library through their
  parent.
- `sqls.get(SqlPostgres, name)` finds a CockroachDB or YugabyteDB connection too.

**newsql-u8**

## Conflicts that ask for a retry, and outcomes that must not be retried (2026-11-07)

**Situation.** Distributed databases abort transactions that conflict and ask the client to retry
(CockroachDB `40001`, TiDB 9007, Spanner `ABORTED`). An ambiguous commit is different: retrying it
may write twice.

**In NestJS.** The codes reach the application as the library gives them; a retry loop for
CockroachDB is a known snippet each team copies.

**What Leyyo offers.** Every retry request is `SqlDeadlockError` (409); `transaction` of
`@leyyo/sql` runs the whole work again with `retries`. An unknown outcome is never
`SqlDeadlockError`.

```ts
await db.transaction(
  async (tx) => {
    /* idempotent work */
  },
  { retries: 5 },
);
```

**What it brings.**

- One class and one option for the retry on four databases, and on PostgreSQL and MySQL too.
- A caller that retries on `SqlDeadlockError` never repeats an ambiguous commit.

**Why it is shaped this way.** The retry runs the work again, so the work must do no more than its
statements; the default is no retry. CockroachDB's `40003` (statement completion unknown) is still a
plain `SqlUnavailableError`; marking it ambiguous, so that a caller retrying a 503 does not write
twice, is planned (todo [7]).

**newsql-u9**

## A busy cluster is not a down cluster (2026-11-15)

**Situation.** A connection marked down fails every statement until a probe opens it again. If a
throttled request or one slow statement marks it down, a short load spike becomes an outage.

**In NestJS.** Health indicators ping the database; what counts as "down" for the application's
own calls is not defined.

**What Leyyo offers.** Only a database that cannot be reached is `SqlUnavailableError` (503).
A statement out of time is `SqlTimeoutError` (504: Spanner `DEADLINE_EXCEEDED`, TiKV timeouts); a
quota or throttle is `NewsqlQuotaError`, a `SqlQuotaError` (429: Spanner `RESOURCE_EXHAUSTED`, a
busy TiKV, SQLSTATE class `53`). Neither takes the connection down.

**What it brings.**

- Load spikes slow callers down without cutting them off.
- A caller that catches `SqlQuotaError` handles throttling on every SQL database the same way.

**newsql-u10**

## Timeouts that stop the work on the server, schema changes included (2026-11-16)

**Situation.** A client gives up on a slow statement, but the cluster keeps running it. On Spanner a
schema change with a backfill can run for many minutes, longer than any statement limit.

**In NestJS.** The library defaults; nobody cancels the server side.

**What Leyyo offers.** CockroachDB and YugabyteDB get `statement_timeout` at connect; TiDB uses
`KILL QUERY` through `@leyyo/sql-mysql`; Spanner sends the timeout as the gRPC deadline and cancels
a schema change past `schemaTimeoutMs` (30 min by default), apart from `statementTimeoutMs` (5 min).

**What it brings.**

- A caller's timeout frees the cluster too.
- Schema changes get a ceiling that fits them, never cut short by the statement limit.

**newsql-u11**

## Migrations of a distributed SQL database, one pod at a time (2026-11-20)

**Situation.** Velo's order service moves its ledger to CockroachDB and its catalog to Spanner,
next to a PostgreSQL connection it keeps. Each deploy brings new tables and indexes, and three
pods start at once.

**In NestJS.** TypeORM's migrations run on CockroachDB with their own history table but no lock,
so two pods may run the same step; Spanner has no TypeORM migrations, and teams run `gcloud
spanner databases ddl update` from CI.

**What Leyyo offers.** The NewSQL connections are SQL connections of `@leyyo/sql`, so
`@leyyo/sql-migrate` runs their files (`migrations/cockroachdb/ledger/V001__accounts.sql`) and
steps in code with those of PostgreSQL, under one command (`leyyo migrate sql`). Each database
gets its own lock: an advisory lock on CockroachDB and YugabyteDB, `GET_LOCK` on TiDB, and on
Spanner, whose transactions cannot stay open while schema changes run, the lock of `@leyyo/lock`
in the lock store the service attaches (`LockRecords.create().configure({ store: 'main' }).attach()`).

```ts
migrations.define({ connection: 'ledger', version: 3, name: 'fill-balances', up: fill });
// leyyo migrate sql --cockroachdb ledger   or   SQL_MIGRATE_ON_START=true
```

**What it brings.**

- One history and one command for every SQL connection, distributed or not.
- No pod runs a step twice, also on Spanner, which has no lock.

**Why it is shaped this way.** A package of its own would repeat the engine's selection and the
SQL area's files for databases that already sit in the SQL pool; a dialect per database is what
actually differs.

**newsql-u12**

## A NewSQL connection that opens on its first statement (2026-11-27)

**Situation.** A service keeps its orders in CockroachDB and a product catalog in Spanner that
only a few admin endpoints read. Its pods start often; opening both at every start means loading
`@google-cloud/spanner`, making the client and running `SELECT 1` against the Spanner instance,
though most pods never touch the catalog before they are replaced.

**In NestJS.** `TypeOrmModule` initializes its `DataSource` when the module starts unless
`manualInitialization` is set; the Spanner client is made wherever the code makes it, and the
library is imported with its module either way.

**What Leyyo offers.** A NewSQL connection opens on its first `execute`, `transaction`, `stream`
or `batch`, like every SQL connection; its config is still read and checked at start. Spanner's
driver loads `@google-cloud/spanner` only when the connection opens and keeps it out of its main
entry (`@leyyo/newsql-spanner/sdk`). `.configure({ eager: true })`, `NEWSQL_SPANNER_EAGER` or
`SQL_EAGER`, the key of the whole `sql` area, opens it at bootstrap again. `.attach()` may be left
out: `SqlHost` attaches the setup at start and it stays closed the same way.

```ts
NewsqlCockroachdb.create().configure(NEWSQL_COCKROACHDB_CONFIG).attach(); // NEWSQL_COCKROACHDB_EAGER=true to open it at start
NewsqlSpanner.create('catalog').configure(NEWSQL_SPANNER_CONFIG).attach(); // opened by its first statement
```

**What it brings.**

- A pod that never reads the catalog never loads the Spanner library nor connects; the start is
  shorter.
- The health check is `UP` without a ping until the connection opens.
- Concurrent first statements share one open.
- The cost moves to the first statement: it pays the connect and the load, and a wrong credential
  shows there, not at start. `SQL_EAGER=true` brings the start-time check back for every SQL
  connection, NewSQL ones too, without a code change.

**newsql-u112** newsql-t108, newsql-t109, newsql-t110, newsql-t111, newsql-t113, newsql-t114

## Spanner's other dialect and features (planned, todo [4])

Spanner's PostgreSQL dialect (`$1` parameters), the emulator without the environment variable,
partitioned DML, mutations and stale reads are planned; until then they go through `native`, the
`@google-cloud/spanner` client.

**newsql-u13**

## A unique index and its clash on Spanner (2026-12-18)

**Situation.** Velo's rider sign-up on Spanner needs a unique e-mail; Spanner has no inline
`UNIQUE`, so the table and its unique index are two schema statements, and a clash should say
which field is taken, as on the other databases.

**In NestJS.** Two `updateSchema` statements by hand, and the clash as Spanner's raw `ALREADY_EXISTS`
message, the value inside it.

**What Leyyo offers.** One `execute` with both statements separated by `;` goes as one batch of
schema changes; a clash is `SqlDuplicateError` with the index as its `constraint`, the table on
Spanner itself, the fields declared with `.uniques(...)`, never the value.

**What it brings.** The shared SQL suite's test of a taken unique value (sql-t283) runs on Spanner
too.

**newsql-u129** newsql-t127, newsql-t128, sql-t283

## At parity with NestJS

- CockroachDB through TypeORM's `cockroachdb` driver or Prisma's `cockroachdb` provider covers the
  same connection and queries.
- Setup, named connections and injection follow leyyo/sql-mono, at parity with `TypeOrmModule`.

**newsql-u14**
