import {
  Config,
  Field,
  Sealed,
  TransportInsecureConfig,
  type TransportInsecure,
} from '@leyyo/core';
import { sqlLimits } from '@leyyo/sql';
import { gcpCredentials, type GcpCredentialsOptions } from '@leyyo/cloud-gcp';

/** The FQN of `NewsqlSpannerConfig`, its token in `.configure(...)`. */
export const NEWSQL_SPANNER_CONFIG = 'leyyo.newsql.spanner.NewsqlSpannerConfig';

/**
 * The options of a Spanner connection: which database, instead of a host and a user, and the
 * project and the credentials of `@leyyo/cloud-gcp` (a key or federation JSON, a service account
 * to act as; Application Default Credentials without them).
 */
export interface NewsqlSpannerOptions extends GcpCredentialsOptions {
  /** The Spanner instance. */
  readonly instance: string;
  /** The database in the instance. */
  readonly database: string;
  /**
   * How long a statement and the begin and commit of a transaction may take;
   * `SQL_TIMEOUT_DEFAULTS.statementMs` (5 minutes) when missing, `0` turns it off.
   */
  readonly statementTimeoutMs?: number | undefined;
  /**
   * How long the wait for a schema change (`CREATE`, `ALTER`, `DROP`, ...) may take: a change and
   * its backfill (a new index or a check over a large table) can run far longer than a statement;
   * 30 minutes when missing, `0` turns it off.
   */
  readonly schemaTimeoutMs?: number | undefined;
  /**
   * How long a caller waits for a session of the library's pool; `SQL_TIMEOUT_DEFAULTS.acquireMs`
   * (10 seconds) when missing, `0` waits as long as it takes.
   */
  readonly acquireTimeoutMs?: number | undefined;
  /**
   * How long cancelling a schema change that ran past `schemaTimeoutMs` may take (its
   * `CancelOperation` call), so the change and its backfill stop on the server; 5 seconds when
   * missing, `0` turns the limit off.
   */
  readonly cancelTimeoutMs?: number | undefined;
  /**
   * Whether the connection opens at start. Off by default: it opens on its first statement (or
   * transaction, stream, batch), so the driver loads `@google-cloud/spanner` and connects only
   * then, and a wrong credential shows there; its config is still read and checked at start.
   * `SQL_EAGER` of `@leyyo/sql` wins over it.
   */
  readonly eager?: boolean | undefined;
  /**
   * The exception from the transport policy of `@leyyo/core` (common-1660): the emulator
   * (`SPANNER_EMULATOR_HOST`) speaks plain gRPC, so off loopback it is refused unless the
   * connection has `insecure: { reason }`; the same for `sslCreds` of `.native(...)` that are not
   * secure. The reason is required in `staging` and `production`.
   */
  readonly insecure?: TransportInsecure | undefined;
}

/**
 * The config of a Spanner connection, `NEWSQL_SPANNER_*`, read only when a connection uses it
 * (`.configure(NEWSQL_SPANNER_CONFIG)`). The project falls back to `GOOGLE_CLOUD_PROJECT`, which
 * the client library reads too. The credential fields come from `@leyyo/cloud-gcp`
 * (`NEWSQL_SPANNER_PROJECT_ID` or `GOOGLE_CLOUD_PROJECT`, `_CREDENTIALS_JSON`,
 * `_IMPERSONATE_SERVICE_ACCOUNT`); `SPANNER_EMULATOR_HOST` stays the library's.
 */
@Config(NEWSQL_SPANNER_CONFIG, {
  prefix: 'NEWSQL_SPANNER',
  onDemand: true,
  validate: (values) => sqlLimits.check(values),
})
export class NewsqlSpannerConfig
  extends gcpCredentials.fieldsOf(Object)
  implements NewsqlSpannerOptions
{
  /** `NEWSQL_SPANNER_INSTANCE`. */
  @Field('leyyo.core.PlainText')
  @Sealed()
  instance!: string;
  /** `NEWSQL_SPANNER_DATABASE`. */
  @Field('leyyo.core.PlainText')
  @Sealed()
  database!: string;
  /** `NEWSQL_SPANNER_STATEMENT_TIMEOUT_MS`; 5 minutes when missing, `0` turns it off. */
  @Field('leyyo.core.Integer | undefined')
  statementTimeoutMs: number | undefined;
  /** `NEWSQL_SPANNER_SCHEMA_TIMEOUT_MS`; 30 minutes when missing, `0` turns it off. */
  @Field('leyyo.core.Integer | undefined')
  schemaTimeoutMs: number | undefined;
  /** `NEWSQL_SPANNER_ACQUIRE_TIMEOUT_MS`; 10 seconds when missing, `0` turns it off. */
  @Field('leyyo.core.Integer | undefined')
  acquireTimeoutMs: number | undefined;
  /** `NEWSQL_SPANNER_CANCEL_TIMEOUT_MS`; 5 seconds when missing, `0` turns it off. */
  @Field('leyyo.core.Integer | undefined')
  cancelTimeoutMs: number | undefined;
  /**
   * `NEWSQL_SPANNER_EAGER`: the connection opens at start; off when missing (it opens on its first
   * statement). `SQL_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
  /** `NEWSQL_SPANNER_INSECURE_REASON`: the exception from the transport policy, with its reason. */
  @Field(TransportInsecureConfig)
  @Sealed()
  insecure!: TransportInsecureConfig;
}
