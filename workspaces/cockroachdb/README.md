<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
                                                         ░██
                                                         ░██
░████████  ░███████ ░██    ░██    ░██ ░███████  ░████████░██
░██    ░██░██    ░██░██    ░██    ░██░██       ░██    ░██░██
░██    ░██░█████████ ░██  ░████  ░██  ░███████ ░██    ░██░██
░██    ░██░██         ░██░██ ░██░██         ░██░██   ░███░██
░██    ░██ ░███████    ░███   ░███    ░███████  ░█████░██░██
                                                      ░██
                                                      ░██

                              ░██                                           ░██              ░██░██
                              ░██                                           ░██              ░██░██
 ░███████  ░███████  ░███████ ░██    ░██░██░████░███████  ░██████  ░███████ ░████████  ░████████░████████
░██    ░██░██    ░██░██    ░██░██   ░██ ░███   ░██    ░██      ░██░██    ░██░██    ░██░██    ░██░██    ░██
░██       ░██    ░██░██       ░███████  ░██    ░██    ░██ ░███████░██       ░██    ░██░██    ░██░██    ░██
░██    ░██░██    ░██░██    ░██░██   ░██ ░██    ░██    ░██░██   ░██░██    ░██░██    ░██░██   ░███░███   ░██
 ░███████  ░███████  ░███████ ░██    ░██░██     ░███████  ░█████░██░███████ ░██    ░██ ░█████░██░██░█████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 sql
🟩 newsql
🟩 database
🟩 cockroachdb

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/newsql-cockroachdb

The CockroachDB driver of `@leyyo/sql`. It speaks the PostgreSQL protocol through the `pg` of
`@leyyo/sql-postgres` (a peer dependency, so the process keeps one `pg`) and is a `SqlPostgres` of
its own `tech`, `cockroachdb`, implementing `NewsqlBase` of `@leyyo/newsql`.

```ts
import { NEWSQL_COCKROACHDB_CONFIG, NewsqlCockroachdb } from '@leyyo/newsql-cockroachdb';

const main = NewsqlCockroachdb.create().configure(NEWSQL_COCKROACHDB_CONFIG).attach(); // NEWSQL_COCKROACHDB_*
const reports = NewsqlCockroachdb.create('reports')
  .configure({ host, database, user, password, pool: { max: 20 } }) // options, no env
  .native({ options: '--cluster=my-cluster-123' }) // pg's own options
  .attach();
```

| Key                                                                                         | Field                                                                                          |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `NEWSQL_COCKROACHDB_HOST`, `_PORT`, `_DATABASE`, `_USER`                                    | `host`, `port`, ...                                                                            |
| `NEWSQL_COCKROACHDB_PASSWORD`                                                               | `password` (secret, optional)                                                                  |
| `NEWSQL_COCKROACHDB_POOL_MIN`, `_POOL_MAX`, `_POOL_IDLE_TIMEOUT_MS`                         | `pool`                                                                                         |
| `NEWSQL_COCKROACHDB_CONNECT_TIMEOUT_MS`, `_STATEMENT_TIMEOUT_MS`, `_STREAM_IDLE_TIMEOUT_MS` | the timeouts (connect 10 s, statement 5 min, stream idle 60 s when missing; `0` turns one off) |
| `NEWSQL_COCKROACHDB_SSL`                                                                    | `ssl`                                                                                          |

- The config is its own: it has no aliases and never falls back to `SQL_POSTGRES_*`, which
  name another server. A connection named `reports` reads `NEWSQL_COCKROACHDB_REPORTS_*`.
- The port is 26257 when neither the options nor `.native(...)` give one.
- The connection is in the pool of `@leyyo/sql`: `sqls.get('main')`, `@InjectSql('main')`,
  `@InjectSql(NewsqlCockroachdb, 'main')`; `sqls.get(SqlPostgres, 'main')` finds it too.
- A transaction CockroachDB asks to retry (`40001`, "restart transaction") is `SqlDeadlockError`;
  a statement whose result is unknown because the connection broke (`40003`) is
  `SqlUnavailableError`. The other codes are mapped as in `@leyyo/sql-postgres`.
- Parameters are positional (`$1`, `$2`, ...); `native` is pg's `Pool`.
- `transaction`, `stream` and `batch` are those of `@leyyo/sql`; a transaction runs once by default; `retries` of its options runs the work again that many times after a `SqlDeadlockError`, so give it only for work that is safe to run twice (idempotent: no calls, mails or other side effects outside the database).
- **Knex.** `import '@leyyo/newsql-cockroachdb/knex'` registers the `cockroachdb` type of `@leyyo/sql-knex`:
  `SqlKnex.create().configure('cockroachdb').attach()`.

<!-- lists:start -->

## Environment variables

None: the package reads no environment variable.

## Errors

The package defines no error classes.

## Developer error codes

The package defines no developer error codes.

## Literals

The package defines no literals.

<!-- lists:end -->
