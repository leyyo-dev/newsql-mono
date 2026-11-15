import { Alias, Config, Field, Sealed } from '@leyyo/core';

/** The FQN of `NewsqlSpannerConfig`, its token in `.configure(...)`. */
export const NEWSQL_SPANNER_CONFIG = 'leyyo.newsql.spanner.NewsqlSpannerConfig';

/** The options of a Spanner connection: which database, instead of a host and a user. */
export interface NewsqlSpannerOptions {
  /** The Google Cloud project; the project of the credentials when missing. */
  readonly projectId?: string | undefined;
  /** The Spanner instance. */
  readonly instance: string;
  /** The database in the instance. */
  readonly database: string;
  /**
   * How long a statement, the begin and commit of a transaction, and the wait for a schema change
   * may take; `SQL_TIMEOUT_DEFAULTS.statementMs` (5 minutes) when missing, `0` turns it off.
   */
  readonly statementTimeoutMs?: number | undefined;
  /**
   * How long a caller waits for a session of the library's pool; `SQL_TIMEOUT_DEFAULTS.acquireMs`
   * (10 seconds) when missing, `0` waits as long as it takes.
   */
  readonly acquireTimeoutMs?: number | undefined;
}

/**
 * The config of a Spanner connection, `NEWSQL_SPANNER_*`, read only when a connection uses it
 * (`.configure(NEWSQL_SPANNER_CONFIG)`). The project falls back to `GOOGLE_CLOUD_PROJECT`, which
 * the client library reads too. The credentials and `SPANNER_EMULATOR_HOST` stay the library's.
 */
@Config(NEWSQL_SPANNER_CONFIG, { prefix: 'NEWSQL_SPANNER', onDemand: true })
export class NewsqlSpannerConfig implements NewsqlSpannerOptions {
  /** `NEWSQL_SPANNER_PROJECT_ID`, or `GOOGLE_CLOUD_PROJECT`. */
  @Field('text | undefined') @Alias('GOOGLE_CLOUD_PROJECT') @Sealed() projectId: string | undefined;
  /** `NEWSQL_SPANNER_INSTANCE`. */
  @Field('text') @Sealed() instance!: string;
  /** `NEWSQL_SPANNER_DATABASE`. */
  @Field('text') @Sealed() database!: string;
  /** `NEWSQL_SPANNER_STATEMENT_TIMEOUT_MS`; 5 minutes when missing, `0` turns it off. */
  @Field('integer | undefined') statementTimeoutMs: number | undefined;
  /** `NEWSQL_SPANNER_ACQUIRE_TIMEOUT_MS`; 10 seconds when missing, `0` turns it off. */
  @Field('integer | undefined') acquireTimeoutMs: number | undefined;
}
