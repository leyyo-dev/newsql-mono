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
`spanner`, so applications never install it themselves). The GoogleSQL dialect. `NewsqlSpanner`
extends `SqlBase` and implements `NewsqlBase` of `@leyyo/newsql`.

```ts
import { NEWSQL_SPANNER_CONFIG, NewsqlSpanner } from '@leyyo/newsql-spanner';

const main = NewsqlSpanner.create().configure(NEWSQL_SPANNER_CONFIG).attach(); // NEWSQL_SPANNER_*
const orders = NewsqlSpanner.create('orders')
  .configure({ projectId: 'my-project', instance: 'main', database: 'orders' })
  .native({ keyFilename }) // the client options of @google-cloud/spanner
  .attach();

await main.execute('UPDATE users SET name = @name WHERE id = @id', { id: 7, name: 'Ada' });
```

| Key                                                 | Field                |
| --------------------------------------------------- | -------------------- |
| `NEWSQL_SPANNER_PROJECT_ID`, `GOOGLE_CLOUD_PROJECT` | `projectId`          |
| `NEWSQL_SPANNER_INSTANCE`                           | `instance`           |
| `NEWSQL_SPANNER_DATABASE`                           | `database`           |
| `NEWSQL_SPANNER_STATEMENT_TIMEOUT_MS`               | `statementTimeoutMs` |

- The options name the project, the instance and the database instead of a host and a user; the
  credentials are the client's (Application Default Credentials, or `.native(...)`).
  `GOOGLE_CLOUD_PROJECT`, which the client reads too, is the alias of the project.
- Parameters are named (`@id`, `@name`) and given as an object; an array is a `DeveloperError`.
  Integers are sent as `INT64`, other numbers as `FLOAT64`.
- `execute` runs a query in a single-use read-only transaction, a DML statement (`INSERT`,
  `UPDATE`, `DELETE`, with `THEN RETURN` too) in a read-write transaction of its own, and a schema
  change (`CREATE`, `ALTER`, `DROP`, ...) through `updateSchema`, waiting until it is done.
  `statementTimeoutMs` bounds a statement, the retries of the library for a DML statement's own
  transaction (an hour without it) and the wait for a schema change (`SqlUnavailableError` when it
  takes longer; the change itself goes on).
- `transaction(work)` is a read-write transaction of Spanner (`getTransaction`), a read-only one
  (`isReadOnly`) a strong snapshot; Spanner is serializable whatever `isolation` asks. A
  transaction Spanner aborts for a conflict (`ABORTED`) runs once by default; `retries` of its
  options runs the work again, only for work that is safe to run twice (idempotent). An error the
  work throws itself is never mapped by its gRPC code (an `ABORTED` of another Google client is not
  a conflict of the transaction). `batch` is
  `batchUpdate`, `stream` is `runStream`.
- `native` is the client's `Database`; mutations and stale reads go through it.
- Errors by gRPC status: `ALREADY_EXISTS` (a primary key or a unique index) is
  `SqlDuplicateError`, the null, foreign key and check messages of `FAILED_PRECONDITION` are
  `SqlIntegrityError`, `ABORTED` is `SqlDeadlockError`, `INVALID_ARGUMENT` is
  `SqlQueryError`, `UNAVAILABLE` and `DEADLINE_EXCEEDED` are `SqlUnavailableError`, missing or
  refused credentials are `SqlAuthenticationError`.
- With `SPANNER_EMULATOR_HOST` set the client library itself connects to the emulator.
- Knex has no Spanner dialect, so there is no knex type for it.

<!-- lists:start -->

## Environment variables

| Key                                   | Type                 | Default    | Secret | Aliases                |
| ------------------------------------- | -------------------- | ---------- | ------ | ---------------------- |
| `NEWSQL_SPANNER_PROJECT_ID`           | text \| undefined    | (optional) |        | `GOOGLE_CLOUD_PROJECT` |
| `NEWSQL_SPANNER_INSTANCE`             | text                 | (required) |        |                        |
| `NEWSQL_SPANNER_DATABASE`             | text                 | (required) |        |                        |
| `NEWSQL_SPANNER_STATEMENT_TIMEOUT_MS` | integer \| undefined | (optional) |        |                        |

Read only when an instance is configured with the config of the driver (on demand); an instance named other than `main` reads the same keys with its name after the prefix.

## Errors

The package defines no error classes.

## Developer error codes

The codes of the `DeveloperError`s the package throws: a mistake in the code or its setup, never a runtime failure.

| Code                                  | Message                                                  |
| ------------------------------------- | -------------------------------------------------------- |
| `leyyo.sql.spanner.positional-params` | Spanner takes named parameters (@id, @name) as an object |

## Literals

The package defines no literals.

<!-- lists:end -->
