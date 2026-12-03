import { Field, Host, Port, Sealed, Secret, TransportInsecureConfig } from '@leyyo/core';
import { SqlPoolConfig, type SqlServerOptions } from '@leyyo/sql';

/**
 * The fields of a NewSQL server's config, `<PREFIX>_HOST`, `_PORT`, `_DATABASE`, `_USER`,
 * `_PASSWORD`, `_POOL_*`, `_CONNECT_TIMEOUT_MS`, `_STATEMENT_TIMEOUT_MS`, `_STREAM_IDLE_TIMEOUT_MS`,
 * `_SSL`, `_INSECURE_REASON`, `_EAGER`. A timeout left out takes its default of `SQL_TIMEOUT_DEFAULTS` (connect 10 s, statement 5
 * min, stream idle 60 s); `0` turns it off. A driver's config
 * class extends it under its own `@Config`. It has no aliases: the variables of the protocol's
 * library (`PGHOST`, ...) name another server.
 */
export class NewsqlServerConfig implements SqlServerOptions {
  /** The host of the server. */
  @Field('leyyo.core.PlainText')
  @Host()
  @Sealed()
  host!: string;
  /** The port; the driver's default port when missing. */
  @Field('leyyo.core.Integer | undefined')
  @Port()
  @Sealed()
  port: number | undefined;
  /** The database. */
  @Field('leyyo.core.PlainText')
  @Sealed()
  database!: string;
  /** The user. */
  @Field('leyyo.core.PlainText')
  @Sealed()
  user!: string;
  /** The password; missing for a server without authentication. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  @Sealed()
  password: string | undefined;
  /** The pool of connections. */
  @Field(SqlPoolConfig)
  pool!: SqlPoolConfig;
  /** How long opening a connection may take; 10 seconds when missing, `0` turns it off. */
  @Field('leyyo.core.Integer | undefined')
  connectTimeoutMs: number | undefined;
  /** How long a statement may run; 5 minutes when missing, `0` turns it off. */
  @Field('leyyo.core.Integer | undefined')
  statementTimeoutMs: number | undefined;
  /**
   * How long a stream waits for its reader to take the next row before it ends and gives its
   * connection back; 60 seconds when missing, `0` turns it off.
   */
  @Field('leyyo.core.Integer | undefined')
  streamIdleTimeoutMs: number | undefined;
  /**
   * Whether the connection is encrypted; when missing, TLS with the certificate verified off
   * loopback (the transport policy of `@leyyo/core`, through the SQL driver the database speaks).
   */
  @Field('boolean | undefined')
  @Sealed()
  ssl: boolean | undefined;
  /**
   * `<PREFIX>_INSECURE_REASON`: the exception from the transport policy of `@leyyo/core`
   * (common-1660), with its reason: lets `ssl: false` or unverified TLS leave the machine. The
   * reason is required in `staging` and `production`.
   */
  @Field(TransportInsecureConfig)
  @Sealed()
  insecure!: TransportInsecureConfig;
  /**
   * `<PREFIX>_EAGER`: the connection opens at start; off when missing (it opens on its first
   * statement, transaction, stream or batch). `SQL_EAGER` of `@leyyo/sql` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
}
