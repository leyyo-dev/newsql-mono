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

   ░██   ░██       ░██░██
   ░██             ░██░██
░████████░██ ░████████░████████
   ░██   ░██░██    ░██░██    ░██
   ░██   ░██░██    ░██░██    ░██
   ░██   ░██░██   ░███░███   ░██
    ░████░██ ░█████░██░██░█████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 sql
🟩 newsql
🟩 database
🟩 tidb

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/newsql-tidb

The TiDB driver of `@leyyo/sql`. It speaks the MySQL protocol through the `mysql2` of
`@leyyo/sql-mysql` (a peer dependency, so the process keeps one `mysql2`) and is a `MysqlDatabase`
of its own `tech`, `tidb`.

```ts
import { TidbDatabase } from '@leyyo/newsql-tidb';

const main = TidbDatabase.create()
  .sql({ host, database: 'test', user, password, ssl: true, pool: { max: 20 } })
  .mysql({ ssl: { minVersion: 'TLSv1.2' } }) // mysql2's own pool options
  .attach();

await main.execute('UPDATE users SET name = :name WHERE id = :id', { id: 7, name: 'Ada' });
```

- The port is 4000 when neither `.sql(...)` nor `.mysql(...)` gives one.
- Parameters are `?` (an array) or `:name` (an object); `native` is mysql2's `Pool`.
- The connection is in the pool of `@leyyo/sql`: `sqls.get('main')`, `@InjectSql('main')`,
  `@InjectSql(TidbDatabase, 'main')`; `sqls.get(MysqlDatabase, 'main')` finds it too.
- A transaction TiDB asks to retry is `SqlDeadlockError`: a write conflict (9007), a retryable
  transaction error (8022, 8002) or a changed schema (8027, 8028). PD or TiKV that cannot answer
  (9001-9005) is `SqlUnavailableError`. The other numbers are mapped as in `@leyyo/sql-mysql`.
