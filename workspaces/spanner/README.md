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

 ░███████ ░████████  ░██████  ░████████ ░████████  ░███████ ░██░████
░██       ░██    ░██      ░██ ░██    ░██░██    ░██░██    ░██░███
 ░███████ ░██    ░██ ░███████ ░██    ░██░██    ░██░█████████░██
       ░██░███   ░██░██   ░██ ░██    ░██░██    ░██░██       ░██
 ░███████ ░██░█████  ░█████░██░██    ░██░██    ░██ ░███████ ░██
          ░██
          ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 sql
🟩 newsql
🟩 database
🟩 spanner
🟩 gcp

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/newsql-spanner

The Google Cloud Spanner driver of `@leyyo/sql`, on `@google-cloud/spanner` (re-exported as
`spanner`, so applications never install it themselves). The GoogleSQL dialect.

```ts
import { SpannerDatabase } from '@leyyo/newsql-spanner';

const main = SpannerDatabase.create()
  .sql({
    projectId: 'my-project',
    instance: 'main',
    database: 'orders',
    statementTimeoutMs: 10_000,
  })
  .spanner({ keyFilename }) // the client options of @google-cloud/spanner
  .attach();

await main.execute('UPDATE users SET name = @name WHERE id = @id', { id: 7, name: 'Ada' });
```

- `.sql(...)` takes the project, the instance and the database instead of a host and a user; the
  credentials are the client's (Application Default Credentials, or `.spanner(...)`).
- Parameters are named (`@id`, `@name`) and given as an object; an array is a `DeveloperError`.
  Integers are sent as `INT64`, other numbers as `FLOAT64`.
- `execute` runs a query in a single-use read-only transaction, a DML statement (`INSERT`,
  `UPDATE`, `DELETE`, with `THEN RETURN` too) in a read-write transaction of its own, and a schema
  change (`CREATE`, `ALTER`, `DROP`, ...) through `updateSchema`, waiting until it is done.
- `native` is the client's `Database`; transactions of several statements, mutations, batches and
  stale reads go through it.
- Errors by gRPC status: `ALREADY_EXISTS` and the constraint messages of `FAILED_PRECONDITION`
  are `SqlConstraintError`, `ABORTED` is `SqlDeadlockError`, `INVALID_ARGUMENT` is
  `SqlQueryError`, `UNAVAILABLE` and `DEADLINE_EXCEEDED` are `SqlUnavailableError`, missing or
  refused credentials are `SqlAuthenticationError`.
- With `SPANNER_EMULATOR_HOST` set the library itself connects to the emulator; the package reads
  no environment variable.
