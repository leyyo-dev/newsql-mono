import { Config } from '@leyyo/core';
import { NewsqlServerConfig } from '@leyyo/newsql';
import { sqlLimits } from '@leyyo/sql';
import type { SqlPostgresOptions } from '@leyyo/sql-postgres';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `NewsqlCockroachdbConfig`, its token in `.configure(...)`. */
export const NEWSQL_COCKROACHDB_CONFIG = FQN.of('NewsqlCockroachdbConfig');

/** The options of a CockroachDB connection: those of the PostgresSQL driver it speaks through. */
export type NewsqlCockroachdbOptions = SqlPostgresOptions;

/**
 * The config of a CockroachDB connection, `NEWSQL_COCKROACHDB_*`, read only when a connection uses it
 * (`.configure(NEWSQL_COCKROACHDB_CONFIG)`). The port is 26257 when `NEWSQL_COCKROACHDB_PORT` is missing.
 */
@Config(NEWSQL_COCKROACHDB_CONFIG, {
  prefix: 'NEWSQL_COCKROACHDB',
  onDemand: true,
  validate: (values) => sqlLimits.check(values),
})
export class NewsqlCockroachdbConfig
  extends NewsqlServerConfig
  implements NewsqlCockroachdbOptions {}
