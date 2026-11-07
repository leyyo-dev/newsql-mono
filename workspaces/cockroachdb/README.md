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
`@leyyo/sql-postgres` (a peer dependency, so the process keeps one `pg`) and is a
`PostgresDatabase` of its own `tech`, `cockroachdb`.

```ts
import { CockroachDatabase } from '@leyyo/newsql-cockroachdb';

const main = CockroachDatabase.create()
  .sql({ host, database: 'defaultdb', user, password, ssl: true, pool: { max: 20 } })
  .pg({ ssl: { ca }, options: '--cluster=my-cluster-123' }) // pg's own pool options
  .attach();

await main.execute('UPSERT INTO users (id, name) VALUES ($1, $2)', [7, 'Ada']);
```

- The port is 26257 when neither `.sql(...)` nor `.pg(...)` gives one.
- Parameters are positional (`$1`, `$2`, ...); `native` is pg's `Pool`.
- The connection is in the pool of `@leyyo/sql`: `sqls.get('main')`, `@InjectSql('main')`,
  `@InjectSql(CockroachDatabase, 'main')`; `sqls.get(PostgresDatabase, 'main')` finds it too.
- A transaction CockroachDB asks to retry (`40001`, "restart transaction") is `SqlDeadlockError`;
  a statement whose result is unknown because the connection broke (`40003`) is
  `SqlUnavailableError`. The other codes are mapped as in `@leyyo/sql-postgres`.
- Transactions, with their retry loop, go through `native` until `@leyyo/sql` has them.
