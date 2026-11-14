import { Field, Host, Port, Sealed, Secret } from '@leyyo/core';
import { SqlPoolConfig, type SqlServerOptions } from '@leyyo/sql';

/**
 * The fields of a NewSQL server's config, `<PREFIX>_HOST`, `_PORT`, `_DATABASE`, `_USER`,
 * `_PASSWORD`, `_POOL_*`, `_CONNECT_TIMEOUT_MS`, `_STATEMENT_TIMEOUT_MS`, `_SSL`. A driver's config
 * class extends it under its own `@Config`. It has no aliases: the variables of the protocol's
 * library (`PGHOST`, ...) name another server.
 */
export class NewsqlServerConfig implements SqlServerOptions {
  /** The host of the server. */
  @Field('text') @Host() @Sealed() host!: string;
  /** The port; the driver's default port when missing. */
  @Field('integer | undefined') @Port() @Sealed() port: number | undefined;
  /** The database. */
  @Field('text') @Sealed() database!: string;
  /** The user. */
  @Field('text') @Sealed() user!: string;
  /** The password; missing for a server without authentication. */
  @Field('text | undefined') @Secret() @Sealed() password: string | undefined;
  /** The pool of connections. */
  @Field(SqlPoolConfig) pool!: SqlPoolConfig;
  /** How long opening a connection may take. */
  @Field('integer | undefined') connectTimeoutMs: number | undefined;
  /** How long a statement may run. */
  @Field('integer | undefined') statementTimeoutMs: number | undefined;
  /** Whether the connection is encrypted. */
  @Field('boolean | undefined') @Sealed() ssl: boolean | undefined;
}
