import { Config } from '@leyyo/core';
import { NewsqlServerConfig } from '@leyyo/newsql';
import { sqlLimits } from '@leyyo/sql';
import type { SqlPostgresOptions } from '@leyyo/sql-postgres';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `NewsqlYugabytedbConfig`, its token in `.configure(...)`. */
export const NEWSQL_YUGABYTEDB_CONFIG = FQN.of('NewsqlYugabytedbConfig');

/** The options of a YugabyteDB connection: those of the PostgresSQL driver it speaks through. */
export type NewsqlYugabytedbOptions = SqlPostgresOptions;

/**
 * The config of a YugabyteDB connection, `NEWSQL_YUGABYTEDB_*`, read only when a connection uses it
 * (`.configure(NEWSQL_YUGABYTEDB_CONFIG)`). The port is 5433 when `NEWSQL_YUGABYTEDB_PORT` is missing.
 */
@Config(NEWSQL_YUGABYTEDB_CONFIG, {
  prefix: 'NEWSQL_YUGABYTEDB',
  onDemand: true,
  validate: (values) => sqlLimits.check(values),
})
export class NewsqlYugabytedbConfig extends NewsqlServerConfig implements NewsqlYugabytedbOptions {}
