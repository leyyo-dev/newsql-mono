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
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 sql
🟩 newsql
🟩 database
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/newsql

The NewSQL base of the Leyyo platform: what the NewSQL drivers of `@leyyo/sql` share. The drivers
are `@leyyo/newsql-cockroachdb`, `-yugabytedb`, `-tidb` and `-spanner`; their connections are SQL
connections of `@leyyo/sql` (`sqls`, `@InjectSql`).

- `NewsqlBase<N, O, C>`: the interface every NewSQL connection implements, a `SqlBase` with its
  `defaultPort`. A driver that speaks another database's protocol extends that driver's class
  (`NewsqlCockroachdb extends SqlPostgres`), so the base is an interface.
- `NewsqlServerConfig`: the fields of a server's config (`<PREFIX>_HOST`, `_PORT`, `_DATABASE`,
  `_USER`, `_PASSWORD`, `_POOL_*`, the timeouts, `_SSL`, `_INSECURE_REASON`, `_EAGER`), which each driver's config
  class extends under its own `@Config`. It has no aliases: the variables of the protocol's library (`PGHOST`,
  ...) name another server.
- `newsqlPorts.withDefault(options, library, port)`: the options with the database's default port
  when neither they nor `.native(...)` give one; the drivers on a host open with it.

## When a connection opens

A NewSQL connection is a SQL connection, so it opens as every connection of `@leyyo/sql` does: on
its first `execute`, `transaction`, `stream` or `batch`, unless it is eager. Until then its driver
has loaded no library and made no connection; concurrent first statements share one open.

| Connection                                                                 | Opens                                                      |
| -------------------------------------------------------------------------- | ---------------------------------------------------------- |
| eager: `.configure({ eager: true })`, `NEWSQL_{DRIVER}_EAGER`, `SQL_EAGER` | at bootstrap                                               |
| any other                                                                  | on its first `execute`, `transaction`, `stream` or `batch` |

```ts
// checked at start, opened by its first statement
NewsqlCockroachdb.create().configure(NEWSQL_COCKROACHDB_CONFIG).attach();
// opened at bootstrap
NewsqlSpanner.create('catalog')
  .configure({ ...options, eager: true })
  .attach();
```

- `.attach()` is optional for every NewSQL driver, as for every SQL driver: a setup left without
  it (`NewsqlTidb.create('reports').configure(NEWSQL_TIDB_REPORTS_CONFIG);`) is attached by
  `SqlHost` at bootstrap, before any connection opens, in the order the setups were created, and
  then opens exactly like an attached one: on its first statement, or at bootstrap when it is eager.
  Until then no library is loaded and no credential is read, Spanner's included. Read it with
  `sqls.get('reports')` or `@InjectSql('reports')`.
- Only `SqlHost` attaches such a setup. Where `SqlHost` does not run (a script that opens its
  connection itself), a setup without `.attach()` is never built (newsql-t121): keep `.attach()` there.
- `SqlHost` reads and checks the config of every connection at bootstrap, opened or not: a
  missing or wrong key stops the start though nothing connects.
- A config reference the driver cannot read is a developer error with core's keys, the same in every
  area: `leyyo.core.config.no-config` when the setup is built (`.attach()`, or the start for a setup
  that is not attached) and the driver has no config, so it takes options only, or its config is not
  a `@Config` class (for a name other than `main`); `leyyo.core.config.wrong-config` when the
  options are read at start and the reference names another driver's config. Both carry `area`
  (`sql`) and `name` (the connection) in their params; `wrong-config` adds `expected` and `actual`,
  the two config classes.
- The first statement pays the connect and the load of the library (`pg`, `mysql2` through the
  parent driver, `@google-cloud/spanner`), and a wrong password or credential, or a cluster that
  cannot be reached, shows on it, not at start. A required connection fails that statement with
  the mapped error and tries again on its next one.
- The health check of a connection that has not opened yet is `UP` (idle), so readiness does not
  wait for it.
- There is no `NEWSQL_EAGER`: the connections are in the `sql` area, so `SQL_EAGER` (`SqlConfig`
  of `@leyyo/sql`) is their area key. It wins over `NEWSQL_{DRIVER}_EAGER` and `eager` of every
  connection: `true` opens every SQL connection at bootstrap, NewSQL ones too, `false` leaves every
  one for its first statement.
- A connection named other than `main` reads its own key, `NEWSQL_{DRIVER}_{NAME}_EAGER`
  (`NEWSQL_COCKROACHDB_REPORTS_EAGER`), never the key of `main` (newsql-t111).
- `.native` of a connection that has not opened yet throws `leyyo.sql.not-open`: read it after a
  statement of the connection, `await sqls.get(NewsqlSpanner, 'catalog').connect()` before it, or
  make the connection eager.
- The migrations and seeds of `@leyyo/sql-migrate` that run at start open only the connections
  they have steps for (see "When a connection opens" of `@leyyo/sql`). CockroachDB, YugabyteDB
  and TiDB lock them in the database; Spanner has no lock of its own, so an application with
  Spanner migrations attaches a lock store of `@leyyo/lock` at start (`LockRecords`, `LockCache` or `locks.attach`, see
  `@leyyo/newsql-spanner`), or the run stops with `leyyo.migrate.no-lock-store`.

## Hooks

The NewSQL connections are SQL connections, so the hooks attached with `sqls.hook(...)` of
`@leyyo/sql` hear them open and close (`sql.opened`, `sql.closed`), with their own `tech`
(`cockroachdb`, `yugabytedb`, `tidb`, `spanner`). The password of a config extending
`NewsqlServerConfig` is a secret: it goes out as a digest, never in clear (newsql-t18). The contract is in
`docs/hooks.md` of leyyo/common-mono.

<!-- lists:start -->

## Environment variables

None: the package reads no environment variable.

## Errors

The error classes the package defines.

| Error              | Status | Extends                        | Message                                                                            |
| ------------------ | ------ | ------------------------------ | ---------------------------------------------------------------------------------- |
| `NewsqlQuotaError` | 429    | `SqlQuotaError` (`@leyyo/sql`) | NewSQL database {{connection}} refused the statement: a limit was reached ({{op}}) |

## Developer error codes

The package defines no developer error codes.

## Literals

The package defines no literals.

<!-- lists:end -->
