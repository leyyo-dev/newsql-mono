# Later phases

- **More drivers**: OceanBase (MySQL protocol, like TiDB), SingleStore (MySQL protocol), YDB (its
  own SDK) and Aurora DSQL (PostgreSQL protocol, IAM tokens as passwords), when a use needs them.
- **Transactions with retries**: `database.transaction(...)` of `@leyyo/sql` (its `todo.md`), then
  the retry loop of CockroachDB, YugabyteDB and TiDB on `SqlDeadlockError`, and Spanner's own
  `runTransactionAsync`.
- **YugabyteDB smart driver**: `@yugabytedb/pg`, which spreads the connections over the nodes; one
  host per connection today.
- **Spanner**: the PostgreSQL dialect (`$1` parameters), the emulator without the environment
  variable (`emulatorHost` in `.sql(...)`), partitioned DML, mutations and stale reads; until
  then through `native`.
- **Real clusters**: the suites ran only against local containers (CockroachDB, YugabyteDB, TiDB)
  and the Spanner emulator.
- **Hooks through a driver** (2026-11-08): the drivers report through `SqlBase` of `@leyyo/sql`,
  whose hooks are not in the registry yet. Once a version of `@leyyo/sql` with `sqls.hook(...)` is
  published, raise the ranges (`leyyo update`) and add a test per driver without a server: a
  subclass whose `open` gives a stand-in client, `sqls.hook(...)` with a `digestKey`, and the
  `opened` event with the driver's `tech` and the password as a digest.
