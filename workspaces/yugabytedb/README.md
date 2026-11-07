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

                                        ░██                    ░██                   ░██░██
                                        ░██                    ░██                   ░██░██
░██    ░██░██    ░██ ░████████ ░██████  ░████████ ░██    ░██░████████░███████  ░████████░████████
░██    ░██░██    ░██░██    ░██      ░██ ░██    ░██░██    ░██   ░██  ░██    ░██░██    ░██░██    ░██
░██    ░██░██    ░██░██    ░██ ░███████ ░██    ░██░██    ░██   ░██  ░█████████░██    ░██░██    ░██
░██   ░███░██   ░███░██   ░███░██   ░██ ░███   ░██░██   ░███   ░██  ░██       ░██   ░███░███   ░██
 ░█████░██ ░█████░██ ░█████░██ ░█████░██░██░█████  ░█████░██    ░████░███████  ░█████░██░██░█████
       ░██                 ░██                           ░██
 ░███████            ░███████                      ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 sql
🟩 newsql
🟩 database
🟩 yugabytedb

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/newsql-yugabytedb

The YugabyteDB driver of `@leyyo/sql`, on its PostgreSQL interface (YSQL). It speaks the PostgreSQL
protocol through the `pg` of `@leyyo/sql-postgres` (a peer dependency, so the process keeps one
`pg`) and is a `PostgresDatabase` of its own `tech`, `yugabytedb`.

```ts
import { YugabyteDatabase } from '@leyyo/newsql-yugabytedb';

const main = YugabyteDatabase.create()
  .sql({ host, database: 'yugabyte', user, password, pool: { max: 20 } })
  .pg({ application_name: 'orders' }) // pg's own pool options
  .attach();

await main.execute('UPDATE users SET name = $2 WHERE id = $1', [7, 'Ada']);
```

- The port is 5433 when neither `.sql(...)` nor `.pg(...)` gives one.
- Parameters are positional (`$1`, `$2`, ...); `native` is pg's `Pool`.
- The connection is in the pool of `@leyyo/sql`: `sqls.get('main')`, `@InjectSql('main')`,
  `@InjectSql(YugabyteDatabase, 'main')`; `sqls.get(PostgresDatabase, 'main')` finds it too.
- A transaction YugabyteDB asks to retry is `SqlDeadlockError`: `40001`, and the DocDB errors some
  versions report as `XX000` ("Restart read required", "Try again", a conflict with another
  transaction). A tablet without a leader is `SqlUnavailableError`.
- One host per connection; YugabyteDB's smart driver (load balancing over the nodes) is not used.
