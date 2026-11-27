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

░█████████████  ░███████ ░████████  ░███████
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██ ░███████ ░██    ░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 monorepo

🟦 typescript

🟥 x-monorepo

# @leyyo/newsql-mono

NewSQL databases of the Leyyo platform for Node.js: drivers of the SQL base `@leyyo/sql` of
leyyo/sql-mono. A NewSQL database is a SQL database, so its connections are SQL connections: set up
like the others, in the same pool (`sqls`), injected with `@InjectSql`, opened on their first
statement (at bootstrap when eager) and closed at shutdown by `SqlHost`, with the same `execute`
and the same error classes. The base
package `@leyyo/newsql` holds what the drivers share (`NewsqlBase`, `NewsqlServerConfig`); there is
no pool of its own. Each workspace versions on its own.

| Workspace   | Folder                   | Package                     | What it is                                              |
| ----------- | ------------------------ | --------------------------- | ------------------------------------------------------- |
| base        | `workspaces/base`        | `@leyyo/newsql`             | `NewsqlBase` and the server config of the drivers       |
| cockroachdb | `workspaces/cockroachdb` | `@leyyo/newsql-cockroachdb` | CockroachDB, on the `pg` of `@leyyo/sql-postgres`       |
| yugabytedb  | `workspaces/yugabytedb`  | `@leyyo/newsql-yugabytedb`  | YugabyteDB (YSQL), on the `pg` of `@leyyo/sql-postgres` |
| tidb        | `workspaces/tidb`        | `@leyyo/newsql-tidb`        | TiDB, on the `mysql2` of `@leyyo/sql-mysql`             |
| spanner     | `workspaces/spanner`     | `@leyyo/newsql-spanner`     | Google Cloud Spanner, on `@google-cloud/spanner`        |

## Commands

| Command                    | What it does                                                           |
| -------------------------- | ---------------------------------------------------------------------- |
| `npm run check`            | typecheck, lint, format check, knip and the tests                      |
| `npm run build`            | builds every workspace into its `dist/`                                |
| `npm test`                 | runs the tests; a server's suite runs only when its address is set     |
| `npm run test:dist`        | runs the tests against the built `dist/` output                        |
| `npm run fix`              | formats and fixes lint problems                                        |
| `leyyo commit "<message>"` | commits everything, raising the version of every workspace when needed |
| `leyyo publish`            | pushes, tests, builds and publishes every workspace the registry lacks |
