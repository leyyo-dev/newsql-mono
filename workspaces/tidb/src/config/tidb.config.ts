import { Config } from '@leyyo/core';
import { NewsqlServerConfig } from '@leyyo/newsql';
import type { SqlMysqlOptions } from '@leyyo/sql-mysql';

/** The FQN of `NewsqlTidbConfig`, its token in `.configure(...)`. */
export const NEWSQL_TIDB_CONFIG = 'leyyo.newsql.tidb.NewsqlTidbConfig';

/** The options of a TiDB connection: those of the MysqlSQL driver it speaks through. */
export type NewsqlTidbOptions = SqlMysqlOptions;

/**
 * The config of a TiDB connection, `NEWSQL_TIDB_*`, read only when a connection uses it
 * (`.configure(NEWSQL_TIDB_CONFIG)`). The port is 4000 when `NEWSQL_TIDB_PORT` is missing.
 */
@Config(NEWSQL_TIDB_CONFIG, { prefix: 'NEWSQL_TIDB', onDemand: true })
export class NewsqlTidbConfig extends NewsqlServerConfig implements NewsqlTidbOptions {}
