import { Config, Field } from '@leyyo/core';
import { NewsqlServerConfig } from '@leyyo/newsql';
import { sqlLimits } from '@leyyo/sql';
import type { SqlMysqlOptions } from '@leyyo/sql-mysql';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `NewsqlTidbConfig`, its token in `.configure(...)`. */
export const NEWSQL_TIDB_CONFIG = FQN.of('NewsqlTidbConfig');

/** The options of a TiDB connection: those of the MysqlSQL driver it speaks through. */
export type NewsqlTidbOptions = SqlMysqlOptions;

/**
 * The config of a TiDB connection, `NEWSQL_TIDB_*`, read only when a connection uses it
 * (`.configure(NEWSQL_TIDB_CONFIG)`). The port is 4000 when `NEWSQL_TIDB_PORT` is missing.
 */
@Config(NEWSQL_TIDB_CONFIG, {
  prefix: 'NEWSQL_TIDB',
  onDemand: true,
  validate: (values) => sqlLimits.check(values),
})
export class NewsqlTidbConfig extends NewsqlServerConfig implements NewsqlTidbOptions {
  /**
   * `NEWSQL_TIDB_KILL_TIMEOUT_MS`: how long stopping a timed-out statement on the server
   * (`KILL QUERY` of `@leyyo/sql-mysql`) may take, for the connect of its own connection and for
   * the statement each; 5 seconds when missing, `0` turns the limit off. Read by the
   * `@leyyo/sql-mysql` release that has `killQuery`; an older one ignores it.
   */
  @Field('leyyo.core.Integer | undefined')
  killTimeoutMs: number | undefined;
}
