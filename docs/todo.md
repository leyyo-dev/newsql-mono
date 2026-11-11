# Later phases

- [1][nth] **More drivers**: OceanBase (MySQL protocol, like TiDB), SingleStore (MySQL protocol),
  YDB (its own SDK) and Aurora DSQL (PostgreSQL protocol, IAM tokens as passwords), when a use
  needs them.
- [2][low] **Transactions with retries**: `database.transaction(...)` of `@leyyo/sql` (its
  `todo.md`), then the retry loop of CockroachDB, YugabyteDB and TiDB on `SqlDeadlockError`, and
  Spanner's own `runTransactionAsync`.
- [3][nth] **YugabyteDB smart driver**: `@yugabytedb/pg`, which spreads the connections over the
  nodes; one host per connection today.
- [4][low] **Spanner**: the PostgreSQL dialect (`$1` parameters), the emulator without the
  environment variable (`emulatorHost` in `.sql(...)`), partitioned DML, mutations and stale
  reads; until then through `native`.
- [5][acc] **Real clusters**: the suites ran only against local containers (CockroachDB,
  YugabyteDB, TiDB) and the Spanner emulator; run them on real clusters.
