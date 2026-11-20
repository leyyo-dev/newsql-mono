# Later phases

- [1][nth] **More drivers**: OceanBase (MySQL protocol, like TiDB), SingleStore (MySQL protocol),
  YDB (its own SDK) and Aurora DSQL (PostgreSQL protocol, IAM tokens as passwords), when a use
  needs them.
- [3][nth] **YugabyteDB smart driver**: `@yugabytedb/pg`, which spreads the connections over the
  nodes; one host per connection today.
- [4][low] **Spanner**: the PostgreSQL dialect (`$1` parameters), the emulator without the
  environment variable (`emulatorHost` in `.sql(...)`), partitioned DML, mutations and stale
  reads; until then through `native`.
- [5][acc] **Real clusters**: the suites ran only against local containers (CockroachDB,
  YugabyteDB, TiDB) and the Spanner emulator; run them on real clusters, the migrations (`[3.9]`)
  included: CockroachDB's advisory lock across nodes, Spanner's lease row and schema changes on a
  real instance.

## From the notes (user, 2026-11-17)

- [7][low] cockroachdb maps `40003` to a plain `SqlUnavailableError`
  (`cockroachdb/src/cockroachdb.ts` near 29); mark it ambiguous, so a caller that retries a 503 does
  not write twice (audit 3, L5).
