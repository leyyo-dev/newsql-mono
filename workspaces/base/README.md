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

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/newsql

The NewSQL base of the Leyyo platform: what the NewSQL drivers of `@leyyo/sql` share. The drivers
are `@leyyo/newsql-cockroachdb`, `-yugabytedb`, `-tidb` and `-spanner`; their connections are SQL
connections of `@leyyo/sql` (`sqls`, `@InjectSql`).

- `NewsqlBase<N, O, C>`: the interface every NewSQL connection implements, a `SqlBase` with its
  `defaultPort`. A driver that speaks another database's protocol extends that driver's class
  (`NewsqlCockroachdb extends SqlPostgres`), so the base is an interface.
- `NewsqlServerConfig`: the fields of a server's config (`<PREFIX>_HOST`, `_PORT`, `_DATABASE`,
  `_USER`, `_PASSWORD`, `_POOL_*`, the timeouts, `_SSL`), which each driver's config class extends
  under its own `@Config`. It has no aliases: the variables of the protocol's library (`PGHOST`,
  ...) name another server.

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
